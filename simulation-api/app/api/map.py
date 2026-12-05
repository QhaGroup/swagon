from typing import Any

from fastapi import APIRouter

from app.api.deps import ZoneDep
from app.errors import not_found
from app.schemas import InterventionType, TrafficLight

router = APIRouter()

CATALOG = [
    InterventionType(
        type="SPEED_LIMIT",
        label="Cambiar velocidad máxima",
        description="Modifica la velocidad máxima de una o más calles.",
        target_kind="edge",
    ),
    InterventionType(
        type="LANE_CLOSURE",
        label="Cerrar pista",
        description="Cierra una pista de una calle al tránsito.",
        target_kind="edge",
    ),
    InterventionType(
        type="BUS_LANE",
        label="Pista exclusiva bus",
        description="Convierte una pista en exclusiva para buses.",
        target_kind="edge",
    ),
    InterventionType(
        type="TRAFFIC_LIGHT_TIMING",
        label="Cambiar ciclo de semáforo",
        description="Modifica la duración de verde de las fases de un semáforo.",
        target_kind="traffic_light",
    ),
]


@router.get("/map", tags=["map"], operation_id="getMap")
def get_map(zone: ZoneDep) -> dict[str, Any]:
    return zone.map


@router.get("/interventions/catalog", tags=["interventions"], operation_id="getInterventionCatalog")
def get_catalog() -> list[InterventionType]:
    return CATALOG


@router.get("/traffic-lights/{tls_id}", tags=["interventions"], operation_id="getTrafficLight")
def get_traffic_light(tls_id: str, zone: ZoneDep) -> TrafficLight:
    tls = zone.traffic_lights.get(tls_id)
    if tls is None:
        raise not_found("Traffic light", tls_id)
    return tls
