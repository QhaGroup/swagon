import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlmodel import Session

from app.api import api_router
from app.config import API_VERSION, Settings, get_settings
from app.errors import register_error_handlers
from app.services.jobs import PRIORITY_BACKGROUND
from app.runtime import build_runtime
from app.services.scenarios import ensure_baselines, ensure_presets
from app.services.streets import load_streets

logging.basicConfig(level=logging.INFO)


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        rt = build_runtime(settings)
        if settings.worker_mode == "embedded":
            # Sin otro worker vivo: todo lo que quedó RUNNING por un reinicio no va a terminar.
            stale = rt.queue.recover_stale(None)
            if stale:
                rt.zone_service.fail_interrupted(stale)
        load_streets(rt.db_engine, settings.city_dir)

        app.state.runtime = rt
        app.state.db_engine = rt.db_engine
        app.state.zones = rt.zones
        app.state.run_service = rt.runs
        app.state.zone_service = rt.zone_service
        app.state.settings = settings

        with Session(rt.db_engine) as session:
            ensure_baselines(session, rt.zones)
            preset_ids = ensure_presets(session, rt.zones)
            if settings.run_baseline_on_startup:
                # Baselines con prioridad de usuario (toda comparación los necesita); los presets van al fondo de
                # la cola para que una persona no espere detrás de ellos. No-op si hay caché válido.
                for z in rt.zones.all():
                    rt.runs.start_run(session, z.baseline_scenario_id)
                for scenario_id in preset_ids:
                    rt.runs.start_run(session, scenario_id, priority=PRIORITY_BACKGROUND)

        if settings.worker_mode == "embedded":
            rt.start_worker()  # después de encolar: arranca con la cola completa

        yield
        rt.shutdown()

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
        return {"status": "ok", "engine": settings.engine, "worker": settings.worker_mode}

    return app


app = create_app()
