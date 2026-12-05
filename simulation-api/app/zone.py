"""Zona de la demo: geometría + elementos intervenibles, cargados desde archivos precalculados.

Hoy los archivos en app/data/zone son datos de ejemplo. Cuando la red SUMO esté lista,
scripts/build_zone.py los regenerará con ids reales.
"""

import json
from pathlib import Path
from typing import Any

from app.schemas import TrafficLight


class Zone:
    def __init__(self, zone_dir: Path):
        self.map: dict[str, Any] = json.loads((zone_dir / "map.json").read_text())
        tls_raw = json.loads((zone_dir / "traffic_lights.json").read_text())
        self.traffic_lights: dict[str, TrafficLight] = {
            t["id"]: TrafficLight.model_validate(t) for t in tls_raw
        }
        self.edges: dict[str, dict[str, Any]] = {
            f["properties"]["id"]: f["properties"]
            for f in self.map["features"]
            if f["properties"]["kind"] == "edge"
        }

    def edge_label(self, edge_id: str) -> str:
        return self.edges.get(edge_id, {}).get("name") or edge_id

    def tls_label(self, tls_id: str) -> str:
        tls = self.traffic_lights.get(tls_id)
        return (tls.name if tls else None) or tls_id
