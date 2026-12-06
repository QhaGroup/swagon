import logging
from datetime import UTC, datetime

from sqlmodel import Session, col, select

from app.errors import ApiError, not_found, validation_error
from app.models import AssistantAnswerRow, JobRow, RunRow, ScenarioRow, new_id
from app.schemas import (
    BusLaneIntervention,
    CreateScenarioRequest,
    Intervention,
    InterventionList,
    LaneClosureIntervention,
    RunStatus,
    RunSummary,
    Scenario,
    SpeedLimitIntervention,
    TrafficLightTimingIntervention,
)
from app.zone import Zone, ZoneRegistry

log = logging.getLogger(__name__)


def as_utc(dt: datetime | None) -> datetime | None:
    """SQLite pierde la zona horaria: la reponemos al leer."""
    if dt is None:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=UTC)


def ensure_baselines(session: Session, zones: ZoneRegistry) -> None:
    for zone in zones.all():
        if session.get(ScenarioRow, zone.baseline_scenario_id) is None:
            session.add(
                ScenarioRow(
                    id=zone.baseline_scenario_id,
                    zone_id=zone.id,
                    name=f"Situación actual - {zone.meta['name']}",
                    description="Escenario base sin intervenciones",
                    is_baseline=True,
                    interventions=[],
                )
            )
    session.commit()


def preset_id(zone_id: str, slug: str) -> str:
    return f"preset-{zone_id}-{slug}"


def ensure_presets(session: Session, zones: ZoneRegistry) -> list[str]:
    """Crea/actualiza los escenarios de scenarios.json de cada zona. Devuelve sus ids.

    Si las intervenciones de un preset cambiaron, se borran sus runs (resultados viejos).
    Un preset inválido se ignora con un warning: no debe botar la API.
    """
    ids = []
    for zone in zones.all():
        for raw in zone.presets:
            sid = preset_id(zone.id, raw["slug"])
            try:
                req = CreateScenarioRequest(
                    zone_id=zone.id,
                    name=raw["name"],
                    description=raw.get("description"),
                    interventions=raw["interventions"],
                )
                _validate_against_zone(req.interventions, zone)
            except (ApiError, ValueError) as exc:
                log.warning("Preset %s inválido, se ignora: %s", sid, getattr(exc, "details", exc))
                continue
            for iv in req.interventions:
                iv.summary = summarize(iv, zone)
            data = [iv.model_dump(mode="json") for iv in req.interventions]
            row = session.get(ScenarioRow, sid)
            if row is None:
                row = ScenarioRow(
                    id=sid,
                    zone_id=zone.id,
                    name=req.name,
                    is_preset=True,
                    baseline_scenario_id=zone.baseline_scenario_id,
                    interventions=data,
                )
            elif _without_summary(row.interventions) != _without_summary(data):
                for run in session.exec(select(RunRow).where(RunRow.scenario_id == sid)).all():
                    session.delete(run)
                row.interventions = data
            row.name, row.description, row.is_preset = req.name, req.description, True
            session.add(row)
            ids.append(sid)
    _retire_stale_presets(session, set(ids), {z.id for z in zones.all()})
    session.commit()
    return ids


def _retire_stale_presets(session: Session, current: set[str], zone_ids: set[str]) -> None:
    """Borra los presets que ya no están en el scenarios.json de su zona (p. ej. tras regenerarlos).

    Se borran con sus runs y trabajos en cola. Si alguno de sus runs está corriendo, el preset se deja para el
    próximo arranque. Si se borra alguno se vacía el caché del asistente.
    """
    retired = False
    stale = session.exec(
        select(ScenarioRow).where(ScenarioRow.is_preset == True, col(ScenarioRow.zone_id).in_(zone_ids))  # noqa: E712
    ).all()
    for row in stale:
        if row.id in current:
            continue
        runs = session.exec(select(RunRow).where(RunRow.scenario_id == row.id)).all()
        if any(r.status == "RUNNING" for r in runs):
            continue
        for run in runs:
            for job in session.exec(select(JobRow).where(JobRow.kind == "run", JobRow.ref_id == run.id)).all():
                session.delete(job)
            session.delete(run)
        session.flush()
        session.delete(row)
        retired = True
        log.info("Preset %s ya no está en scenarios.json: se borra", row.id)
    if retired:  # las respuestas en caché pueden recomendar un preset borrado
        for answer in session.exec(select(AssistantAnswerRow)).all():
            session.delete(answer)


def _without_summary(interventions: list[dict]) -> list[dict]:
    return [{k: v for k, v in iv.items() if k != "summary"} for iv in interventions]


def get_row(session: Session, scenario_id: str) -> ScenarioRow:
    row = session.get(ScenarioRow, scenario_id)
    if row is None:
        raise not_found("Scenario", scenario_id)
    return row


def latest_run(
    session: Session,
    scenario_id: str,
    statuses: list[RunStatus] | None = None,
    fingerprint: str | None = None,
) -> RunRow | None:
    query = select(RunRow).where(RunRow.scenario_id == scenario_id)
    if fingerprint is not None:
        query = query.where(RunRow.fingerprint == fingerprint)
    if statuses:
        query = query.where(col(RunRow.status).in_([s.value for s in statuses]))
    return session.exec(query.order_by(col(RunRow.created_at).desc())).first()


