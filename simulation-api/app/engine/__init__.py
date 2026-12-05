from app.config import Settings
from app.engine.base import SimulationEngine, SimulationError, SimulationOutput, SimulationSpec
from app.zone import ZoneRegistry

__all__ = ["SimulationEngine", "SimulationError", "SimulationOutput", "SimulationSpec", "build_engine"]


def build_engine(settings: Settings, zones: ZoneRegistry) -> SimulationEngine:
    if settings.engine == "sumo":
        from app.engine.sumo import SumoEngine

        return SumoEngine(settings.sumo_root)

    from app.engine.fake import FakeEngine

    return FakeEngine(zones, delay_s=settings.fake_engine_delay_s)
