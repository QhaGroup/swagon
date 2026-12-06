"""Comparación baseline vs propuesto: métricas globales, impacto por calle e Impact Score.

Todo es determinista: la IA explica estos números, no los inventa.
"""

from math import sqrt
from statistics import mean, median, stdev

from sqlmodel import Session

from app.catalog import COMPLEXITY_BY_TYPE
from app.errors import ApiError
from app.metrics import IMPACT_WEIGHTS
from app.schemas import (
    BusLaneIntervention,
    Comparison,
    ComparisonMethod,
    ComparisonMetric,
    ComparisonScenario,
    EdgeImpact,
    EdgeMetrics,
    ImpactScore,
    Intervention,
    InterventionList,
    LaneClosureIntervention,
    Metric,
    RunStatus,
    SpeedLimitIntervention,
    TripAnalysis,
    TripGroup,
)
from app.services.scenarios import get_row, latest_run
from app.zone import Zone, ZoneRegistry

# Cambio mínimo de congestión (0-1) para mostrar una calle: p99,5 del ruido medido con intervenciones casi nulas
# (scripts/measure_noise.py, docs/noise-study.md). Con 0,05 un +1 s en un semáforo "afectaba" 13-19 calles.
EDGE_THRESHOLD = 0.12
MAX_EDGE_IMPACTS = 20  # con SUMO real hay cientos de calles: solo las más afectadas
MIN_EDGE_VEHICLES = 30  # calles con menos tráfico que esto (en ambos escenarios) son ruido estadístico
# Para el riesgo solo cuentan empeoramientos claros. Medido con 12 réplicas (docs/noise-study.md): un +1 s en un
# semáforo (sin efecto real) empeora 0-1 calles en ≥15 pts; cerrar una pista en Lota, 15.
SECONDARY_THRESHOLD = 0.15
RISK_LOW_MAX, RISK_MEDIUM_MAX = 2, 5
METRIC_CLIP_PCT = 20.0  # un cambio de ±20% en una métrica ya es "máximo" para el score
LEVELS = ["low", "medium", "high"]
# Comparación pareada: un viaje "cambia" si varía más que max(15 s, 10%).
TRIP_MIN_DELTA_S, TRIP_MIN_DELTA_PCT = 15.0, 0.10
MIN_GROUP_TRIPS = 30
# Buses: ~10 por semilla en la demanda actual (~28 en 3 semillas). Es el grupo que importa para la pista bus.
MIN_BUS_TRIPS = 20
# Con la red real la mediana por viaje es 0 (la mayoría no cambia): las reglas usan el balance
# (fracción que empeora - fracción que mejora), no la mediana.
GROUP_DIVERGENCE_SHARE = 0.10
SIMPSON_MARGIN = 0.02
MAX_STREET_GROUPS = 5
LOST_TRIPS_WARN = 0.05  # >5% de los viajes de baseline que ya no terminan (neto de los que ahora sí terminan)
CONFIDENCE = 0.95
# t de Student (cuantil 0,975, IC 95% bilateral) por grados de libertad. Sin scipy: tabla estándar.
_T975 = {1: 12.706, 2: 4.303, 3: 3.182, 4: 2.776, 5: 2.571, 6: 2.447, 7: 2.365, 8: 2.306, 9: 2.262, 10: 2.228,
         11: 2.201, 12: 2.179, 13: 2.160, 14: 2.145, 15: 2.131, 16: 2.120, 17: 2.110, 18: 2.101, 19: 2.093,
         20: 2.086, 25: 2.060, 30: 2.042, 40: 2.021, 60: 2.000, 120: 1.980}  # fmt: skip


def t975(df: int) -> float:
    """Cuantil t conservador: el de los grados de libertad tabulados más cercanos por debajo."""
    return _T975[max(k for k in _T975 if k <= df)] if df < 1000 else 1.96


