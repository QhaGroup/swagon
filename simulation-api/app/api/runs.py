from fastapi import APIRouter, Body, status

from app.api.deps import RunServiceDep, SessionDep
from app.errors import ApiError
from app.schemas import EdgeMetrics, Run, StartRunRequest
from app.services import runs

router = APIRouter(tags=["runs"])


@router.post("/scenarios/{scenario_id}/runs", status_code=status.HTTP_202_ACCEPTED, operation_id="startRun")
def start_run(
    scenario_id: str,
    session: SessionDep,
    service: RunServiceDep,
    req: StartRunRequest | None = Body(default=None),
) -> Run:
    run = service.start_run(session, scenario_id, force=bool(req and req.force))
    return runs.to_schema(run)


@router.get("/runs/{run_id}", operation_id="getRun")
def get_run(run_id: str, session: SessionDep) -> Run:
    return runs.to_schema(runs.get_run_row(session, run_id))


@router.get("/runs/{run_id}/edges", operation_id="getRunEdgeMetrics")
def get_run_edges(run_id: str, session: SessionDep) -> list[EdgeMetrics]:
    return runs.edge_metrics(runs.get_run_row(session, run_id))


@router.get("/runs/{run_id}/trajectories", operation_id="getRunTrajectories")
def get_run_trajectories(run_id: str, session: SessionDep) -> None:
    runs.get_run_row(session, run_id)
    raise ApiError(501, "NOT_IMPLEMENTED", "Trajectories are not available yet")
