"""Asistente: reenvía la pregunta al servicio de IA y, si no responde, arma una respuesta determinista.

La IA explica los números de la comparación, no inventa datos: por eso `assumptions` siempre
la pone el backend (lista canónica de la zona), digan lo que digan.
"""

import hashlib
import json
import logging
import re
import urllib.error
import urllib.request

from sqlmodel import Session, select

from app.config import Settings
from app.errors import ApiError, not_found
from app.models import AssistantAnswerRow, ScenarioRow, ZoneRow
from app.schemas import (
    AiAnswer,
    AssistantAnswer,
    AssistantQuestion,
    AssistantRecommendation,
    Comparison,
    RunStatus,
)
from app.services.comparison import compare
from app.services.scenarios import get_row, latest_run
from app.zone import Zone, ZoneRegistry

log = logging.getLogger(__name__)

MAX_AFFECTED_EDGES = 5


class AiDeclined(Exception):
    """La IA respondió, pero la pregunta no se puede llevar a una intervención del catálogo (HTTP 422)."""


def ask(session: Session, zones: ZoneRegistry, settings: Settings, req: AssistantQuestion) -> AssistantAnswer:
    zone = zones.get(req.zone_id)
    if req.selected_edge_id is not None and req.selected_edge_id not in zone.edges:
        raise not_found("Edge", req.selected_edge_id)
    if req.scenario_id is not None:
        scenario = get_row(session, req.scenario_id)
        if scenario.zone_id != zone.id:
            raise ApiError(422, "VALIDATION_ERROR", f"Scenario {scenario.id} does not belong to zone {zone.id}")

    key = _cache_key(session, req)
    if settings.ai_service_url:
        cached = session.get(AssistantAnswerRow, key)
        if cached is not None:
            return _finish(session, zones, AiAnswer.model_validate(cached.answer), "llm", True, zone)
        try:
            ai = AiAnswer.model_validate(
                call_ai_service(settings.ai_service_url, settings.ai_timeout_s, req.model_dump())
            )
            answer = _finish(session, zones, ai, "llm", False, zone)
            if _cacheable(session, zones, answer):
                session.add(AssistantAnswerRow(key=key, answer=ai.model_dump(mode="json")))
                session.commit()
            return answer
        except AiDeclined as exc:
            # No es una caída: la IA entendió y explica por qué no puede evaluarlo. No se cachea.
            session.rollback()
            answer = (
                f"{str(exc).rstrip('.')}. Puedo evaluar cierres de pista, pistas exclusivas bus y límites de "
                "velocidad; para cambiar un semáforo, elígelo en el mapa."
            )
            rec = _best_preset(session, zones, zone, exclude_id=None, current_score=None)
            return _finish(session, zones, AiAnswer(answer=answer, recommendation=rec), "llm", False, zone)
        except Exception as exc:  # timeout, red, 5xx, JSON o payload inválido: la demo no debe colgarse
            log.warning("Servicio de IA no disponible, uso fallback: %s", exc)
            session.rollback()
    return _finish(session, zones, fallback_answer(session, zones, zone, req), "fallback", False, zone)


def _cacheable(session: Session, zones: ZoneRegistry, answer: AssistantAnswer) -> bool:
    """Solo se cachea una respuesta definitiva. «Vuelve a preguntar» (zona en construcción, simulación o baseline
    sin terminar) no: la próxima vez la respuesta será otra."""
    if answer.zone_status == "BUILDING":
        return False
    if answer.scenario_id is None:
        return True
    try:
        compare(session, zones, answer.scenario_id)
    except ApiError:
        return False
    return True