def paired_ci(diffs: list[float]) -> tuple[float | None, float | None, bool | None]:
    """IC 95% del promedio de diferencias pareadas (una por semilla) y si excluye el 0.

    La unidad de réplica es la semilla, no el viaje: los viajes de una misma corrida comparten el mismo
    "caos" y no son independientes, así que un IC sobre miles de viajes subestimaría la incertidumbre.
    """
    if len(diffs) < 2:
        return None, None, None
    m = mean(diffs)
    half = t975(len(diffs) - 1) * stdev(diffs) / sqrt(len(diffs))
    low, high = m - half, m + half
    return round(low, 1), round(high, 1), low > 0 or high < 0


def _seeds(run_replicates: dict | None) -> dict[str, dict[str, float]]:
    return (run_replicates or {}).get("seeds") or {}


def compare(session: Session, zones: ZoneRegistry, scenario_id: str) -> Comparison:
    scenario = get_row(session, scenario_id)
    zone = zones.get(scenario.zone_id)
    baseline_id = scenario.baseline_scenario_id or zone.baseline_scenario_id

    proposed_run = latest_run(session, scenario.id, [RunStatus.DONE])
    if proposed_run is None:
        raise ApiError(409, "RUN_NOT_DONE", f"Scenario {scenario.id} has no finished run")
    # El baseline debe venir de la misma red/demanda que el propuesto.
    baseline_run = latest_run(session, baseline_id, [RunStatus.DONE], fingerprint=proposed_run.fingerprint)
    if baseline_run is None:
        raise ApiError(
            409,
            "RUN_NOT_DONE",
            f"Baseline {baseline_id} has no finished run with the same zone data; run both scenarios again",
        )

    interventions = InterventionList.validate_python(scenario.interventions)
    b_seeds, p_seeds = _seeds(baseline_run.replicate_metrics), _seeds(proposed_run.replicate_metrics)
    metrics = _compare_metrics(baseline_run.metrics or [], proposed_run.metrics or [], b_seeds, p_seeds)
    edge_impacts = _compare_edges(
        zone,
        [EdgeMetrics.model_validate(e) for e in baseline_run.edge_metrics or []],
        [EdgeMetrics.model_validate(e) for e in proposed_run.edge_metrics or []],
        _intervened_edges(interventions),
    )

    trip_analysis = _trip_analysis(zone, baseline_run.trips, proposed_run.trips, metrics)
    common = sorted(set(b_seeds) & set(p_seeds))
    score = _impact_score(metrics, edge_impacts, interventions, len(common))
    if trip_analysis and trip_analysis.warnings:
        score.rationale.append(trip_analysis.warnings[0])
    window = (proposed_run.replicate_metrics or {}).get("window")
    method = ComparisonMethod(replications=len(common), confidence=CONFIDENCE, **window) if window and common else None

    return Comparison(
        scenario=ComparisonScenario(
            id=scenario.id, zone_id=scenario.zone_id, name=scenario.name, interventions=interventions
        ),
        baseline_run_id=baseline_run.id,
        proposed_run_id=proposed_run.id,
        metrics=metrics,
        impact_score=score,
        edge_impacts=edge_impacts,
        trip_analysis=trip_analysis,
        method=method,
    )


def _compare_metrics(
    baseline_raw: list[dict], proposed_raw: list[dict], b_seeds: dict | None = None, p_seeds: dict | None = None
) -> list[ComparisonMetric]:
    base = {m["key"]: Metric.model_validate(m) for m in baseline_raw}
    common = sorted(set(b_seeds or {}) & set(p_seeds or {}))
    out = []
    for raw in proposed_raw:
        prop = Metric.model_validate(raw)
        b = base.get(prop.key)
        if b is None:
            continue
        diffs = [p_seeds[s][prop.key] - b_seeds[s][prop.key] for s in common
                 if prop.key in p_seeds[s] and prop.key in b_seeds[s]]  # fmt: skip
        low, high, significant = paired_ci(diffs)
        delta = prop.value - b.value
        out.append(
            ComparisonMetric(
                key=prop.key,
                label=prop.label,
                unit=prop.unit,
                better=prop.better,
                baseline=b.value,
                proposed=prop.value,
                delta=round(delta, 1),
                delta_pct=round(delta / b.value * 100, 1) if b.value else None,
                improved=delta < 0 if prop.better == "lower" else delta > 0,
                ci95_low=low,
                ci95_high=high,
                significant=significant,
            )
        )
    return out


