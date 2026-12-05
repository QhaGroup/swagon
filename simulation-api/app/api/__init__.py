from fastapi import APIRouter

from app.api import map, runs, scenarios

api_router = APIRouter(prefix="/api/v1")
api_router.include_router(map.router)
api_router.include_router(scenarios.router)
api_router.include_router(runs.router)
