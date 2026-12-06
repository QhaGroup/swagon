"""Mapa de impacto como SVG inline (sin dependencias): proyección equirectangular de la zona."""

import math
from html import escape
from typing import Any

# Colores del mapa; la leyenda del template debe usar los mismos.
COLORS = {"other": "#c9ccd1", "improved": "#0f9d8a", "worsened": "#d64545", "intervened": "#1b2430"}


def render_map_svg(
    geojson: dict[str, Any],
    effects: dict[str, str],
    intervened: set[str],
    width: int = 800,
    height: int = 600,
    pad: int = 16,
) -> str:
    """`effects`: edge_id -> 'improved' | 'worsened'. `intervened`: edge_ids intervenidos."""
    edges = [f for f in geojson["features"] if f["geometry"]["type"] == "LineString"]
    lights = [f for f in geojson["features"] if f["geometry"]["type"] == "Point"]
    coords = [c for f in edges for c in f["geometry"]["coordinates"]]
    if not coords:
        return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}"></svg>'

    lons, lats = [c[0] for c in coords], [c[1] for c in coords]
    min_lon, max_lon, min_lat, max_lat = min(lons), max(lons), min(lats), max(lats)
    k = math.cos(math.radians((min_lat + max_lat) / 2))  # corrige que un grado de lon mide menos que uno de lat
    span_x = max((max_lon - min_lon) * k, 1e-9)
    span_y = max(max_lat - min_lat, 1e-9)
    scale = min((width - 2 * pad) / span_x, (height - 2 * pad) / span_y)
    off_x = (width - span_x * scale) / 2
    off_y = (height - span_y * scale) / 2

    def project(lon: float, lat: float) -> tuple[float, float]:
        return off_x + (lon - min_lon) * k * scale, off_y + (max_lat - lat) * scale  # y invertido

    def kind(edge_id: str) -> str:
        if edge_id in intervened:
            return "intervened"
        return effects.get(edge_id, "other")

    # Orden de dibujo: lo importante queda encima.
    order = {"other": 0, "improved": 1, "worsened": 2, "intervened": 3}
    widths = {"other": 1.2, "improved": 2.6, "worsened": 2.6, "intervened": 4.5}
    parts = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" role="img" aria-label="Mapa de impacto">']
    for f in sorted(edges, key=lambda f: order[kind(f["properties"]["id"])]):
        props = f["properties"]
        k_ = kind(props["id"])
        pts = " ".join("%.1f,%.1f" % project(*c[:2]) for c in f["geometry"]["coordinates"])
        title = escape(props.get("name") or props["id"])
        parts.append(
            f'<polyline points="{pts}" fill="none" stroke="{COLORS[k_]}" stroke-width="{widths[k_]}" '
            f'stroke-linecap="round" stroke-linejoin="round"><title>{title}</title></polyline>'
        )
    for f in lights:
        x, y = project(*f["geometry"]["coordinates"][:2])
        parts.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="3" fill="#f2b705" stroke="#1b2430" stroke-width="0.8"/>')
    parts.append("</svg>")
    return "\n".join(parts)