def _intervened_edges(interventions: list[Intervention]) -> set[str]:
    edges: set[str] = set()
    for iv in interventions:
        if isinstance(iv, SpeedLimitIntervention):
            edges |= set(iv.params.edge_ids)
        elif isinstance(iv, (LaneClosureIntervention, BusLaneIntervention)):
            edges.add(iv.params.edge_id)
    return edges


def _compare_edges(
    zone: Zone, baseline: list[EdgeMetrics], proposed: list[EdgeMetrics], intervened: set[str]
) -> list[EdgeImpact]:
    base = {e.edge_id: e for e in baseline}
    out = []
    for p in proposed:
        b = base.get(p.edge_id)
        if b is None or p.edge_id not in zone.edges:
            continue
        if max(b.vehicles, p.vehicles) < MIN_EDGE_VEHICLES:
            continue
        delta = round(p.congestion - b.congestion, 2)
        if abs(delta) < EDGE_THRESHOLD:
            continue
        out.append(
            EdgeImpact(
                edge_id=p.edge_id,
                name=zone.edges.get(p.edge_id, {}).get("name"),
                effect="worsened" if delta > 0 else "improved",
                baseline_congestion=b.congestion,
                proposed_congestion=p.congestion,
                delta_congestion=delta,
                baseline_speed_kmh=b.mean_speed_kmh,
                proposed_speed_kmh=p.mean_speed_kmh,
                delta_speed_kmh=round(p.mean_speed_kmh - b.mean_speed_kmh, 1),
                is_intervened=p.edge_id in intervened,
            )
        )
    out.sort(key=lambda e: -abs(e.delta_congestion))
    return out[:MAX_EDGE_IMPACTS]


def _impact_score(
    metrics: list[ComparisonMetric], edges: list[EdgeImpact], interventions: list[Intervention], replications: int = 0
) -> ImpactScore:
    by_key = {m.key: m for m in metrics}

    # Score: promedio ponderado de la mejora % de cada métrica, acotada a ±20%. 50 = neutro.
    # Un cambio que no se distingue del ruido (IC 95% incluye el 0) aporta 0: no se premia ni castiga azar.
    weighted = 0.0
    for key, w in IMPACT_WEIGHTS.items():
        m = by_key.get(key)
        if m is None or m.delta_pct is None or m.significant is False:
            continue
        improvement = -m.delta_pct if m.better == "lower" else m.delta_pct
        weighted += w * max(-METRIC_CLIP_PCT, min(METRIC_CLIP_PCT, improvement))
    score = round(50 + weighted * (50 / METRIC_CLIP_PCT))
    score = max(0, min(100, score))
    stars = 1 if score < 35 else 2 if score < 45 else 3 if score < 55 else 4 if score < 70 else 5

    # Complejidad: la mayor entre las intervenciones.
    complexity = max((COMPLEXITY_BY_TYPE[iv.type] for iv in interventions), key=LEVELS.index, default="low")

    # Riesgo: efectos secundarios = calles NO intervenidas que empeoran.
    secondary = [
        e for e in edges if e.effect == "worsened" and not e.is_intervened and e.delta_congestion >= SECONDARY_THRESHOLD
    ]
    risk = "low" if len(secondary) <= RISK_LOW_MAX else "medium" if len(secondary) <= RISK_MEDIUM_MAX else "high"
    pending = by_key.get("pending_trips")
    if pending and pending.delta_pct is not None and pending.delta_pct > 15 and pending.significant is not False:
        risk = "high"

    rationale = []
    weighted_metrics = [m for m in metrics if m.delta_pct is not None and m.key in IMPACT_WEIGHTS]
    noise = [m for m in weighted_metrics if m.significant is False]
    ranked = sorted((m for m in weighted_metrics if m.significant is not False), key=lambda m: -abs(m.delta_pct))
    if weighted_metrics and not ranked:
        rationale.append(
            f"Ningún indicador de la zona cambia más allá del ruido de la simulación (IC 95%, {replications} réplicas): "
            "en el total no hay un efecto distinguible (puede haberlo en calles o grupos de viajes)."
        )
    for m in ranked[:2]:
        verb = "mejora" if m.improved else "empeora"
        rationale.append(f"{m.label} {verb} {abs(m.delta_pct):g}% ({m.baseline:g} → {m.proposed:g} {m.unit})")
    if noise and ranked:
        names = ", ".join(m.label.lower() for m in noise[:3])
        rationale.append(f"Sin diferencia distinguible del ruido en: {names} (IC 95%, {replications} réplicas).")
    seen_names: set[str] = set()
    distinct = [e for e in secondary if (e.name or e.edge_id) not in seen_names and not seen_names.add(e.name or e.edge_id)]
    for e in distinct[:2]:
        pts = round(e.delta_congestion * 100)
        rationale.append(f"Efecto secundario: aumenta la congestión en {e.name or e.edge_id} (+{pts} pts)")
    improved_streets = [e for e in edges if e.effect == "improved"]
    if improved_streets:
        e = improved_streets[0]
        rationale.append(f"Mayor alivio en {e.name or e.edge_id} ({round(e.delta_congestion * 100)} pts de congestión)")

    return ImpactScore(
        score=score,
        stars=stars,
        complexity=complexity,
        risk=risk,
        worsened_edges=len(secondary),
        rationale=rationale,
    )


