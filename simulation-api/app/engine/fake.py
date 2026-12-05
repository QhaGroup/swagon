"""Motor falso: resultados plausibles y deterministas, sin SUMO.

Sirve para que frontend e IA trabajen desde el día 1 y como respaldo en la demo.
Mismas intervenciones => mismos números.
"""

import hashlib
import json
import random
import time

from app.engine.base import ProgressCallback, SimulationEngine, SimulationOutput, SimulationSpec
from app.metrics import build_metric
from app.schemas import (
    BusLaneIntervention,
    EdgeMetrics,
    LaneClosureIntervention,
    SpeedLimitIntervention,
    TrafficLightTimingIntervention,
)
from app.zone import Zone

BASELINE = {
    "avg_travel_time": 340.0,
    "avg_waiting_time": 95.0,
    "avg_queue_length": 45.0,
    "throughput": 1800.0,
    "co2_total": 500.0,
}

# Multiplicadores por tipo: (travel_time, waiting, queue, throughput, co2)
EFFECTS = {
    "LANE_CLOSURE": (1.10, 1.25, 1.30, 0.95, 1.06),
    "BUS_LANE": (0.97, 1.05, 1.10, 1.01, 0.96),
}
KEYS = list(BASELINE)


class FakeEngine(SimulationEngine):
    def __init__(self, zone: Zone, delay_s: float = 3.0):
        self.zone = zone
        self.delay_s = delay_s

    def run(self, spec: SimulationSpec, on_progress: ProgressCallback) -> SimulationOutput:
        steps = 10
        for i in range(steps):
            if self.delay_s:
                time.sleep(self.delay_s / steps)
            on_progress((i + 1) / steps)

        seed_src = json.dumps([iv.model_dump(exclude={"summary"}) for iv in spec.interventions], sort_keys=True)
        rng = random.Random(hashlib.sha256(seed_src.encode()).hexdigest())

        values = dict(BASELINE)
        affected_edges: set[str] = set()
        for iv in spec.interventions:
            factors = self._factors(iv, rng)
            for key, f in zip(KEYS, factors):
                values[key] *= f
            affected_edges |= self._edges_of(iv)

        if spec.interventions:  # ruido pequeño para que no se vea "de cartón"
            for key in KEYS:
                values[key] *= rng.uniform(0.99, 1.01)

        metrics = [build_metric(k, round(v) if k == "throughput" else v) for k, v in values.items()]
        return SimulationOutput(metrics=metrics, edge_metrics=self._edge_metrics(spec, affected_edges))

    def _factors(self, iv, rng: random.Random) -> tuple[float, ...]:
        if isinstance(iv, (LaneClosureIntervention, BusLaneIntervention)):
            return EFFECTS[iv.type]
        if isinstance(iv, SpeedLimitIntervention):
            base_speed = sum(self.zone.edges.get(e, {}).get("speed_kmh", 50) for e in iv.params.edge_ids) / len(
                iv.params.edge_ids
            )
            r = 1 - iv.params.speed_kmh / base_speed  # >0 si se reduce la velocidad
            return (1 + 0.08 * r, 1 + 0.04 * r, 1 + 0.03 * r, 1 - 0.02 * r, 1 - 0.05 * r)
        if isinstance(iv, TrafficLightTimingIntervention):
            r = rng.uniform(-0.08, 0.05)
            return (1 + r, 1 + 1.5 * r, 1 + 1.5 * r, 1 - 0.3 * r, 1 + 0.5 * r)
        return (1.0,) * len(KEYS)

    @staticmethod
    def _edges_of(iv) -> set[str]:
        if isinstance(iv, SpeedLimitIntervention):
            return set(iv.params.edge_ids)
        if isinstance(iv, (LaneClosureIntervention, BusLaneIntervention)):
            return {iv.params.edge_id}
        return set()

    def _edge_metrics(self, spec: SimulationSpec, affected: set[str]) -> list[EdgeMetrics]:
        rng = random.Random(42)  # base estable por calle
        out = []
        for edge_id, props in self.zone.edges.items():
            congestion = rng.uniform(0.1, 0.7)
            if edge_id in affected:
                congestion = min(1.0, congestion + 0.2)
            speed = props.get("speed_kmh", 50) * (1 - congestion * 0.8)
            out.append(
                EdgeMetrics(
                    edge_id=edge_id,
                    mean_speed_kmh=round(speed, 1),
                    waiting_time_s=round(congestion * 800, 1),
                    congestion=round(congestion, 2),
                )
            )
        return out
