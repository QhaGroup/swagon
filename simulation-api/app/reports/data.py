"""Datos del informe: todo determinista (la IA externa no se llama desde acá)."""

import re
from datetime import datetime, timezone
from typing import Literal
from zoneinfo import ZoneInfo

from pydantic import BaseModel
from sqlmodel import Session

from app.catalog import CATALOG
from app.config import API_VERSION, Settings, get_settings
from app.errors import validation_error
from app.metrics import IMPACT_WEIGHTS, METRIC_DEFS
from app.models import RunRow
from app.reports.map_svg import render_map_svg
from app.schemas import AssistantQuestion, Comparison, ComparisonMethod, EdgeImpact, Intervention
from app.services.assistant import fallback_answer
from app.services.comparison import (
    RISK_LOW_MAX,
    RISK_MEDIUM_MAX,
    SECONDARY_THRESHOLD,
    TRIP_MIN_DELTA_PCT,
    TRIP_MIN_DELTA_S,
    compare,
)
from app.services.scenarios import get_row, summarize
from app.zone import ZoneRegistry

MESES = [
    "enero", "febrero", "marzo", "abril", "mayo", "junio",
    "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre",
]
TYPE_LABELS = {t.type.value: t.label for t in CATALOG}


class ReportIntervention(BaseModel):
    type_label: str  # "Cerrar pista"
    summary: str  # "Cierre de la pista derecha en Av. Providencia"


class StreetRow(BaseModel):
    """Una calle del informe: agrega los tramos (edges) que comparten nombre."""

    name: str
    n_edges: int
    effect: Literal["improved", "worsened"]
    is_intervened: bool
    baseline_congestion: float  # 0-1, del tramo con mayor |delta|
    proposed_congestion: float
    delta_congestion: float
    baseline_speed_kmh: float
    proposed_speed_kmh: float


class Assumption(BaseModel):
    text: str
    limit: str | None = None


class ReportData(BaseModel):
    scenario_name: str
    scenario_description: str | None
    zone_name: str
    demand_profile: str
    period: str  # "Punta mañana · 15 min"
    replicas: str  # "3 × SUMO" | "Motor de prueba"
    replica_count: int | None  # None con el motor de prueba
    organization: str  # nombre configurado o "Documento de trabajo · no oficial"
    report_number: str  # SWG-2026-1A2B3C4D
    model_version: str  # "Swagon 0.1.0 · SUMO"
    interventions: list[ReportIntervention]
    generated_at: str  # "6 de diciembre de 2026, 14:05"
    generated_date: str  # "6 de diciembre de 2026"
    comparison: Comparison
    verdict_label: str  # "Empeora la situación actual"
    verdict_tone: Literal["good", "bad", "neutral"]
    rationale: list[str]  # sin las advertencias (se muestran en su propio recuadro)
    warnings: list[str]
    streets: list[StreetRow]
    net_lost_trips: int = 0
    share_same: float = 0.0
    trip_threshold_s: float = TRIP_MIN_DELTA_S
    trip_threshold_pct: float = TRIP_MIN_DELTA_PCT
    weights: list[tuple[str, int]]  # (etiqueta, % del Impact Score)
    secondary_threshold_pts: int
    risk_low_max: int
    risk_medium_max: int
    assumptions: list[Assumption]
    explanation: str
    explanation_source: Literal["llm", "fallback"]
    verdict_text: str
    alternative: str | None
    map_svg: str


def format_date_es(dt: datetime) -> str:
    return f"{dt.day} de {MESES[dt.month - 1]} de {dt.year}, {dt:%H:%M}"


def _now() -> datetime:
    try:
        return datetime.now(ZoneInfo("America/Santiago"))
    except Exception:  # sin base de zonas horarias en el sistema
        return datetime.now(timezone.utc)


def _intervened_edges(interventions: list[Intervention]) -> set[str]:
    out: set[str] = set()
    for iv in interventions:
        p = iv.params
        out.update(getattr(p, "edge_ids", None) or ([p.edge_id] if hasattr(p, "edge_id") else []))
    return out