# ---------- Comparación pareada por viaje ----------


def _trip_analysis(
    zone: Zone, baseline: dict | None, proposed: dict | None, metrics: list[ComparisonMetric]
) -> TripAnalysis | None:
    """Empareja (semilla, vehículo) entre baseline y propuesto. None si algún run no guardó viajes.

    El promedio de la zona solo cuenta viajes terminados: si una medida deja vehículos atascados, esos
    viajes largos salen del promedio y este puede mejorar aunque la medida empeore las cosas.
    """
    if not baseline or not proposed:
        return None
    pairs = []  # (duración base, duración propuesta, clase, calle de origen, semilla)
    base_done = lost = new = 0
    for seed, b_trips in baseline.items():
        p_trips = proposed.get(str(seed), {})
        base_done += len(b_trips)
        for veh, (b_dur, cls, origin) in b_trips.items():
            p = p_trips.get(veh)
            if p is None:
                lost += 1
            else:
                pairs.append((b_dur, p[0], cls, origin, seed))
        new += sum(1 for veh in p_trips if veh not in b_trips)
    if not pairs:
        return None

    overall = _stats(pairs)
    groups = _trip_groups(zone, pairs)
    warnings = _trip_warnings(overall, groups, lost, new, base_done, {m.key: m for m in metrics})
    return TripAnalysis(
        paired_trips=len(pairs),
        lost_trips=lost,
        new_trips=new,
        median_delta_s=overall["median_delta_s"],
        mean_delta_s=overall["mean_delta_s"],
        median_delta_pct=overall["median_delta_pct"],
        share_worse=overall["share_worse"],
        share_better=overall["share_better"],
        mean_delta_ci95_low_s=overall["ci_low"],
        mean_delta_ci95_high_s=overall["ci_high"],
        mean_delta_significant=overall["significant"],
        groups=groups,
        warnings=warnings,
    )


def _stats(pairs: list[tuple]) -> dict:
    deltas = [p - b for b, p, *_ in pairs]
    n = len(pairs)
    worse = sum(1 for b, p, *_ in pairs if p - b > max(TRIP_MIN_DELTA_S, TRIP_MIN_DELTA_PCT * b))
    better = sum(1 for b, p, *_ in pairs if b - p > max(TRIP_MIN_DELTA_S, TRIP_MIN_DELTA_PCT * b))
    pcts = [(p - b) / b * 100 for b, p, *_ in pairs if b > 0]
    # IC sobre el cambio medio por semilla (la semilla es la réplica independiente, no el viaje).
    by_seed: dict[str, list[float]] = {}
    for t in pairs:
        if len(t) > 4:
            by_seed.setdefault(str(t[4]), []).append(t[1] - t[0])
    low, high, significant = paired_ci([mean(v) for v in by_seed.values()])
    return {
        "ci_low": low,
        "ci_high": high,
        "significant": significant,
        "median_delta_s": round(median(deltas), 1),
        "median_delta_pct": round(median(pcts), 1) if pcts else None,
        "mean_delta_s": round(mean(deltas), 1),
        "share_worse": round(worse / n, 3),
        "share_better": round(better / n, 3),
    }


