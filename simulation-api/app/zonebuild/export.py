"""Exporta lo que consume la API (zone.json, map.json, traffic_lights.json) desde una red SUMO.

Compartido por `scripts/build_zone.py` (zona a mano) y `app/zonebuild/builder.py` (recortes de la ciudad).
"""

import json
from pathlib import Path

from app.zonebuild.netio import BUS_LANE_MIN_LANES, clean_name


def export_zone_files(net_path: Path, api_dir: Path, zone_meta: dict) -> tuple[int, int]:
    """Escribe zone.json, map.json y traffic_lights.json en `api_dir` a partir de la red SUMO. -> (edges, semáforos)."""
    import sumolib

    net = sumolib.net.readNet(str(net_path), withPrograms=True)

    def lonlat(x: float, y: float) -> list[float]:
        lon, lat = net.convertXY2LonLat(x, y)
        return [round(lon, 6), round(lat, 6)]

    features = []
    for e in net.getEdges(withInternal=False):
        if not e.allows("passenger"):
            continue
        features.append({
            "type": "Feature",
            "geometry": {"type": "LineString", "coordinates": [lonlat(x, y) for x, y in e.getShape()]},
            "properties": {
                "kind": "edge",
                "id": e.getID(),
                "name": clean_name(e.getName()) or None,
                "lanes": e.getLaneNumber(),
                "speed_kmh": round(e.getSpeed() * 3.6),
                "allows_bus_lane": e.getLaneNumber() >= BUS_LANE_MIN_LANES,
            },
        })  # fmt: skip

    traffic_lights = []
    for tls in net.getTrafficLights():
        conns = tls.getConnections()  # [in_lane, out_lane, link_index]
        if not conns:
            continue
        programs = tls.getPrograms()
        if not programs:
            continue
        phases = list(programs.values())[0].getPhases()

        link_edge = {}
        for in_lane, _, idx in conns:
            link_edge.setdefault(idx, in_lane.getEdge())

        def green_edges(state: str) -> list:
            seen, out = set(), []
            for idx, ch in enumerate(state):
                edge = link_edge.get(idx)
                if ch in "Gg" and edge is not None and edge.getID() not in seen:
                    seen.add(edge.getID())
                    out.append(edge)
            return out

        def describe(state: str) -> str:
            greens = green_edges(state)
            if greens:
                names = list(dict.fromkeys(clean_name(e.getName()) or e.getID() for e in greens))
                return "Verde " + ", ".join(names[:2])
            return "Amarillo" if "y" in state.lower() else "Todo rojo"

        # Accesos ordenados: primero los que tienen verde en la fase 0.
        incoming = list(dict.fromkeys(in_lane.getEdge() for in_lane, _, _ in conns))
        first_green = [e for e in green_edges(phases[0].state)] if phases else []
        ordered = first_green + [e for e in incoming if e not in first_green]

        nodes = {in_lane.getEdge().getToNode() for in_lane, _, _ in conns}
        xs = [n.getCoord()[0] for n in nodes]
        ys = [n.getCoord()[1] for n in nodes]
        point = lonlat(sum(xs) / len(xs), sum(ys) / len(ys))
        street_names = list(dict.fromkeys(clean_name(e.getName()) for e in incoming if e.getName()))
        tls_name = " / ".join(street_names[:2]) or None

        traffic_lights.append({
            "id": tls.getID(),
            "name": tls_name,
            "cycle_seconds": round(sum(p.duration for p in phases), 1),
            "controlled_edges": [e.getID() for e in ordered],
            "phases": [
                {"index": i, "duration_s": p.duration, "state": p.state, "description": describe(p.state)}
                for i, p in enumerate(phases)
            ],
        })  # fmt: skip
        features.append({
            "type": "Feature",
            "geometry": {"type": "Point", "coordinates": point},
            "properties": {
                "kind": "traffic_light",
                "id": tls.getID(),
                "name": tls_name,
                "cycle_seconds": round(sum(p.duration for p in phases), 1),
            },
        })  # fmt: skip

    api_dir.mkdir(parents=True, exist_ok=True)
    (api_dir / "zone.json").write_text(json.dumps(zone_meta, ensure_ascii=False, indent=2))
    (api_dir / "map.json").write_text(json.dumps({"type": "FeatureCollection", "features": features}, ensure_ascii=False))
    (api_dir / "traffic_lights.json").write_text(json.dumps(traffic_lights, ensure_ascii=False, indent=2))
    edges = sum(1 for f in features if f["properties"]["kind"] == "edge")
    return edges, len(traffic_lights)