def _intervened_lights(interventions: list[Intervention]) -> set[str]:
    return {iv.params.tls_id for iv in interventions if hasattr(iv.params, "tls_id")}


def _verdict(score: int) -> str:
    if score >= 65:
        return "Se recomienda avanzar con esta medida: mejora de forma clara la movilidad simulada."
    if score >= 55:
        return "La medida mejora levemente la movilidad simulada; conviene evaluarla frente a alternativas."
    if score > 45:
        return "El efecto simulado es casi neutro: no justifica por sí solo la inversión."
    return "No se recomienda implementar esta medida tal como está: empeora la movilidad simulada."


def aggregate_streets(edges: list[EdgeImpact], intervened_streets: set[str] | None = None) -> list[StreetRow]:
    """Una fila por nombre de calle: los números son del tramo con mayor |delta de congestión|.

    Solo informe: la API de comparación sigue entregando un registro por tramo. Una calle es intervenida si
    alguno de sus tramos lo es o si es la calle de una intervención (el tramo cerrado puede no aparecer en
    los efectos, pero sus tramos vecinos sí)."""
    intervened_streets = intervened_streets or set()
    groups: dict[str, list[EdgeImpact]] = {}
    for e in edges:
        groups.setdefault(e.name or e.edge_id, []).append(e)
    rows = []
    for name, items in groups.items():
        top = max(items, key=lambda e: abs(e.delta_congestion))
        rows.append(
            StreetRow(
                name=name,
                n_edges=len(items),
                effect=top.effect,
                is_intervened=any(e.is_intervened for e in items) or name in intervened_streets,
                baseline_congestion=top.baseline_congestion,
                proposed_congestion=top.proposed_congestion,
                delta_congestion=top.delta_congestion,
                baseline_speed_kmh=top.baseline_speed_kmh,
                proposed_speed_kmh=top.proposed_speed_kmh,
            )
        )
    rows.sort(key=lambda r: -abs(r.delta_congestion))
    return rows


def _engine_labels(fingerprint: str | None, replications: int) -> tuple[str, str]:
    """(réplicas, versión del modelo). Nunca dice SUMO si el run lo produjo el motor de prueba."""
    if fingerprint and fingerprint.startswith("sumo"):
        return f"{replications} × SUMO", f"Swagon {API_VERSION} · SUMO"
    return "Motor de prueba", f"Swagon {API_VERSION} · motor de prueba"


def _period(demand_profile: str, method: ComparisonMethod | None) -> str:
    base = re.sub(r"\s*\(.*?\)", "", demand_profile).strip() or demand_profile
    if method is None:
        return base
    warm = f" tras {round(method.warmup_s / 60)} min de calentamiento" if method.warmup_s else ""
    return f"{base} · {round(method.measure_s / 60)} min medidos{warm}"


def _verdict_tone(score: int) -> tuple[str, Literal["good", "bad", "neutral"]]:
    if score >= 55:
        return "Mejora la situación actual", "good"
    if score > 45:
        return "Efecto casi neutro", "neutral"
    return "Empeora la situación actual", "bad"


