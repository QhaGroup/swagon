from typing import Annotated, Any

from fastapi import APIRouter, Query, Response

from app import zonebuild
from app.api.deps import SessionDep, SettingsDep, ZoneServiceDep, ZonesDep
from app.catalog import CATALOG
from app.errors import ApiError, not_found
from app.schemas import CityInfo, ExploreRequest, InterventionType, StreetMatch, TrafficLight, ZoneInfo
from app.services import streets
from app.services.zones import city_not_available

router = APIRouter()


@router.get("/zones", tags=["zones"], operation_id="listZones")
def list_zones(
    session: SessionDep, svc: ZoneServiceDep,
    status: Annotated[str | None, Query(description="`all` incluye las zonas en construcción o fallidas")] = None,
) -> list[ZoneInfo]:  # fmt: skip
    return svc.list_zones(session, include_all=status == "all")


@router.post(
    "/zones/explore", tags=["zones"], operation_id="exploreZone", status_code=202,
    responses={200: {"model": ZoneInfo, "description": "Ya existe una zona que contiene el punto"}},
)  # fmt: skip
def explore_zone(body: ExploreRequest, response: Response, session: SessionDep, svc: ZoneServiceDep) -> ZoneInfo:
    zone, created = svc.explore(session, body.center, body.side_m, body.name)
    response.status_code = 202 if created else 200
    return zone


@router.get("/zones/{zone_id}", tags=["zones"], operation_id="getZone")
def get_zone(zone_id: str, session: SessionDep, svc: ZoneServiceDep) -> ZoneInfo:
    return svc.info(session, zone_id)


@router.get("/zones/{zone_id}/map", tags=["zones"], operation_id="getZoneMap")
def get_zone_map(zone_id: str, zones: ZonesDep) -> dict[str, Any]:
    return zones.get(zone_id).map_response()


@router.get("/zones/{zone_id}/traffic-lights/{tls_id}", tags=["zones"], operation_id="getTrafficLight")
def get_traffic_light(zone_id: str, tls_id: str, zones: ZonesDep) -> TrafficLight:
    tls = zones.get(zone_id).traffic_lights.get(tls_id)
    if tls is None:
        raise not_found("Traffic light", tls_id)
    return tls


@router.get("/streets/search", tags=["city"], operation_id="searchStreets")
def search_streets(
    session: SessionDep, svc: ZoneServiceDep,
    q: Annotated[str, Query(min_length=2, max_length=100, description="Parte del nombre de la calle")],
    comuna: str | None = None,
    near: Annotated[str | None, Query(description="`lon,lat`: ordena por cercanía")] = None,
    limit: Annotated[int, Query(ge=1, le=50)] = 10,
) -> list[StreetMatch]:  # fmt: skip
    point = None
    if near is not None:
        try:
            lon, lat = (float(x) for x in near.split(","))
            point = [lon, lat]
        except ValueError:
            raise ApiError(422, "VALIDATION_ERROR", "Invalid request", [{"field": "near", "message": "Formato `lon,lat`"}]) from None
    if not streets.has_streets(session):
        raise city_not_available()
    return streets.search(session, q, comuna, point, limit, svc.ready_bboxes(session))


@router.get("/city", tags=["city"], operation_id="getCity")
def get_city(session: SessionDep, svc: ZoneServiceDep, settings: SettingsDep) -> CityInfo:
    available = zonebuild.city_available(settings.city_dir)
    return CityInfo(
        available=available,
        bbox=svc.city_bbox() if available else None,
        comunas=streets.comunas(session),
        zones=svc.ready_count(session),
    )


@router.get("/interventions/catalog", tags=["interventions"], operation_id="getInterventionCatalog")
def get_catalog() -> list[InterventionType]:
    return CATALOG
