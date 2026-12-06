"""Comparación baseline vs propuesto: métricas globales, impacto por calle e Impact Score.

Todo es determinista: la IA explica estos números, no los inventa.
"""

from sqlmodel import Session

from app.catalog import COMPLEXITY_BY_TYPE
from app.errors import ApiError
from app.metrics import IMPACT_WEIGHTS
from app.schemas import (
    BusLaneIntervention,
    Comparison,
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
)
from app.services.scenarios import get_row, latest_run
from app.zone import Zone, ZoneRegistry

EDGE_THRESHOLD = 0.05  # cambio mínimo de congestión (0-1) para considerarlo significativo
MAX_EDGE_IMPACTS = 20  # con SUMO real hay cientos de calles: solo las más afectadas
MIN_EDGE_VEHICLES = 30  # calles con menos tráfico que esto (en ambos escenarios) son ruido estadístico
# Para el riesgo solo cuentan empeoramientos claros. Medido con 3 réplicas: un cambio de +1 s en un
# semáforo (sin efecto real) "empeora" ≤2 calles en ≥15 pts; un cierre de pista malo, 17.
SECONDARY_THRESHOLD = 0.15
RISK_LOW_MAX, RISK_MEDIUM_MAX = 2, 5
METRIC_CLIP_PCT = 20.0  # un cambio de ±20% en una métrica ya es "máximo" para el score
LEVELS = ["low", "medium", "high"]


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
    metrics = _compare_metrics(baseline_run.metrics or [], proposed_run.metrics or [])
    edge_impacts = _compare_edges(
        zone,
        [EdgeMetrics.model_validate(e) for e in baseline_run.edge_metrics or []],
        [EdgeMetrics.model_validate(e) for e in proposed_run.edge_metrics or []],
        _intervened_edges(interventions),
    )

    return Comparison(
        scenario=ComparisonScenario(
            id=scenario.id, zone_id=scenario.zone_id, name=scenario.name, interventions=interventions
        ),
        baseline_run_id=baseline_run.id,
        proposed_run_id=proposed_run.id,
        metrics=metrics,
        impact_score=_impact_score(metrics, edge_impacts, interventions),
        edge_impacts=edge_impacts,
    )


def _compare_metrics(baseline_raw: list[dict], proposed_raw: list[dict]) -> list[ComparisonMetric]:
    base = {m["key"]: Metric.model_validate(m) for m in baseline_raw}
    out = []
    for raw in proposed_raw:
        prop = Metric.model_validate(raw)
        b = base.get(prop.key)
        if b is None:
            continue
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
    metrics: list[ComparisonMetric], edges: list[EdgeImpact], interventions: list[Intervention]
) -> ImpactScore:
    by_key = {m.key: m for m in metrics}

    # Score: promedio ponderado de la mejora % de cada métrica, acotada a ±20%. 50 = neutro.
    weighted = 0.0
    for key, w in IMPACT_WEIGHTS.items():
        m = by_key.get(key)
        if m is None or m.delta_pct is None:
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
    if pending and pending.delta_pct is not None and pending.delta_pct > 15:
        risk = "high"

    rationale = []
    ranked = sorted(
        (m for m in metrics if m.delta_pct is not None and m.key in IMPACT_WEIGHTS),
        key=lambda m: -abs(m.delta_pct),
    )
    for m in ranked[:2]:
        verb = "mejora" if m.improved else "empeora"
        rationale.append(f"{m.label} {verb} {abs(m.delta_pct):g}% ({m.baseline:g} → {m.proposed:g} {m.unit})")
    for e in secondary[:2]:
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
