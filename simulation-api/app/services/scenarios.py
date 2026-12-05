from datetime import UTC, datetime

from sqlmodel import Session, col, select

from app.errors import not_found, validation_error
from app.models import BASELINE_ID, RunRow, ScenarioRow, new_id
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
from app.zone import Zone


def as_utc(dt: datetime | None) -> datetime | None:
    """SQLite pierde la zona horaria: la reponemos al leer."""
    if dt is None:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=UTC)


def ensure_baseline(session: Session) -> None:
    if session.get(ScenarioRow, BASELINE_ID) is None:
        session.add(
            ScenarioRow(
                id=BASELINE_ID,
                name="Situación actual",
                description="Escenario base sin intervenciones",
                is_baseline=True,
                interventions=[],
            )
        )
        session.commit()


def get_row(session: Session, scenario_id: str) -> ScenarioRow:
    row = session.get(ScenarioRow, scenario_id)
    if row is None:
        raise not_found("Scenario", scenario_id)
    return row


def latest_run(session: Session, scenario_id: str, statuses: list[RunStatus] | None = None) -> RunRow | None:
    query = select(RunRow).where(RunRow.scenario_id == scenario_id)
    if statuses:
        query = query.where(col(RunRow.status).in_([s.value for s in statuses]))
    return session.exec(query.order_by(col(RunRow.created_at).desc())).first()


def to_schema(session: Session, row: ScenarioRow) -> Scenario:
    run = latest_run(session, row.id)
    return Scenario(
        id=row.id,
        name=row.name,
        description=row.description,
        is_baseline=row.is_baseline,
        baseline_scenario_id=row.baseline_scenario_id,
        interventions=InterventionList.validate_python(row.interventions),
        latest_run=RunSummary(id=run.id, status=RunStatus(run.status)) if run else None,
        created_at=as_utc(row.created_at),
    )


def list_scenarios(session: Session) -> list[Scenario]:
    rows = session.exec(select(ScenarioRow).order_by(col(ScenarioRow.created_at))).all()
    return [to_schema(session, r) for r in rows]


def create_scenario(session: Session, zone: Zone, req: CreateScenarioRequest) -> Scenario:
    _validate_against_zone(req.interventions, zone)
    for iv in req.interventions:
        iv.summary = summarize(iv, zone)
    row = ScenarioRow(
        id=new_id("scn"),
        name=req.name,
        description=req.description,
        is_baseline=False,
        baseline_scenario_id=BASELINE_ID,
        interventions=[iv.model_dump(mode="json") for iv in req.interventions],
    )
    session.add(row)
    session.commit()
    session.refresh(row)
    return to_schema(session, row)


def summarize(iv: Intervention, zone: Zone) -> str:
    match iv:
        case SpeedLimitIntervention(params=p):
            names = sorted({zone.edge_label(e) for e in p.edge_ids})
            return f"Velocidad máxima {p.speed_kmh:g} km/h en {', '.join(names)}"
        case LaneClosureIntervention(params=p):
            return f"Cierre de pista {p.lane_index} en {zone.edge_label(p.edge_id)}"
        case BusLaneIntervention(params=p):
            return f"Pista exclusiva bus en {zone.edge_label(p.edge_id)} (pista {p.lane_index})"
        case TrafficLightTimingIntervention(params=p):
            changes = ", ".join(f"fase {ph.index}: {ph.duration_s:g}s" for ph in p.phase_durations)
            return f"Semáforo {zone.tls_label(p.tls_id)}: {changes}"
    return iv.type


def _validate_against_zone(interventions: list[Intervention], zone: Zone) -> None:
    details: list[dict[str, str]] = []

    def check_lane(i: int, edge_id: str, lane_index: int, need_bus: bool = False) -> None:
        base = f"interventions[{i}].params"
        edge = zone.edges.get(edge_id)
        if edge is None:
            details.append({"field": f"{base}.edge_id", "message": f"Edge {edge_id} does not exist"})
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
                            {"field": f"interventions[{i}].params.edge_ids[{j}]", "message": f"Edge {edge_id} does not exist"}
                        )
            case LaneClosureIntervention(params=p):
                check_lane(i, p.edge_id, p.lane_index)
            case BusLaneIntervention(params=p):
                check_lane(i, p.edge_id, p.lane_index, need_bus=True)
            case TrafficLightTimingIntervention(params=p):
                tls = zone.traffic_lights.get(p.tls_id)
                if tls is None:
                    details.append(
                        {"field": f"interventions[{i}].params.tls_id", "message": f"Traffic light {p.tls_id} does not exist"}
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
