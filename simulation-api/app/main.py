import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlmodel import Session

from app.api import api_router
from app.config import API_VERSION, Settings, get_settings
from app.db import init_db, make_engine
from app.engine import build_engine
from app.errors import register_error_handlers
from app.services.runs import RunService
from app.services.scenarios import ensure_baselines, ensure_presets
from app.zone import ZoneRegistry

logging.basicConfig(level=logging.INFO)


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        db_engine = make_engine(settings.database_url)
        init_db(db_engine)
        zones = ZoneRegistry(settings.zones_dir)
        run_service = RunService(
            db_engine,
            build_engine(settings, zones),
            duration_s=settings.sim_duration_s,
            max_workers=settings.max_parallel_runs,
        )
        run_service.recover_stale_runs()

        app.state.db_engine = db_engine
        app.state.zones = zones
        app.state.run_service = run_service
        app.state.settings = settings

        with Session(db_engine) as session:
            ensure_baselines(session, zones)
            preset_ids = ensure_presets(session, zones)
            if settings.run_baseline_on_startup:
                # Baselines primero, luego presets: la demo arranca con todo calculado (no-op si hay caché válido).
                for scenario_id in [z.baseline_scenario_id for z in zones.all()] + preset_ids:
                    run_service.start_run(session, scenario_id)

        yield
        run_service.shutdown()

    app = FastAPI(
        title="Swagon - Simulation API",
        version=API_VERSION,
        description="Backend de simulación del Digital Twin de movilidad. Contrato: contracts/simulation-api.yaml",
        lifespan=lifespan,
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    register_error_handlers(app)
    app.include_router(api_router)

    @app.get("/health", tags=["health"])
    def health() -> dict[str, str]:
        return {"status": "ok", "engine": settings.engine}

    return app


app = create_app()
