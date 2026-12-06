from fastapi import APIRouter, status

from app.api.deps import SessionDep, ZonesDep
from app.schemas import Comparison, CreateScenarioRequest, Scenario
from app.services import comparison, scenarios

router = APIRouter(tags=["scenarios"])


@router.get("/scenarios", operation_id="listScenarios")
def list_scenarios(session: SessionDep, zone_id: str | None = None) -> list[Scenario]:
    return scenarios.list_scenarios(session, zone_id)


@router.post("/scenarios", status_code=status.HTTP_201_CREATED, operation_id="createScenario")
def create_scenario(req: CreateScenarioRequest, session: SessionDep, zones: ZonesDep) -> Scenario:
    return scenarios.create_scenario(session, zones, req)


@router.get("/scenarios/{scenario_id}", operation_id="getScenario")
def get_scenario(scenario_id: str, session: SessionDep) -> Scenario:
    return scenarios.to_schema(session, scenarios.get_row(session, scenario_id))


@router.get("/scenarios/{scenario_id}/comparison", operation_id="getComparison")
def get_comparison(scenario_id: str, session: SessionDep, zones: ZonesDep) -> Comparison:
    return comparison.compare(session, zones, scenario_id)
