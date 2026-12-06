"""Cola de trabajos en la base de datos y worker.

Un trabajo es un run PENDING (`kind=run`) o la construcción de una zona (`kind=zone_build`). La API los encola;
un worker los toma (en la misma API si `worker_mode=embedded`, o en otro proceso con `python -m app.worker`).

Claim: `SELECT ... FOR UPDATE SKIP LOCKED` en PostgreSQL (varios workers sin pisarse). Además, el paso a RUNNING es
un UPDATE condicionado a `status = QUEUED`, y un lock en proceso serializa a los hilos propios: así SQLite también
es seguro dentro de un proceso (con varios procesos se necesita PostgreSQL).
"""

import logging
import os
import socket
import threading
from collections.abc import Callable
from datetime import timedelta
from uuid import uuid4

from sqlalchemy import Engine, update
from sqlmodel import Session, col, select

from app.db import is_postgres
from app.models import JobRow, new_id, utcnow

log = logging.getLogger(__name__)

KIND_RUN = "run"
KIND_ZONE_BUILD = "zone_build"
PRIORITY_BACKGROUND = 0  # escenarios precargados y baselines al arrancar
PRIORITY_USER = 10  # lo que alguien está esperando


class JobStatus:
    QUEUED = "QUEUED"
    RUNNING = "RUNNING"
    DONE = "DONE"
    FAILED = "FAILED"


class JobQueue:
    def __init__(self, db_engine: Engine):
        self.db_engine = db_engine
        self._claim_lock = threading.Lock()
        self._wake = threading.Event()

    # ---------- Productor ----------

    def enqueue(self, session: Session, kind: str, ref_id: str, priority: int = PRIORITY_USER) -> JobRow:
        """Agrega el trabajo a la sesión SIN confirmar: el llamador hace commit junto con su propia fila."""
        job = JobRow(id=new_id("job"), kind=kind, ref_id=ref_id, priority=priority)
        session.add(job)
        return job

    def notify(self) -> None:
        """Despierta a los workers de este proceso (los de otros procesos lo ven en su siguiente poll)."""
        self._wake.set()

    def wait(self, timeout: float) -> None:
        if self._wake.wait(timeout):
            self._wake.clear()

    # ---------- Consumidor ----------

    def claim(self, worker_id: str) -> JobRow | None:
        with self._claim_lock, Session(self.db_engine) as session:
            query = (
                select(JobRow)
                .where(JobRow.status == JobStatus.QUEUED)
                .order_by(col(JobRow.priority).desc(), col(JobRow.created_at), col(JobRow.id))
                .limit(1)
            )
            if is_postgres(self.db_engine):
                query = query.with_for_update(skip_locked=True)
            job = session.exec(query).first()
            if job is None:
                return None
            claimed = session.exec(
                update(JobRow)
                .where(col(JobRow.id) == job.id, col(JobRow.status) == JobStatus.QUEUED)
                .values(status=JobStatus.RUNNING, locked_at=utcnow(), locked_by=worker_id)
            )
            session.commit()
            if claimed.rowcount != 1:
                return None
            session.refresh(job)
            session.expunge(job)
            return job

    def finish(self, job_id: str, error: dict | None = None) -> None:
        with Session(self.db_engine) as session:
            job = session.get(JobRow, job_id)
            if job is None:
                return
            job.status = JobStatus.FAILED if error else JobStatus.DONE
            job.error = error
            job.finished_at = utcnow()
            session.add(job)
            session.commit()

    def heartbeat(self, job_ids: list[str]) -> None:
        if not job_ids:
            return
        with Session(self.db_engine) as session:
            session.exec(update(JobRow).where(col(JobRow.id).in_(job_ids)).values(locked_at=utcnow()))
            session.commit()

    def recover_stale(self, stale_after_s: float | None) -> list[JobRow]:
        """Marca FAILED los trabajos RUNNING abandonados y devuelve (copias de) esos trabajos.

        `stale_after_s=None`: todos los RUNNING (arranque de la API con worker embedded: no hay otro worker vivo).
        Con un número: solo los que llevan más de ese tiempo sin latido (los que tiene un worker vivo se respetan).
        """
        with Session(self.db_engine) as session:
            query = select(JobRow).where(JobRow.status == JobStatus.RUNNING)
            if stale_after_s is not None:
                query = query.where(col(JobRow.locked_at) < utcnow() - timedelta(seconds=stale_after_s))
            stale = session.exec(query).all()
            for job in stale:
                job.status = JobStatus.FAILED
                job.error = {"code": "INTERNAL_ERROR", "message": "Interrupted by server restart"}
                job.finished_at = utcnow()
                session.add(job)
            session.commit()
            for job in stale:
                session.refresh(job)
                session.expunge(job)
            return list(stale)


class JobWorker:
    """`slots` hilos que toman trabajos de la cola + un hilo de latido y limpieza de colgados."""

    def __init__(
        self,
        queue: JobQueue,
        handlers: dict[str, Callable[[str], None]],
        slots: int,
        poll_s: float = 0.5,
        heartbeat_s: float = 15,
        stale_s: float = 90,
        on_stale: Callable[[list[JobRow]], None] | None = None,
    ):
        self.queue = queue
        self.handlers = handlers
        self.slots = max(1, slots)
        self.poll_s = poll_s
        self.heartbeat_s = heartbeat_s
        self.stale_s = stale_s
        self.on_stale = on_stale
        self.worker_id = f"{socket.gethostname()}-{os.getpid()}-{uuid4().hex[:4]}"
        self._stop = threading.Event()
        self._active: set[str] = set()
        self._active_lock = threading.Lock()
        self._threads: list[threading.Thread] = []

    def start(self) -> None:
        for i in range(self.slots):
            self._spawn(self._loop, f"worker-{i}")
        self._spawn(self._housekeeping, "worker-heartbeat")

    def stop(self) -> None:
        self._stop.set()
        self.queue.notify()
        for t in self._threads:
            t.join(timeout=1)  # los trabajos en curso no se esperan: el siguiente arranque los recupera

    def _spawn(self, target: Callable[[], None], name: str) -> None:
        t = threading.Thread(target=target, name=name, daemon=True)
        t.start()
        self._threads.append(t)

    def _loop(self) -> None:
        while not self._stop.is_set():
            try:
                job = self.queue.claim(self.worker_id)
            except Exception:
                log.exception("No se pudo tomar un trabajo de la cola")
                self._stop.wait(self.poll_s * 4)
                continue
            if job is None:
                self.queue.wait(self.poll_s)
                continue
            with self._active_lock:
                self._active.add(job.id)
            error = None
            try:
                self.handlers[job.kind](job.ref_id)
            except Exception as exc:
                log.exception("Trabajo %s (%s %s) falló", job.id, job.kind, job.ref_id)
                error = {"code": "INTERNAL_ERROR", "message": str(exc)[:300]}
            finally:
                with self._active_lock:
                    self._active.discard(job.id)
            self.queue.finish(job.id, error)

    def _housekeeping(self) -> None:
        while not self._stop.wait(self.heartbeat_s):
            try:
                with self._active_lock:
                    active = list(self._active)
                self.queue.heartbeat(active)
                stale = self.queue.recover_stale(self.stale_s)
                if stale and self.on_stale:
                    self.on_stale(stale)
            except Exception:
                log.exception("Error en latido/limpieza de trabajos")