def build_report_data(
    session: Session, zones: ZoneRegistry, scenario_id: str, settings: Settings | None = None
) -> ReportData:
    settings = settings or get_settings()
    row = get_row(session, scenario_id)  # 404 si no existe
    if row.is_baseline:
        raise validation_error(
            "El escenario base no tiene informe: no hay nada contra qué compararlo",
            [{"field": "scenario_id", "message": "Baseline scenario has nothing to compare"}],
        )
    zone = zones.get(row.zone_id)
    comp = compare(session, zones, scenario_id)  # 409 RUN_NOT_DONE

    ai = fallback_answer(
        session,
        zones,
        zone,
        AssistantQuestion(question="Resumen del escenario", zone_id=zone.id, scenario_id=scenario_id),
    )
    score = comp.impact_score
    ta = comp.trip_analysis
    warnings = list(ta.warnings) if ta else []
    rationale = [r for r in score.rationale if r not in warnings]

    run = session.get(RunRow, comp.proposed_run_id)
    n_reps = comp.method.replications if comp.method else settings.sim_replications
    replicas, model_version = _engine_labels(run.fingerprint if run else None, n_reps)
    now = _now()
    suffix = re.sub(r"[^A-Za-z0-9]", "", comp.proposed_run_id.split("_")[-1]).upper()[-8:]

    effects = {e.edge_id: e.effect for e in comp.edge_impacts}
    intervened = _intervened_edges(comp.scenario.interventions)
    streets = aggregate_streets(
        comp.edge_impacts, {n for n in (zone.edges.get(e, {}).get("name") for e in intervened) if n}
    )
    # Rótulos del mapa: calles intervenidas + las más afectadas (un tramo por calle, el de mayor efecto).
    labels: dict[str, str] = {}
    top_edge: dict[str, EdgeImpact] = {}
    for e in comp.edge_impacts:
        n = e.name or e.edge_id
        if n not in top_edge or abs(e.delta_congestion) > abs(top_edge[n].delta_congestion):
            top_edge[n] = e
    for eid in sorted(intervened):  # primero la intervenida: tiene prioridad en el mapa
        name = zone.edges.get(eid, {}).get("name")
        if name:
            labels[eid] = f"{name} (intervenida)"
    labelled = {n.removesuffix(" (intervenida)") for n in labels.values()}
    for r in streets[:5]:
        top = top_edge.get(r.name)
        if top and top.name and r.name not in labelled:
            labels[top.edge_id] = r.name
            labelled.add(r.name)

    verdict_label, tone = _verdict_tone(score.score)
    limits = zone.assumption_limits
    assumptions = [
        Assumption(text=a, limit=limits[i] if i < len(limits) else None) for i, a in enumerate(zone.assumptions)
    ]
    share_same = max(0.0, 1 - (ta.share_worse + ta.share_better)) if ta else 0.0
    return ReportData(
        scenario_name=comp.scenario.name,
        scenario_description=row.description,
        zone_name=zone.meta["name"],
        demand_profile=zone.meta["demand_profile"],
        period=_period(zone.meta["demand_profile"], comp.method),
        replicas=replicas,
        replica_count=n_reps if replicas.endswith("SUMO") else None,
        organization=settings.report_organization or "Documento de trabajo · no oficial",
        report_number=f"SWG-{now.year}-{suffix}",
        model_version=model_version,
        interventions=[
            ReportIntervention(type_label=TYPE_LABELS.get(iv.type, iv.type), summary=summarize(iv, zone))
            for iv in comp.scenario.interventions
        ],
        generated_at=format_date_es(now),
        generated_date=f"{now.day} de {MESES[now.month - 1]} de {now.year}",
        comparison=comp,
        verdict_label=verdict_label,
        verdict_tone=tone,
        rationale=rationale,
        warnings=warnings,
        streets=streets,
        net_lost_trips=(ta.lost_trips - ta.new_trips) if ta else 0,
        share_same=share_same,
        weights=[(METRIC_DEFS[k][0][0].lower() + METRIC_DEFS[k][0][1:], round(w * 100)) for k, w in IMPACT_WEIGHTS.items()],
        secondary_threshold_pts=round(SECONDARY_THRESHOLD * 100),
        risk_low_max=RISK_LOW_MAX,
        risk_medium_max=RISK_MEDIUM_MAX,
        assumptions=assumptions,
        explanation=ai.answer,
        explanation_source="fallback",
        verdict_text=_verdict(score.score),
        alternative=ai.recommendation.text if ai.recommendation else None,
        map_svg=render_map_svg(
            zone.geojson, effects, intervened, labels=labels, intervened_lights=_intervened_lights(comp.scenario.interventions)
        ),
    )
