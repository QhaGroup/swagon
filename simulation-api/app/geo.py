"""Geometría mínima sobre bbox [min_lon, min_lat, max_lon, max_lat] (aproximación plana, válida a escala de zona)."""

import math

M_PER_DEG_LAT = 111_320.0


def _m_per_deg_lon(lat: float) -> float:
    return M_PER_DEG_LAT * math.cos(math.radians(lat))


def bbox_area_km2(bbox: list[float]) -> float:
    min_lon, min_lat, max_lon, max_lat = bbox
    mid = (min_lat + max_lat) / 2
    return round((max_lon - min_lon) * _m_per_deg_lon(mid) * (max_lat - min_lat) * M_PER_DEG_LAT / 1e6, 2)


def bbox_around(center: list[float], side_m: float) -> list[float]:
    lon, lat = center
    half = side_m / 2
    dlat = half / M_PER_DEG_LAT
    dlon = half / _m_per_deg_lon(lat)
    return [round(lon - dlon, 6), round(lat - dlat, 6), round(lon + dlon, 6), round(lat + dlat, 6)]


def margin_m(bbox: list[float], point: list[float]) -> float:
    """Distancia del punto al borde más cercano del bbox (negativa si está fuera)."""
    min_lon, min_lat, max_lon, max_lat = bbox
    lon, lat = point
    k = _m_per_deg_lon(lat)
    return min(
        (lon - min_lon) * k, (max_lon - lon) * k,
        (lat - min_lat) * M_PER_DEG_LAT, (max_lat - lat) * M_PER_DEG_LAT,
    )  # fmt: skip


def contains(bbox: list[float], point: list[float]) -> bool:
    return margin_m(bbox, point) >= 0
