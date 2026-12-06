import logging

from app.config import Settings
from app.engine.base import ProgressCallback, SimulationEngine, SimulationError, SimulationOutput, SimulationSpec
from app.zone import ZoneRegistry

__all__ = ["SimulationEngine", "SimulationError", "SimulationOutput", "SimulationSpec", "build_engine"]

log = logging.getLogger(__name__)


class AutoEngine(SimulationEngine):
    """SUMO para las zonas que tienen red generada; fake para el resto."""

    def __init__(self, sumo, fake: SimulationEngine):
        self.sumo = sumo
        self.fake = fake

    def _pick(self, zone_id: str) -> SimulationEngine:
        return self.sumo if self.sumo.has_zone(zone_id) else self.fake

    def fingerprint(self, zone_id: str) -> str:
        return self._pick(zone_id).fingerprint(zone_id)

    def run(self, spec: SimulationSpec, on_progress: ProgressCallback) -> SimulationOutput:
        return self._pick(spec.zone_id).run(spec, on_progress)


def build_engine(settings: Settings, zones: ZoneRegistry) -> SimulationEngine:
    from app.engine.fake import FakeEngine

    fake = FakeEngine(zones, delay_s=settings.fake_engine_delay_s)
    if settings.engine == "fake":
        return fake

    from app.engine.sumo_tools import sumo_available

    if not sumo_available():
        if settings.engine == "sumo":
            raise RuntimeError("APP_ENGINE=sumo pero SUMO no está instalado: uv sync --extra sumo")
        log.warning("SUMO no está instalado: todas las zonas usan el engine fake")
        return fake

    from app.engine.sumo import SumoEngine

    sumo = SumoEngine(settings.sumo_root, timeout_s=settings.sim_timeout_s, keep_outputs=settings.keep_sim_outputs,
                      replications=settings.sim_replications, warmup_s=settings.sim_warmup_s,
                      cooldown_s=settings.sim_cooldown_s, explored_root=settings.data_dir / "zones")
    for zone in zones.all():
        log.info("Zona %s -> engine %s", zone.id, "sumo" if sumo.has_zone(zone.id) else "fake")
    return sumo if settings.engine == "sumo" else AutoEngine(sumo, fake)