def to_schema(session: Session, row: ScenarioRow) -> Scenario:
    run = latest_run(session, row.id)
    return Scenario(
        id=row.id,
        zone_id=row.zone_id,
        name=row.name,
        description=row.description,
        is_baseline=row.is_baseline,
        is_preset=row.is_preset,
        baseline_scenario_id=row.baseline_scenario_id,
        interventions=InterventionList.validate_python(row.interventions),
        latest_run=RunSummary(id=run.id, status=RunStatus(run.status)) if run else None,
        created_at=as_utc(row.created_at),
    )


def list_scenarios(session: Session, zone_id: str | None = None) -> list[Scenario]:
    query = select(ScenarioRow)
    if zone_id:
        query = query.where(ScenarioRow.zone_id == zone_id)
    rows = session.exec(query.order_by(col(ScenarioRow.created_at))).all()
    return [to_schema(session, r) for r in rows]


def create_scenario(session: Session, zones: ZoneRegistry, req: CreateScenarioRequest) -> Scenario:
    try:
        zone = zones.get(req.zone_id)
    except ApiError as exc:
        if exc.code != "NOT_FOUND":
            raise  # ZONE_NOT_READY (409)
        raise validation_error("Invalid zone", [{"field": "zone_id", "message": f"Zone {req.zone_id} does not exist"}]) from None
    _validate_against_zone(req.interventions, zone)
    for iv in req.interventions:
        iv.summary = summarize(iv, zone)
    row = ScenarioRow(
        id=new_id("scn"),
        zone_id=zone.id,
        name=req.name,
        description=req.description,
        is_baseline=False,
        baseline_scenario_id=zone.baseline_scenario_id,
        interventions=[iv.model_dump(mode="json") for iv in req.interventions],
    )
    session.add(row)
    session.commit()
    session.refresh(row)
    return to_schema(session, row)


def lane_label(lane_index: int) -> str:
    """En SUMO la pista 0 es la de más a la derecha."""
    return "la pista derecha" if lane_index == 0 else f"la pista {lane_index + 1} desde la derecha"


def summarize(iv: Intervention, zone: Zone) -> str:
    match iv:
        case SpeedLimitIntervention(params=p):
            names = sorted({zone.edge_label(e) for e in p.edge_ids})
            return f"Velocidad máxima {p.speed_kmh:g} km/h en {', '.join(names)}"
        case LaneClosureIntervention(params=p):
            return f"Cierre de {lane_label(p.lane_index)} en {zone.edge_label(p.edge_id)}"
        case BusLaneIntervention(params=p):
            return f"Pista exclusiva bus en {zone.edge_label(p.edge_id)} ({lane_label(p.lane_index)})"
        case TrafficLightTimingIntervention(params=p):
            tls = zone.traffic_lights.get(p.tls_id)
            changes = []
            for ph in p.phase_durations:
                desc = tls.phases[ph.index].description if tls and ph.index < len(tls.phases) else None
                old = tls.phases[ph.index].duration_s if tls and ph.index < len(tls.phases) else None
                label = desc or f"fase {ph.index}"
                changes.append(f"{label} {old:g}s → {ph.duration_s:g}s" if old is not None else f"{label}: {ph.duration_s:g}s")
            return f"Semáforo {zone.tls_label(p.tls_id)}: {', '.join(changes)}"
    return iv.type


def _validate_against_zone(interventions: list[Intervention], zone: Zone) -> None:
    details: list[dict[str, str]] = []

    def check_lane(i: int, edge_id: str, lane_index: int, need_bus: bool = False) -> None:
        base = f"interventions[{i}].params"
        edge = zone.edges.get(edge_id)
        if edge is None:
            details.append({"field": f"{base}.edge_id", "message": f"Edge {edge_id} does not exist in zone {zone.id}"})
            return
        if lane_index >= edge.get("lanes", 1):
            details.append(
                {"field": f"{base}.lane_index", "message": f"Edge {edge_id} has {edge.get('lanes', 1)} lanes"}
            )
        if need_bus and not edge.get("allows_bus_lane", True):
            details.append({"field": f"{base}.edge_id", "message": f"Edge {edge_id} does not allow a bus lane"})

    for i, iv in enumerate(interventions):
        match iv:
            case SpeedLimitIntervention(params=p):
                for j, edge_id in enumerate(p.edge_ids):
                    if edge_id not in zone.edges:
                        details.append(
                            {
                                "field": f"interventions[{i}].params.edge_ids[{j}]",
                                "message": f"Edge {edge_id} does not exist in zone {zone.id}",
                            }
                        )
            case LaneClosureIntervention(params=p):
                check_lane(i, p.edge_id, p.lane_index)
            case BusLaneIntervention(params=p):
                check_lane(i, p.edge_id, p.lane_index, need_bus=True)
            case TrafficLightTimingIntervention(params=p):
                tls = zone.traffic_lights.get(p.tls_id)
                if tls is None:
                    details.append(
                        {
                            "field": f"interventions[{i}].params.tls_id",
                            "message": f"Traffic light {p.tls_id} does not exist in zone {zone.id}",
                        }
                    )
                    continue
                for j, ph in enumerate(p.phase_durations):
                    if ph.index >= len(tls.phases):
                        details.append(
                            {
                                "field": f"interventions[{i}].params.phase_durations[{j}].index",
                                "message": f"Traffic light {p.tls_id} has {len(tls.phases)} phases",
                            }
                        )

    if details:
        raise validation_error("Invalid intervention", details)
