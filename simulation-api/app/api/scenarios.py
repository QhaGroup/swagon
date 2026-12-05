from fastapi import APIRouter, status

from app.api.deps import SessionDep, ZoneDep
from app.schemas import Comparison, CreateScenarioRequest, Scenario
from app.services import comparison, scenarios

router = APIRouter(tags=["scenarios"])


@router.get("/scenarios", operation_id="listScenarios")
def list_scenarios(session: SessionDep) -> list[Scenario]:
    return scenarios.list_scenarios(session)


@router.post("/scenarios", status_code=status.HTTP_201_CREATED, operation_id="createScenario")
def create_scenario(req: CreateScenarioRequest, session: SessionDep, zone: ZoneDep) -> Scenario:
    return scenarios.create_scenario(session, zone, req)


@router.get("/scenarios/{scenario_id}", operation_id="getScenario")
def get_scenario(scenario_id: str, session: SessionDep) -> Scenario:
    return scenarios.to_schema(session, scenarios.get_row(session, scenario_id))


@router.get("/scenarios/{scenario_id}/comparison", operation_id="getComparison")
def get_comparison(scenario_id: str, session: SessionDep) -> Comparison:
    return comparison.compare(session, scenario_id)
