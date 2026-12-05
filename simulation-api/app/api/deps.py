from typing import Annotated

from fastapi import Depends, Request
from sqlmodel import Session

from app.db import get_session
from app.services.runs import RunService
from app.zone import ZoneRegistry


def get_zones(request: Request) -> ZoneRegistry:
    return request.app.state.zones


def get_run_service(request: Request) -> RunService:
    return request.app.state.run_service


SessionDep = Annotated[Session, Depends(get_session)]
ZonesDep = Annotated[ZoneRegistry, Depends(get_zones)]
RunServiceDep = Annotated[RunService, Depends(get_run_service)]
