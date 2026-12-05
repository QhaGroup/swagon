from app.config import Settings
from app.engine.base import SimulationEngine, SimulationError, SimulationOutput, SimulationSpec
from app.zone import Zone

__all__ = ["SimulationEngine", "SimulationError", "SimulationOutput", "SimulationSpec", "build_engine"]


def build_engine(settings: Settings, zone: Zone) -> SimulationEngine:
    if settings.engine == "sumo":
        from app.engine.sumo import SumoEngine

        return SumoEngine(settings.sumo_dir)

    from app.engine.fake import FakeEngine

    return FakeEngine(zone, delay_s=settings.fake_engine_delay_s)