def call_ai_service(base_url: str, timeout_s: float, payload: dict) -> dict:
    """POST {base_url}/ask. Función aparte para poder reemplazarla en los tests."""
    http_req = urllib.request.Request(
        f"{base_url.rstrip('/')}/ask",
        data=json.dumps(payload).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(http_req, timeout=timeout_s) as res:
            return json.loads(res.read())
    except urllib.error.HTTPError as exc:
        if exc.code == 422:  # formato de ai-service: {"error": "CODIGO", "message": "..."}
            try:
                message = json.loads(exc.read()).get("message")
            except (ValueError, AttributeError):
                message = None
            raise AiDeclined(message or "No pude traducir la pregunta a una intervención") from exc
        raise


def _finish(session: Session, zones: ZoneRegistry, ai: AiAnswer, source: str, cached: bool, zone: Zone) -> AssistantAnswer:
    """`assumptions`, `zone_id` y `zone_status` los fija el backend (la IA solo propone la zona)."""
    data = ai.model_dump()
    zone_id, status, answered = zone.id, "READY", zone
    if ai.zone_id and ai.zone_id != zone.id:  # la IA cambió de zona: se verifica contra la base
        row = session.get(ZoneRow, ai.zone_id)
        if row is not None and row.status == "BUILDING":
            zone_id, status, answered = row.id, "BUILDING", None
        elif row is not None and row.status == "READY":
            try:
                zone_id, answered = row.id, zones.get(row.id)
            except ApiError:
                pass
    data["assumptions"] = answered.assumptions if answered else []  # canónico, nunca el de la IA
    data["zone_id"], data["zone_status"] = zone_id, status
    return AssistantAnswer(**data, source=source, cached=cached)


def _cache_key(session: Session, req: AssistantQuestion) -> str:
    question = re.sub(r"\s+", " ", req.question.strip().lower())
    run_id = None
    if req.scenario_id:
        run = latest_run(session, req.scenario_id, [RunStatus.DONE])
        run_id = run.id if run else None  # un re-run cambia el id y invalida el caché
    raw = "|".join([question, req.zone_id, req.selected_edge_id or "", req.scenario_id or "", run_id or ""])
    return hashlib.sha1(raw.encode()).hexdigest()


# ---------- Fallback determinista ----------


def fallback_answer(session: Session, zones: ZoneRegistry, zone: Zone, req: AssistantQuestion) -> AiAnswer:
    if req.scenario_id is None:
        rec = _best_preset(session, zones, zone, exclude_id=None, current_score=None)
        return AiAnswer(
            answer=(
                "No obtuve respuesta del asistente de IA, pero puedo explicarte una medida simulada: "
                "selecciona una en el mapa o elige un escenario precargado y te resumo su impacto."
            ),
            recommendation=rec,
        )

    try:
        comp = compare(session, zones, req.scenario_id)
    except ApiError as exc:
        if exc.code != "RUN_NOT_DONE":
            raise
        return AiAnswer(
            answer="La simulación de este escenario aún no termina. Espera a que finalice para ver su impacto.",
            scenario_id=req.scenario_id,
        )
    return _answer_from_comparison(session, zones, zone, comp)


def _answer_from_comparison(session: Session, zones: ZoneRegistry, zone: Zone, comp: Comparison) -> AiAnswer:
    score = comp.impact_score
    parts = [f"«{comp.scenario.name}» obtiene un Impact Score de {score.score}/100."]
    parts += [r.rstrip(".") + "." for r in score.rationale[:2]]
    # Mismo criterio que el riesgo del Impact Score (worsened_edges), para no contradecir al resumen.
    if score.worsened_edges:
        parts.append(f"Efectos secundarios: empeora claramente la congestión en {score.worsened_edges} calle(s) no intervenidas.")
    else:
        parts.append("No se detectan efectos secundarios relevantes en otras calles.")

    ordered = sorted(comp.edge_impacts, key=lambda e: (e.effect != "worsened", -abs(e.delta_congestion)))
    return AiAnswer(
        answer=" ".join(parts),
        scenario_id=comp.scenario.id,
        recommendation=_best_preset(session, zones, zone, comp.scenario.id, score.score),
        affected_edges=[e.edge_id for e in ordered[:MAX_AFFECTED_EDGES]],
    )


def _best_preset(
    session: Session, zones: ZoneRegistry, zone: Zone, exclude_id: str | None, current_score: int | None
) -> AssistantRecommendation | None:
    """Preset de la zona con mayor score (con run DONE), que supere al actual (o a 50 = neutro).

    Empates (frecuentes: un cambio dentro del ruido da 50) se resuelven por menor riesgo de efectos secundarios."""
    presets = session.exec(
        select(ScenarioRow).where(ScenarioRow.zone_id == zone.id, ScenarioRow.is_preset == True)  # noqa: E712
    ).all()
    best: tuple[tuple[int, int], ScenarioRow] | None = None
    for row in presets:
        if row.id == exclude_id:
            continue
        try:
            sc = compare(session, zones, row.id).impact_score
        except ApiError:
            continue  # sin run terminado
        key = (sc.score, -["low", "medium", "high"].index(sc.risk))
        if best is None or key > best[0]:
            best = (key, row)
    threshold = current_score if current_score is not None else 50
    if best is None or best[0][0] <= threshold:
        return None
    (score, _), row = best
    neutral = " (neutro: no empeora la zona, pero tampoco la mejora de forma distinguible)" if score == 50 else ""
    if current_score is None:
        text = f"Prueba «{row.name}»: obtiene {score} puntos (50 es neutro)."
    else:
        text = f"Prueba «{row.name}»: obtiene {score} puntos{neutral} frente a {current_score}."
    return AssistantRecommendation(text=text, scenario_id=row.id)
