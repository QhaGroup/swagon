"""Zonas de la demo (3-5): geometría + elementos intervenibles, desde archivos precalculados.

Cada zona es una carpeta en `zones_dir/<zone_id>/` con:
- zone.json            metadatos (id, name, description, demand_profile, bbox, center, polygon opcional:
                       si falta se deriva del bbox)
- map.json             GeoJSON FeatureCollection con edges y traffic_lights
- traffic_lights.json  programa de cada semáforo + edges que controla
- scenarios.json       (opcional) escenarios precargados del guion de demo

Hoy son datos de ejemplo. scripts/build_zone.py los generará desde la red SUMO real.
"""

import json
import logging
import threading
from pathlib import Path
from typing import Any

from sqlalchemy import Engine
from sqlmodel import Session, select

from app.errors import ApiError, not_found
from app.geo import bbox_area_km2
from app.models import ZoneRow
from app.schemas import TrafficLight, ZoneInfo

log = logging.getLogger(__name__)


def baseline_id(zone_id: str) -> str:
    return f"baseline-{zone_id}"


def bbox_polygon(bbox: list[float]) -> dict[str, Any]:
    """Rectángulo del bbox como GeoJSON Polygon (antihorario, cerrado). Es el borde real de la red SUMO,
    que build_zone.py recorta por bbox."""
    w, s, e, n = bbox
    return {"type": "Polygon", "coordinates": [[[w, s], [e, s], [e, n], [w, n], [w, s]]]}


class Zone:
    def __init__(self, zone_dir: Path):
        meta = json.loads((zone_dir / "zone.json").read_text())
        self.id: str = meta["id"]
        self.meta = meta
        self.geojson: dict[str, Any] = json.loads((zone_dir / "map.json").read_text())
        tls_raw = json.loads((zone_dir / "traffic_lights.json").read_text())
        self.traffic_lights: dict[str, TrafficLight] = {
            t["id"]: TrafficLight.model_validate(t) for t in tls_raw
        }
        presets_file = zone_dir / "scenarios.json"
        self.presets: list[dict[str, Any]] = json.loads(presets_file.read_text()) if presets_file.exists() else []
        self.edges: dict[str, dict[str, Any]] = {
            f["properties"]["id"]: f["properties"]
            for f in self.geojson["features"]
            if f["properties"]["kind"] == "edge"
        }

    @property
    def baseline_scenario_id(self) -> str:
        return baseline_id(self.id)

    @property
    def assumptions(self) -> list[str]:
        return list(self.meta.get("assumptions", []))

    @property
    def assumption_limits(self) -> list[str]:
        """Límite de cada supuesto (mismo orden que `assumptions`). Solo para el informe; opcional."""
        return list(self.meta.get("assumption_limits", []))

    def info(self) -> ZoneInfo:
        meta = {k: v for k, v in self.meta.items() if k not in ("assumption_limits", "kind", "status", "build")}
        meta.setdefault("area_km2", bbox_area_km2(meta["bbox"]))
        meta["polygon"] = meta.get("polygon") or bbox_polygon(meta["bbox"])
        return ZoneInfo(**meta, baseline_scenario_id=self.baseline_scenario_id)

    def map_response(self) -> dict[str, Any]:
        z = self.info()
        return {
            "zone": {"id": z.id, "name": z.name, "bbox": z.bbox, "center": z.center, "polygon": z.polygon.model_dump()},
            **self.geojson,
        }

    def edge_label(self, edge_id: str) -> str:
        return self.edges.get(edge_id, {}).get("name") or edge_id

    def tls_label(self, tls_id: str) -> str:
        tls = self.traffic_lights.get(tls_id)
        return (tls.name if tls else None) or tls_id


class ZoneRegistry:
    """Zonas cargadas en memoria (solo READY).

    Las prioritarias vienen de `zones_dir` y se cargan al crear el registro. Las exploradas viven en
    `<data_dir>/zones/<id>/` y se cargan en caliente: `register` cuando este proceso termina de construirlas, o
    `refresh`/`get` cuando las construyó otro proceso (worker externo) y la base ya las marca READY.
    """

    def __init__(self, zones_dir: Path, data_dir: Path | None = None, db_engine: Engine | None = None):
        self.zones: dict[str, Zone] = {}
        self.data_dir = Path(data_dir) if data_dir else None
        self.db_engine = db_engine
        self._lock = threading.Lock()
        for d in sorted(p for p in Path(zones_dir).iterdir() if (p / "zone.json").exists()):
            zone = Zone(d)
            self.zones[zone.id] = zone

    def explored_dir(self, zone_id: str) -> Path:
        if self.data_dir is None:
            raise RuntimeError("ZoneRegistry sin data_dir")
        return self.data_dir / "zones" / zone_id

    def register(self, zone: Zone) -> None:
        with self._lock:
            self.zones[zone.id] = zone

    def unregister(self, zone_id: str) -> None:
        with self._lock:
            self.zones.pop(zone_id, None)

    def refresh(self) -> None:
        """Carga las zonas exploradas que la base marca READY y este proceso aún no tiene."""
        if self.db_engine is None or self.data_dir is None:
            return
        with Session(self.db_engine) as session:
            ready = session.exec(select(ZoneRow.id).where(ZoneRow.status == "READY", ZoneRow.kind == "explored")).all()
        for zone_id in ready:
            if zone_id in self.zones:
                continue
            try:
                self.register(Zone(self.explored_dir(zone_id)))
            except Exception:
                log.exception("No se pudo cargar la zona explorada %s", zone_id)

    def get(self, zone_id: str) -> Zone:
        zone = self.zones.get(zone_id)
        if zone is None:
            self.refresh()
            zone = self.zones.get(zone_id)
        if zone is None:
            row = None
            if self.db_engine is not None:
                with Session(self.db_engine) as session:
                    row = session.get(ZoneRow, zone_id)
            if row is not None and row.status != "READY":
                state = "se está construyendo" if row.status == "BUILDING" else "falló al construirse"
                raise ApiError(409, "ZONE_NOT_READY", f"Zone {zone_id} {state}")
            raise not_found("Zone", zone_id)
        return zone

    def all(self) -> list[Zone]:
        self.refresh()
        return list(self.zones.values())
