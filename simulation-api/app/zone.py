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
from pathlib import Path
from typing import Any

from app.errors import not_found
from app.schemas import TrafficLight, ZoneInfo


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
        meta = {k: v for k, v in self.meta.items() if k != "assumption_limits"}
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
    def __init__(self, zones_dir: Path):
        self.zones: dict[str, Zone] = {}
        for d in sorted(p for p in zones_dir.iterdir() if (p / "zone.json").exists()):
            zone = Zone(d)
            self.zones[zone.id] = zone

    def get(self, zone_id: str) -> Zone:
        zone = self.zones.get(zone_id)
        if zone is None:
            raise not_found("Zone", zone_id)
        return zone

    def all(self) -> list[Zone]:
        return list(self.zones.values())
