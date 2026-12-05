from typing import Annotated

from fastapi import Depends, Request
from sqlmodel import Session

from app.db import get_session
from app.services.runs import RunService
from app.zone import Zone


def get_zone(request: Request) -> Zone:
    return request.app.state.zone


def get_run_service(request: Request) -> RunService:
    return request.app.state.run_service


SessionDep = Annotated[Session, Depends(get_session)]
ZoneDep = Annotated[Zone, Depends(get_zone)]
RunServiceDep = Annotated[RunService, Depends(get_run_service)]
