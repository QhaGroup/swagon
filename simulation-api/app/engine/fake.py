"""Motor falso: resultados plausibles y deterministas, sin SUMO.

Sirve para que frontend e IA trabajen desde el día 1 y como respaldo en la demo.
Mismas intervenciones en la misma zona => mismos números.
También simula efectos secundarios por calle (tráfico desviado), que es la historia central de la demo.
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
from app.zone import Zone, ZoneRegistry

BASELINE = {
    "avg_travel_time": 270.0,
    "avg_waiting_time": 95.0,
    "avg_speed": 22.0,
    "avg_queue_length": 45.0,
    "max_queue_length": 320.0,
    "throughput": 1800.0,
    "pending_trips": 120.0,
    "co2_total": 500.0,
}
# Métricas que empeoran cuando la zona está más congestionada (el resto mejora).
INVERSE = {"avg_speed", "throughput"}

EFFECTS = {
    "LANE_CLOSURE": {
        "avg_travel_time": 1.10, "avg_waiting_time": 1.25, "avg_speed": 0.92, "avg_queue_length": 1.30,
        "max_queue_length": 1.35, "throughput": 0.95, "pending_trips": 1.30, "co2_total": 1.06,
    },
    "BUS_LANE": {
        "avg_travel_time": 0.97, "avg_waiting_time": 1.05, "avg_speed": 1.02, "avg_queue_length": 1.10,
        "max_queue_length": 1.12, "throughput": 1.01, "pending_trips": 0.95, "co2_total": 0.96,
    },
}


def _rng(*parts: object) -> random.Random:
    return random.Random(hashlib.sha256(json.dumps(parts, sort_keys=True, default=str).encode()).hexdigest())


def _clamp(x: float, lo: float = 0.02, hi: float = 0.98) -> float:
    return max(lo, min(hi, x))


class FakeEngine(SimulationEngine):
    def __init__(self, zones: ZoneRegistry, delay_s: float = 3.0):
        self.zones = zones
        self.delay_s = delay_s

    def fingerprint(self, zone_id: str) -> str:
        return "fake-v4"

    def run(self, spec: SimulationSpec, on_progress: ProgressCallback) -> SimulationOutput:
        steps = 10
        for i in range(steps):
            if self.delay_s:
                time.sleep(self.delay_s / steps)
            on_progress((i + 1) / steps)

        zone = self.zones.get(spec.zone_id)
        ivs = [iv.model_dump(exclude={"summary"}) for iv in spec.interventions]
        rng = _rng(spec.zone_id, ivs)

        # Cada zona tiene su propio nivel de congestión base.
        load = _rng(spec.zone_id).uniform(0.8, 1.3)
        values = {k: (v / load if k in INVERSE else v * load) for k, v in BASELINE.items()}

        for iv in spec.interventions:
            for key, f in self._global_factors(zone, iv, rng).items():
                values[key] *= f

        if spec.interventions:  # ruido pequeño para que no se vea "de cartón"
            for key in values:
                values[key] *= rng.uniform(0.99, 1.01)

        metrics = [build_metric(k, v) for k, v in values.items()]
        return SimulationOutput(
            metrics=metrics,
            edge_metrics=self._edge_metrics(zone, spec, rng),
            trips=self._trips(zone, spec, values["avg_travel_time"] / (BASELINE["avg_travel_time"] * load)),
            replicate_metrics=self._replicates(spec, values),
        )

    def _replicates(self, spec: SimulationSpec, values: dict[str, float]) -> dict[int, dict[str, float]]:
        """Métricas por semilla: variación por semilla común a todos los runs (±3%, como el caos de SUMO) más un
        ruido propio del escenario (±0,5%). Así un cambio chico queda dentro del IC y uno grande no."""
        ivs = [iv.model_dump(exclude={"summary"}) for iv in spec.interventions]
        out = {}
        for seed in (42, 43, 44):
            shared, own = _rng(spec.zone_id, "seed", seed), _rng(spec.zone_id, "seed-own", seed, ivs)
            out[seed] = {
                k: build_metric(k, v * shared.uniform(0.97, 1.03) * (own.uniform(0.995, 1.005) if ivs else 1)).value
                for k, v in values.items()
            }
        return out

    # ---------- Viajes por vehículo (comparación pareada) ----------

    def _trips(self, zone: Zone, spec: SimulationSpec, factor: float) -> dict[int, dict[str, list]]:
        """Mismos vehículos (ids, origen, clase, duración base) en todos los runs de una zona; solo cambia
        la duración por el efecto de las intervenciones. Con intervenciones, ~8% de los viajes no termina (si empeora)."""
        edges = sorted(zone.edges) or ["edge"]
        trips: dict[int, dict[str, list]] = {}
        for seed in (42, 43, 44):
            base_rng = _rng(spec.zone_id, "trips", seed)
            effect_rng = _rng(spec.zone_id, "effect", seed, [iv.model_dump(exclude={"summary"}) for iv in spec.interventions])
            seed_trips: dict[str, list] = {}
            for i in range(300):
                bus = i % 25 == 0
                base = base_rng.uniform(120, 420) * (1.2 if bus else 1.0)
                origin = base_rng.choice(edges)
                noise = effect_rng.uniform(0.9, 1.1) if spec.interventions else 1.0
                lost = bool(spec.interventions) and factor > 1 and effect_rng.random() < 0.08
                if not lost:
                    seed_trips[f"veh{i}"] = [round(base * factor * noise, 1), "b" if bus else "c", origin]
            trips[seed] = seed_trips
        return trips

    # ---------- Métricas globales ----------

    def _global_factors(self, zone: Zone, iv, rng: random.Random) -> dict[str, float]:
        if isinstance(iv, (LaneClosureIntervention, BusLaneIntervention)):
            return EFFECTS[iv.type]
        if isinstance(iv, SpeedLimitIntervention):
            speeds = [zone.edges.get(e, {}).get("speed_kmh", 50) for e in iv.params.edge_ids]
            r = 1 - iv.params.speed_kmh / (sum(speeds) / len(speeds))  # >0 si se reduce la velocidad
            return {
                "avg_travel_time": 1 + 0.08 * r, "avg_waiting_time": 1 + 0.04 * r, "avg_speed": 1 - 0.10 * r,
                "avg_queue_length": 1 + 0.03 * r, "max_queue_length": 1 + 0.03 * r, "throughput": 1 - 0.02 * r,
                "pending_trips": 1 + 0.05 * r, "co2_total": 1 - 0.05 * r,
            }
        if isinstance(iv, TrafficLightTimingIntervention):
            r = rng.uniform(-0.12, 0.04)  # cambiar semáforos suele mejorar algo
            return {
                "avg_travel_time": 1 + r, "avg_waiting_time": 1 + 1.5 * r, "avg_speed": 1 - 0.8 * r,
                "avg_queue_length": 1 + 1.5 * r, "max_queue_length": 1 + 1.5 * r, "throughput": 1 - 0.3 * r,
                "pending_trips": 1 + 2 * r, "co2_total": 1 + 0.5 * r,
            }
        return {}

    # ---------- Métricas por calle (con efectos secundarios) ----------

    def _edge_metrics(self, zone: Zone, spec: SimulationSpec, rng: random.Random) -> list[EdgeMetrics]:
        congestion = {e: _rng(zone.id, e).uniform(0.15, 0.65) for e in zone.edges}
        speed_cap = {e: float(p.get("speed_kmh", 50)) for e, p in zone.edges.items()}

        def spill(exclude: set[str], amount: float, n: int) -> None:
            candidates = sorted(set(congestion) - exclude)
            for e in rng.sample(candidates, min(n, len(candidates))):
                congestion[e] += amount

        for iv in spec.interventions:
            match iv:
                case LaneClosureIntervention(params=p):
                    congestion[p.edge_id] += 0.25
                    spill({p.edge_id}, 0.18, 2)  # tráfico desviado a calles vecinas (≥ umbral de riesgo)
                case BusLaneIntervention(params=p):
                    congestion[p.edge_id] += 0.10  # autos pierden una pista
                    spill({p.edge_id}, 0.13, 1)  # sobre el umbral por calle (0,12)
                case SpeedLimitIntervention(params=p):
                    for e in p.edge_ids:
                        speed_cap[e] = p.speed_kmh
                        congestion[e] -= 0.03
                case TrafficLightTimingIntervention(params=p):
                    tls = zone.traffic_lights[p.tls_id]
                    if not tls.controlled_edges:
                        continue
                    # Más verde en fase 0 favorece al primer acceso y castiga a los demás.
                    new = {ph.index: ph.duration_s for ph in p.phase_durations}
                    old0 = tls.phases[0].duration_s
                    favored_first = new.get(0, old0) >= old0
                    main, others = tls.controlled_edges[0], tls.controlled_edges[1:]
                    sign = 1 if favored_first else -1
                    congestion[main] -= 0.15 * sign
                    for e in others:
                        congestion[e] += 0.13 * sign  # sobre el umbral por calle (0,12)

        out = []
        for e in zone.edges:
            c = _clamp(congestion[e])
            out.append(
                EdgeMetrics(
                    edge_id=e,
                    mean_speed_kmh=round(speed_cap[e] * (1 - c * 0.8), 1),
                    waiting_time_s=round(c * 800, 1),
                    congestion=round(c, 2),
                    vehicles=int(300 + 900 * c),
                )
            )
        return out
