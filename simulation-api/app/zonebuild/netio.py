"""Lectura en streaming de redes SUMO (.net.xml[.gz]) y utilidades geográficas livianas.

Se usa para la red completa de Santiago (cientos de miles de edges), donde sumolib.readNet consume demasiada RAM.
"""

import gzip
import html
import math
import xml.etree.ElementTree as ET
from collections.abc import Iterator
from pathlib import Path

import numpy as np

BUS_LANE_MIN_LANES = 2  # mismo criterio que map.json de las zonas: un edge admite pista bus si tiene >= 2 pistas


def clean_name(name: str | None) -> str | None:
    """netconvert escapa dos veces las comillas en los nombres (O&amp;apos;Higgins): se deshace."""
    return html.unescape(name) if name else name


def open_net(path: Path):
    return gzip.open(path, "rb") if str(path).endswith(".gz") else open(path, "rb")


class GeoConverter:
    """Convierte coordenadas SUMO (x, y) a (lon, lat) con el <location> de la red."""

    def __init__(self, offset: tuple[float, float], proj: str):
        from pyproj import Transformer

        self.offset = offset
        self._t = Transformer.from_crs(proj, "EPSG:4326", always_xy=True) if proj and proj != "!" else None

    def __call__(self, x: float, y: float) -> tuple[float, float]:
        if self._t is None:
            return x - self.offset[0], y - self.offset[1]
        lon, lat = self._t.transform(x - self.offset[0], y - self.offset[1])
        return lon, lat


def read_location(path: Path) -> GeoConverter:
    with open_net(path) as f:
        for _, el in ET.iterparse(f, events=("start",)):
            if el.tag == "location":
                ox, oy = (float(v) for v in el.get("netOffset", "0,0").split(","))
                return GeoConverter((ox, oy), el.get("projParameter", ""))
    raise ValueError(f"{path} no tiene <location>")


def _parse_shape(raw: str) -> list[tuple[float, float]]:
    return [(float(a), float(b)) for a, b in (p.split(",")[:2] for p in raw.split())]


def point_along(shape: list[tuple[float, float]], frac: float = 0.5) -> tuple[float, float]:
    lengths = [math.dist(a, b) for a, b in zip(shape, shape[1:])]
    total = sum(lengths)
    if total <= 0:
        return shape[0]
    target, acc = total * frac, 0.0
    for (a, b), seg in zip(zip(shape, shape[1:]), lengths):
        if acc + seg >= target and seg > 0:
            t = (target - acc) / seg
            return a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t
        acc += seg
    return shape[-1]


def lane_allows_passenger(lane: ET.Element) -> bool:
    allow, disallow = lane.get("allow"), lane.get("disallow")
    if allow is not None:
        return "passenger" in allow.split()
    return "passenger" not in (disallow or "").split()


def iter_edges(path: Path) -> Iterator[dict]:
    """Edges reales (no internos) con atributos básicos y el centro en coordenadas de red (x, y)."""
    with open_net(path) as f:
        for _, el in ET.iterparse(f, events=("end",)):
            if el.tag != "edge":
                if el.tag in ("junction", "tlLogic", "connection"):
                    el.clear()
                continue
            if el.get("function") == "internal":
                el.clear()
                continue
            lanes = el.findall("lane")
            if not lanes:
                el.clear()
                continue
            shape = _parse_shape(lanes[0].get("shape", ""))
            kind = (el.get("type") or "").split("|")[0]
            yield {
                "id": el.get("id"),
                "name": clean_name(el.get("name")) or None,
                "highway": kind.removeprefix("highway.") if kind.startswith("highway.") else (kind or None),
                "lanes": len(lanes),
                "speed_kmh": round(float(lanes[0].get("speed", 0)) * 3.6),
                "length_m": round(float(lanes[0].get("length", 0)), 1),
                "passenger": any(lane_allows_passenger(ln) for ln in lanes),
                "center_xy": point_along(shape) if len(shape) >= 2 else (shape[0] if shape else None),
            }
            el.clear()


# ---------- punto en polígono ----------


def _ring_contains(ring: np.ndarray, px: np.ndarray, py: np.ndarray) -> np.ndarray:
    """Ray casting vectorizado sobre N puntos para un anillo (V×2)."""
    inside = np.zeros(px.shape, dtype=bool)
    x1, y1 = ring[:-1, 0], ring[:-1, 1]
    x2, y2 = ring[1:, 0], ring[1:, 1]
    for ax, ay, bx, by in zip(x1, y1, x2, y2):
        if ay == by:
            continue
        cond = (ay > py) != (by > py)
        if not cond.any():
            continue
        xint = (bx - ax) * (py - ay) / (by - ay) + ax
        inside ^= cond & (px < xint)
    return inside


class PolygonIndex:
    """Índice de polígonos (GeoJSON Polygon/MultiPolygon con nombre) para asignar puntos a su polígono."""

    def __init__(self, features: list[dict]):
        self.items = []  # (name, bbox, [(outer, [holes])...])
        for feat in features:
            geom = feat["geometry"]
            polys = geom["coordinates"] if geom["type"] == "MultiPolygon" else [geom["coordinates"]]
            parts = [(np.array(p[0], dtype=float), [np.array(h, dtype=float) for h in p[1:]]) for p in polys]
            allx = np.concatenate([o[:, 0] for o, _ in parts])
            ally = np.concatenate([o[:, 1] for o, _ in parts])
            bbox = (allx.min(), ally.min(), allx.max(), ally.max())
            self.items.append((feat["properties"]["name"], bbox, parts))

    def assign(self, lons: np.ndarray, lats: np.ndarray) -> list[str | None]:
        """Nombre del polígono que contiene cada punto (None si ninguno). Si hay solape gana el de menor bbox."""
        result: list[str | None] = [None] * len(lons)
        best_area = np.full(len(lons), np.inf)
        for name, (w, s, e, n), parts in self.items:
            cand = np.where((lons >= w) & (lons <= e) & (lats >= s) & (lats <= n))[0]
            if cand.size == 0:
                continue
            px, py = lons[cand], lats[cand]
            hit = np.zeros(cand.size, dtype=bool)
            for outer, holes in parts:
                inside = _ring_contains(outer, px, py)
                for h in holes:
                    inside &= ~_ring_contains(h, px, py)
                hit |= inside
            area = (e - w) * (n - s)
            for i in cand[hit]:
                if area < best_area[i]:
                    best_area[i] = area
                    result[i] = name
        return result


def area_km2(bbox) -> float:
    w, s, e, n = bbox
    km_lat = 111.32
    km_lon = 111.32 * math.cos(math.radians((s + n) / 2))
    return (e - w) * km_lon * (n - s) * km_lat
