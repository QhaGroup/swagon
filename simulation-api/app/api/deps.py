from typing import Annotated

from fastapi import Depends, Request
from sqlmodel import Session

from app.config import Settings
from app.db import get_session
from app.services.runs import RunService
from app.services.zones import ZoneService
from app.zone import ZoneRegistry


def get_zones(request: Request) -> ZoneRegistry:
    return request.app.state.zones


def get_run_service(request: Request) -> RunService:
    return request.app.state.run_service


def get_zone_service(request: Request) -> ZoneService:
    return request.app.state.zone_service


def get_app_settings(request: Request) -> Settings:
    return request.app.state.settings


SettingsDep = Annotated[Settings, Depends(get_app_settings)]
SessionDep = Annotated[Session, Depends(get_session)]
ZonesDep = Annotated[ZoneRegistry, Depends(get_zones)]
RunServiceDep = Annotated[RunService, Depends(get_run_service)]
ZoneServiceDep = Annotated[ZoneService, Depends(get_zone_service)]
