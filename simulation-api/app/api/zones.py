from typing import Any

from fastapi import APIRouter

from app.api.deps import ZonesDep
from app.catalog import CATALOG
from app.errors import not_found
from app.schemas import InterventionType, TrafficLight, ZoneInfo

router = APIRouter()


@router.get("/zones", tags=["zones"], operation_id="listZones")
def list_zones(zones: ZonesDep) -> list[ZoneInfo]:
    return [z.info() for z in zones.all()]


@router.get("/zones/{zone_id}/map", tags=["zones"], operation_id="getZoneMap")
def get_zone_map(zone_id: str, zones: ZonesDep) -> dict[str, Any]:
    return zones.get(zone_id).map_response()


@router.get("/zones/{zone_id}/traffic-lights/{tls_id}", tags=["zones"], operation_id="getTrafficLight")
def get_traffic_light(zone_id: str, tls_id: str, zones: ZonesDep) -> TrafficLight:
    tls = zones.get(zone_id).traffic_lights.get(tls_id)
    if tls is None:
        raise not_found("Traffic light", tls_id)
    return tls


@router.get("/interventions/catalog", tags=["interventions"], operation_id="getInterventionCatalog")
def get_catalog() -> list[InterventionType]:
    return CATALOG