def _trip_groups(zone: Zone, pairs: list[tuple]) -> list[TripGroup]:
    def group(key: str, label: str, items: list[tuple]) -> TripGroup:
        s = _stats(items)
        return TripGroup(
            key=key, label=label, paired_trips=len(items), median_delta_s=s["median_delta_s"],
            mean_delta_s=s["mean_delta_s"], median_delta_pct=s["median_delta_pct"],
            share_worse=s["share_worse"], share_better=s["share_better"],
            mean_delta_ci95_low_s=s["ci_low"], mean_delta_ci95_high_s=s["ci_high"],
            mean_delta_significant=s["significant"],
        )  # fmt: skip

    groups = []
    for key, label, code in (("car", "Autos", "c"), ("bus", "Buses", "b")):
        items = [t for t in pairs if t[2] == code]
        if len(items) >= (MIN_BUS_TRIPS if code == "b" else MIN_GROUP_TRIPS):
            groups.append(group(key, label, items))

    by_street: dict[str, list[tuple]] = {}
    for t in pairs:
        name = zone.edges.get(t[3], {}).get("name")
        if name:
            by_street.setdefault(name, []).append(t)
    streets = sorted((kv for kv in by_street.items() if len(kv[1]) >= MIN_GROUP_TRIPS), key=lambda kv: -len(kv[1]))
    groups += [group(f"street:{name}", f"Salen de {name}", items) for name, items in streets[:MAX_STREET_GROUPS]]
    return groups


def _trip_warnings(
    overall: dict, groups: list[TripGroup], lost: int, new: int, base_done: int, metrics: dict[str, ComparisonMetric]
) -> list[str]:
    warnings = []
    travel = metrics.get("avg_travel_time")
    balance = overall["share_worse"] - overall["share_better"]
    trips_worse = overall["mean_delta_s"] > 0 and overall["significant"] is not False
    if travel and travel.improved and (trips_worse or balance > SIMPSON_MARGIN):
        warnings.append(
            "El promedio de la zona mejora, pero los mismos viajes comparados uno a uno empeoran: "
            "el promedio esconde viajes que no terminaron."
        )
    # Neto: con la red saturada, ~4% de los viajes cambia de lado por puro caos aun sin efecto real
    # (medido con SUMO: semáforo casi neutro => 302 perdidos y 402 nuevos de ~8000).
    net_lost = lost - new
    if base_done and net_lost / base_done > LOST_TRIPS_WARN:
        warnings.append(f"{net_lost} viajes que terminaban en la situación actual ya no alcanzan a terminar.")
        # Las métricas totales (CO₂) bajan solo porque menos vehículos recorren la red: sesgo de composición.
        co2, done = metrics.get("co2_total"), metrics.get("throughput")
        if co2 and co2.improved and done and not done.improved and co2.delta_pct is not None:
            warnings.append(
                f"El CO₂ baja {abs(co2.delta_pct):g}%, pero porque {abs(round(done.delta))} vehículos menos "
                "completan su viaje, no porque la medida contamine menos."
            )
    for g in groups:
        g_balance = g.share_worse - g.share_better
        if g_balance >= GROUP_DIVERGENCE_SHARE and balance <= 0:
            warnings.append(
                f"{g.label}: {round(g.share_worse * 100)}% de los viajes empeora "
                f"(solo {round(g.share_better * 100)}% mejora), aunque en el total no empeora."
            )
        elif g_balance <= -GROUP_DIVERGENCE_SHARE and balance >= 0:
            warnings.append(
                f"{g.label}: {round(g.share_better * 100)}% de los viajes mejora "
                f"(solo {round(g.share_worse * 100)}% empeora), aunque en el total no mejora."
            )
    return warnings
