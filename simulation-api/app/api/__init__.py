from fastapi import APIRouter

from app.api import assistant, reports, runs, scenarios, zones

api_router = APIRouter(prefix="/api/v1")
api_router.include_router(zones.router)
api_router.include_router(scenarios.router)
api_router.include_router(runs.router)
api_router.include_router(assistant.router)
api_router.include_router(reports.router)
