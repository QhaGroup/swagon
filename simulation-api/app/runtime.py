"""Ensamblado de servicios compartido por la API (lifespan) y el worker externo (`python -m app.worker`)."""

import logging
from dataclasses import dataclass

from sqlalchemy import Engine

from app.config import Settings
from app.db import init_db, make_engine
from app.engine import build_engine
from app.services.jobs import KIND_RUN, KIND_ZONE_BUILD, JobQueue, JobWorker
from app.services.runs import RunService
from app.services.zones import ZoneService
from app.zone import ZoneRegistry

log = logging.getLogger(__name__)


@dataclass
class Runtime:
    settings: Settings
    db_engine: Engine
    zones: ZoneRegistry
    queue: JobQueue
    runs: RunService
    zone_service: ZoneService
    worker: JobWorker | None = None

    def start_worker(self) -> JobWorker:
        s = self.settings
        self.worker = JobWorker(
            self.queue,
            {KIND_RUN: self.runs.execute, KIND_ZONE_BUILD: self.zone_service.build},
            slots=s.worker_slots, poll_s=s.job_poll_s, heartbeat_s=s.job_heartbeat_s, stale_s=s.job_stale_s,
            on_stale=self.zone_service.fail_interrupted,
        )  # fmt: skip
        self.worker.start()
        return self.worker

    def shutdown(self) -> None:
        if self.worker:
            self.worker.stop()
        self.db_engine.dispose()


def build_runtime(settings: Settings) -> Runtime:
    db_engine = make_engine(settings.database_url)
    init_db(db_engine)
    zones = ZoneRegistry(settings.zones_dir, settings.data_dir, db_engine)
    queue = JobQueue(db_engine)
    runs = RunService(db_engine, build_engine(settings, zones), duration_s=settings.sim_duration_s, jobs=queue)
    zone_service = ZoneService(db_engine, zones, settings, queue, runs)
    zone_service.sync_curated()
    zone_service.rebuild_outdated()
    zones.refresh()  # zonas exploradas que ya estaban READY
    return Runtime(settings, db_engine, zones, queue, runs, zone_service)
