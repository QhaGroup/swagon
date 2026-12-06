"""Orquestación de simulaciones: crea runs (y los encola) y guarda resultados.

Los runs PENDING son trabajos de la cola en la base (`services/jobs.py`); un worker llama a `execute`.
"""

import logging
import threading

from sqlalchemy import Engine
from sqlmodel import Session, col, select

from app.engine import SimulationEngine, SimulationError, SimulationSpec
from app.errors import ApiError, not_found
from app.models import RunRow, ScenarioRow, new_id, utcnow
from app.schemas import EdgeMetrics, InterventionList, Metric, Run, RunError, RunStatus
from app.services.jobs import KIND_RUN, PRIORITY_USER, JobQueue
from app.services.scenarios import as_utc, get_row, latest_run

log = logging.getLogger(__name__)

ACTIVE_OR_DONE = [RunStatus.PENDING, RunStatus.RUNNING, RunStatus.DONE]


class RunService:
    def __init__(self, db_engine: Engine, sim_engine: SimulationEngine, duration_s: int, jobs: JobQueue):
        self.db_engine = db_engine
        self.sim_engine = sim_engine
        self.duration_s = duration_s
        self.jobs = jobs
        self._lock = threading.Lock()

    # ---------- API ----------

    def start_run(
        self, session: Session, scenario_id: str, force: bool = False, priority: int = PRIORITY_USER
    ) -> RunRow:
        scenario = get_row(session, scenario_id)
        fingerprint = f"{self.sim_engine.fingerprint(scenario.zone_id)}-m{self.duration_s}"
        with self._lock:
            if not force:
                # Caché: solo sirve un resultado calculado con la misma red y demanda.
                existing = latest_run(session, scenario_id, ACTIVE_OR_DONE, fingerprint=fingerprint)
                if existing:
                    return existing  # resultado cacheado o ejecución en curso
            run = RunRow(
                id=new_id("run"), scenario_id=scenario_id, status=RunStatus.PENDING, fingerprint=fingerprint
            )
            session.add(run)
            self.jobs.enqueue(session, KIND_RUN, run.id, priority)  # run y trabajo se confirman juntos
            session.commit()
            session.refresh(run)
        self.jobs.notify()
        return run

    def fail_interrupted(self, run_ids: list[str]) -> None:
        """Runs cuyo trabajo quedó colgado (reinicio o worker muerto): nunca van a terminar, marcarlos FAILED."""
        with Session(self.db_engine) as session:
            for run in session.exec(select(RunRow).where(col(RunRow.id).in_(run_ids))).all():
                if run.status in (RunStatus.PENDING, RunStatus.RUNNING):
                    run.status = RunStatus.FAILED
                    run.error = {"code": "INTERNAL_ERROR", "message": "Interrupted by server restart"}
                    run.finished_at = utcnow()
                    session.add(run)
            session.commit()

    # ---------- Ejecución (la llama un worker) ----------

    def execute(self, run_id: str) -> None:
        with Session(self.db_engine) as session:
            run = session.get(RunRow, run_id)
            if run is None or run.status != RunStatus.PENDING:
                return  # ya se resolvió (p. ej. se marcó FAILED al recuperar un trabajo colgado)
            scenario = session.get(ScenarioRow, run.scenario_id)
            run.status = RunStatus.RUNNING
            run.started_at = utcnow()
            session.add(run)
            session.commit()

            spec = SimulationSpec(
                scenario_id=scenario.id,
                zone_id=scenario.zone_id,
                interventions=InterventionList.validate_python(scenario.interventions),
                duration_s=self.duration_s,
            )

            progress_lock = threading.Lock()

            def on_progress(p: float) -> None:
                # Un engine puede reportar desde varios hilos (réplicas): la sesión no es thread-safe.
                with progress_lock:
                    run.progress = round(min(max(p, 0.0), 0.99), 2)  # 1.0 solo al terminar
                    session.add(run)
                    session.commit()

            try:
                output = self.sim_engine.run(spec, on_progress)
                run.status = RunStatus.DONE
                run.progress = 1.0
                run.metrics = [m.model_dump() for m in output.metrics]
                run.edge_metrics = [e.model_dump() for e in output.edge_metrics]
                run.trips = {str(s): t for s, t in output.trips.items()} if output.trips else None
                run.replicate_metrics = (
                    {"window": output.window, "seeds": {str(s): m for s, m in output.replicate_metrics.items()}}
                    if output.replicate_metrics
                    else None
                )
            except SimulationError as exc:
                log.warning("Run %s failed: %s", run_id, exc.message)
                run.status = RunStatus.FAILED
                run.error = {"code": exc.code, "message": exc.message}
            except Exception:
                log.exception("Run %s crashed", run_id)
                run.status = RunStatus.FAILED
                run.error = {"code": "INTERNAL_ERROR", "message": "Unexpected simulation error"}
            run.finished_at = utcnow()
            session.add(run)
            session.commit()


# ---------- Lectura ----------


def get_run_row(session: Session, run_id: str) -> RunRow:
    run = session.get(RunRow, run_id)
    if run is None:
        raise not_found("Run", run_id)
    return run


def require_done(run: RunRow) -> None:
    if run.status != RunStatus.DONE:
        raise ApiError(409, "RUN_NOT_DONE", f"Run {run.id} is {run.status}")


def to_schema(run: RunRow) -> Run:
    return Run(
        id=run.id,
        scenario_id=run.scenario_id,
        status=RunStatus(run.status),
        progress=run.progress,
        created_at=as_utc(run.created_at),
        started_at=as_utc(run.started_at),
        finished_at=as_utc(run.finished_at),
        error=RunError.model_validate(run.error) if run.error else None,
        metrics=[Metric.model_validate(m) for m in run.metrics] if run.metrics else None,
    )


def edge_metrics(run: RunRow) -> list[EdgeMetrics]:
    require_done(run)
    return [EdgeMetrics.model_validate(e) for e in run.edge_metrics or []]
