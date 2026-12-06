"""Datos del informe: todo determinista (la IA externa no se llama desde acá)."""

from datetime import datetime, timezone
from zoneinfo import ZoneInfo

from pydantic import BaseModel
from sqlmodel import Session

from app.catalog import CATALOG
from app.errors import validation_error
from app.reports.map_svg import render_map_svg
from app.schemas import AssistantQuestion, Comparison, Intervention
from app.services.assistant import fallback_answer
from app.services.comparison import compare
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


class ReportData(BaseModel):
    scenario_name: str
    scenario_description: str | None
    zone_name: str
    demand_profile: str
    interventions: list[ReportIntervention]
    generated_at: str  # "6 de diciembre de 2026, 14:05 (hora de Santiago)"
    comparison: Comparison
    assumptions: list[str]
    explanation: str
    explanation_source: str
    recommendation: str
    map_svg: str


def format_date_es(dt: datetime) -> str:
    return f"{dt.day} de {MESES[dt.month - 1]} de {dt.year}, {dt:%H:%M}"


def _now_santiago() -> str:
    try:
        return format_date_es(datetime.now(ZoneInfo("America/Santiago"))) + " (hora de Santiago)"
    except Exception:  # sin base de zonas horarias en el sistema
        return format_date_es(datetime.now(timezone.utc)) + " (UTC)"


def _intervened_edges(interventions: list[Intervention]) -> set[str]:
    out: set[str] = set()
    for iv in interventions:
        p = iv.params
        out.update(getattr(p, "edge_ids", None) or ([p.edge_id] if hasattr(p, "edge_id") else []))
    return out


def _verdict(score: int) -> str:
    if score >= 65:
        return "Se recomienda avanzar con esta medida: mejora de forma clara la movilidad simulada."
    if score >= 55:
        return "La medida mejora levemente la movilidad simulada; conviene evaluarla frente a alternativas."
    if score > 45:
        return "El efecto simulado es casi neutro: no justifica por sí solo la inversión."
    return "No se recomienda implementar esta medida tal como está: empeora la movilidad simulada."


def build_report_data(session: Session, zones: ZoneRegistry, scenario_id: str) -> ReportData:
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
    recommendation = _verdict(comp.impact_score.score)
    if ai.recommendation:
        recommendation += " " + ai.recommendation.text

    effects = {e.edge_id: e.effect for e in comp.edge_impacts}
    return ReportData(
        scenario_name=comp.scenario.name,
        scenario_description=row.description,
        zone_name=zone.meta["name"],
        demand_profile=zone.meta["demand_profile"],
        interventions=[
            ReportIntervention(type_label=TYPE_LABELS.get(iv.type, iv.type), summary=summarize(iv, zone))
            for iv in comp.scenario.interventions
        ],
        generated_at=_now_santiago(),
        comparison=comp,
        assumptions=zone.assumptions,
        explanation=ai.answer,
        explanation_source="Resumen automático",
        recommendation=recommendation,
        map_svg=render_map_svg(zone.geojson, effects, _intervened_edges(comp.scenario.interventions)),
    )
