"""Cola de trabajos: claim exclusivo, orden, recuperación de colgados y worker."""

import threading
import time
from datetime import timedelta

import pytest
from sqlmodel import Session, select

from app.config import Settings
from app.db import init_db, make_engine
from app.models import JobRow, utcnow
from app.services.jobs import JobQueue, JobStatus, JobWorker
from tests.conftest import FIXTURE_ZONES, TEST_DATABASE_URL, wait_done


@pytest.fixture
def queue(tmp_path):
    engine = make_engine(TEST_DATABASE_URL or f"sqlite:///{tmp_path}/q.db")
    if TEST_DATABASE_URL:
        from sqlmodel import SQLModel

        init_db(engine)
        SQLModel.metadata.drop_all(engine)
    init_db(engine)
    yield JobQueue(engine)
    engine.dispose()


def enqueue(queue, n, kind="run"):
    with Session(queue.db_engine) as s:
        for i in range(n):
            queue.enqueue(s, kind, f"ref-{i}")
        s.commit()


def test_claim_is_fifo_and_exclusive(queue):
    enqueue(queue, 3)
    first = queue.claim("w1")
    assert first.ref_id == "ref-0" and first.status == JobStatus.RUNNING and first.locked_by == "w1"
    assert queue.claim("w2").ref_id == "ref-1"
    assert queue.claim("w1").ref_id == "ref-2"
    assert queue.claim("w1") is None


def test_concurrent_claims_never_duplicate(queue):
    enqueue(queue, 40)
    claimed, lock = [], threading.Lock()

    def work(name):
        while (job := queue.claim(name)) is not None:
            with lock:
                claimed.append(job.id)

    threads = [threading.Thread(target=work, args=(f"w{i}",)) for i in range(6)]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert len(claimed) == 40 and len(set(claimed)) == 40


def test_separate_queues_on_same_db_do_not_duplicate(queue):
    """Dos workers (procesos distintos) comparten la base pero no el lock en proceso."""
    other = JobQueue(queue.db_engine)
    enqueue(queue, 30)
    claimed, lock = [], threading.Lock()

    def work(q, name):
        while (job := q.claim(name)) is not None:
            with lock:
                claimed.append(job.id)

    threads = [threading.Thread(target=work, args=(q, n)) for q, n in [(queue, "a"), (other, "b"), (queue, "c"), (other, "d")]]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert len(claimed) == 30 and len(set(claimed)) == 30


def test_recover_stale_respects_live_heartbeats(queue):
    enqueue(queue, 2)
    old, fresh = queue.claim("dead"), queue.claim("alive")
    with Session(queue.db_engine) as s:
        j = s.get(JobRow, old.id)
        j.locked_at = utcnow() - timedelta(minutes=10)
        s.add(j)
        s.commit()
    failed = queue.recover_stale(90)
    assert [j.id for j in failed] == [old.id]
    with Session(queue.db_engine) as s:
        assert s.get(JobRow, old.id).status == JobStatus.FAILED
        assert s.get(JobRow, fresh.id).status == JobStatus.RUNNING  # otro worker vivo lo tiene
    assert [j.id for j in queue.recover_stale(None)] == [fresh.id]  # arranque embedded: todos


def test_worker_runs_handlers_and_records_failures(queue):
    enqueue(queue, 2)
    seen = []

    def handler(ref):
        seen.append(ref)
        if ref == "ref-1":
            raise RuntimeError("boom")

    worker = JobWorker(queue, {"run": handler}, slots=2, poll_s=0.02, heartbeat_s=0.05)
    worker.start()
    try:
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            with Session(queue.db_engine) as s:
                statuses = {j.ref_id: j.status for j in s.exec(select(JobRow))}
            if JobStatus.QUEUED not in statuses.values() and JobStatus.RUNNING not in statuses.values():
                break
            time.sleep(0.02)
    finally:
        worker.stop()
    assert sorted(seen) == ["ref-0", "ref-1"]
    assert statuses == {"ref-0": JobStatus.DONE, "ref-1": JobStatus.FAILED}


def test_worker_mode_off_keeps_runs_pending(tmp_path):
    from fastapi.testclient import TestClient

    from app.main import create_app

    settings = Settings(
        database_url=f"sqlite:///{tmp_path}/off.db", fake_engine_delay_s=0, engine="fake", zones_dir=FIXTURE_ZONES,
        data_dir=tmp_path / "d", worker_mode="off",
    )  # fmt: skip
    with TestClient(create_app(settings)) as c:
        time.sleep(0.3)
        run = c.get("/api/v1/scenarios/baseline-demo-centro").json()["latest_run"]
        assert run["status"] == "PENDING"
        # Un worker "externo" (otro runtime sobre la misma base) la termina.
        from app.runtime import build_runtime

        rt = build_runtime(settings)
        rt.start_worker()
        try:
            assert wait_done(c, run["id"])["status"] == "DONE"
        finally:
            rt.shutdown()


def test_embedded_restart_fails_interrupted_runs_but_keeps_queued(tmp_path):
    from fastapi.testclient import TestClient

    from app.main import create_app
    from app.models import RunRow

    settings = Settings(
        database_url=f"sqlite:///{tmp_path}/r.db", fake_engine_delay_s=0, engine="fake", zones_dir=FIXTURE_ZONES,
        data_dir=tmp_path / "d", worker_mode="off", run_baseline_on_startup=False,
    )  # fmt: skip
    with TestClient(create_app(settings)) as c:
        queued = c.post("/api/v1/scenarios/baseline-demo-centro/runs").json()["id"]
        running = c.post("/api/v1/scenarios/baseline-demo-centro/runs", json={"force": True}).json()["id"]
        # Simula un worker que murió con el segundo run a medias
        job = c.app.state.runtime.queue.claim("muerto")
        with Session(c.app.state.db_engine) as s:
            r = s.get(RunRow, job.ref_id)
            r.status = "RUNNING"
            s.add(r)
            s.commit()
    settings.worker_mode = "embedded"
    with TestClient(create_app(settings)) as c:
        statuses = {rid: wait_done(c, rid)["status"] for rid in (queued, running)}
    assert sorted(statuses.values()) == ["DONE", "FAILED"]


def test_user_jobs_go_before_background_presets(queue):
    from app.services.jobs import PRIORITY_BACKGROUND

    with Session(queue.db_engine) as s:
        queue.enqueue(s, "run", "preset-1", PRIORITY_BACKGROUND)
        queue.enqueue(s, "run", "preset-2", PRIORITY_BACKGROUND)
        s.commit()
    enqueue(queue, 1)  # pedido por una persona: prioridad por defecto
    assert [queue.claim("w").ref_id for _ in range(3)] == ["ref-0", "preset-1", "preset-2"]
