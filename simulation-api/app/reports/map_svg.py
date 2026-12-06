"""Mapa de impacto como SVG inline (sin dependencias): proyección equirectangular de la zona.

Estilo del informe (se lee también en blanco y negro):
- empeora: línea gruesa continua roja; mejora: línea punteada verde azulado;
- intervenida: doble línea azul marino (trazo ancho marino + trazo angosto blanco encima);
- sin cambio relevante: línea fina gris clara.
"""

import math
from html import escape
from typing import Any

# Colores del mapa; la leyenda del template debe usar los mismos.
COLORS = {"other": "#bcc2cb", "improved": "#0f6f66", "worsened": "#b3261e", "intervened": "#1f3a5f"}
FONT = "IBM Plex Sans, DejaVu Sans, sans-serif"
M_PER_DEG_LAT = 111_195.0
NICE_METERS = [20, 25, 50, 100, 200, 250, 500, 1000]


def _label(x: float, y: float, angle: float, text: str, size: float = 11.5, color: str = "#1b2430") -> str:
    """Texto con halo blanco (dos capas: WeasyPrint no soporta paint-order)."""
    t = escape(text)
    attrs = (
        f'x="0" y="0" text-anchor="middle" font-family="{FONT}" font-size="{size}" font-weight="700" '
        f'transform="translate({x:.1f} {y:.1f}) rotate({angle:.1f})"'
    )
    return (
        f'<text {attrs} fill="#ffffff" stroke="#ffffff" stroke-width="3.5" stroke-linejoin="round">{t}</text>'
        f'<text {attrs} fill="{color}">{t}</text>'
    )


def _nice_scale(m_per_px: float, max_px: float = 130) -> tuple[int, float]:
    best = NICE_METERS[0]
    for m in NICE_METERS:
        if m / m_per_px <= max_px:
            best = m
    return best, best / m_per_px


def render_map_svg(
    geojson: dict[str, Any],
    effects: dict[str, str],
    intervened: set[str],
    labels: dict[str, str] | None = None,
    intervened_lights: set[str] | None = None,
    width: int = 800,
    height: int = 410,
    pad: int = 30,
) -> str:
    """`effects`: edge_id -> 'improved' | 'worsened'. `intervened`: edge_ids intervenidos.

    `labels`: edge_id -> texto a rotular junto al tramo (pocas calles). `intervened_lights`: ids de
    semáforos intervenidos (se marcan con un anillo marino)."""
    labels = labels or {}
    intervened_lights = intervened_lights or set()
    edges = [f for f in geojson["features"] if f["geometry"]["type"] == "LineString"]
    lights = [f for f in geojson["features"] if f["geometry"]["type"] == "Point"]
    coords = [c for f in edges for c in f["geometry"]["coordinates"]]
    head = f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" role="img" aria-label="Mapa de impacto">'
    if not coords:
        return head + "</svg>"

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
    widths = {"other": 1.4, "improved": 3.4, "worsened": 5.0, "intervened": 7.0}
    parts = [head, f'<rect x="0.5" y="0.5" width="{width - 1}" height="{height - 1}" rx="6" fill="#ffffff" stroke="#d3d8df"/>']

    def line(pts: str, color: str, w: float, title: str, dash: str | None = None, cap: str = "round") -> str:
        d = f' stroke-dasharray="{dash}"' if dash else ""
        return (
            f'<polyline points="{pts}" fill="none" stroke="{color}" stroke-width="{w}"{d} '
            f'stroke-linecap="{cap}" stroke-linejoin="round"><title>{title}</title></polyline>'
        )

    for f in sorted(edges, key=lambda f: order[kind(f["properties"]["id"])]):
        props = f["properties"]
        k_ = kind(props["id"])
        pts = " ".join("%.1f,%.1f" % project(*c[:2]) for c in f["geometry"]["coordinates"])
        title = escape(props.get("name") or props["id"])
        if k_ == "improved":
            parts.append(line(pts, COLORS[k_], widths[k_], title, dash="9 6", cap="butt"))
        elif k_ == "intervened":
            parts.append(line(pts, COLORS[k_], widths[k_], title))
            parts.append(line(pts, "#ffffff", 2.4, title))
        else:
            parts.append(line(pts, COLORS[k_], widths[k_], title))

    for f in lights:
        if f["properties"].get("id") in intervened_lights:
            x, y = project(*f["geometry"]["coordinates"][:2])
            parts.append(
                f'<circle cx="{x:.1f}" cy="{y:.1f}" r="7" fill="#ffffff" stroke="{COLORS["intervened"]}" stroke-width="3"/>'
            )

    by_id = {f["properties"]["id"]: f for f in edges}
    placed: list[tuple[float, float, float]] = []  # (x, y, ancho aprox.) de los rótulos ya puestos
    for edge_id, text in labels.items():
        f = by_id.get(edge_id)
        if f is None:
            continue
        pts = [project(*c[:2]) for c in f["geometry"]["coordinates"]]
        segs = list(zip(pts, pts[1:]))
        if not segs:
            continue
        (x1, y1), (x2, y2) = max(segs, key=lambda s: math.dist(*s))
        angle = math.degrees(math.atan2(y2 - y1, x2 - x1))
        if angle > 90:
            angle -= 180
        elif angle < -90:
            angle += 180
        mx, my = (x1 + x2) / 2, (y1 + y2) / 2
        nx, ny = math.sin(math.radians(angle)), -math.cos(math.radians(angle))  # normal "hacia arriba"
        lx = min(max(mx + nx * 9, 40), width - 40)
        ly = min(max(my + ny * 9, 14), height - 10)
        w = 6.4 * len(text)
        if any(math.hypot(lx - px, ly - py) < 0.55 * (w + pw) for px, py, pw in placed):
            continue  # se superpone con otro rótulo: se omite (las calles siguen en la tabla)
        placed.append((lx, ly, w))
        parts.append(_label(lx, ly, angle, text))

    # Flecha norte (arriba a la izquierda).
    parts.append(
        f'<polygon points="18,14 13,26 18,23 23,26" fill="#1b2430"/>'
        f'<text x="18" y="40" text-anchor="middle" font-family="{FONT}" font-size="11" font-weight="700" fill="#1b2430">N</text>'
    )
    # Barra de escala calculada con las coordenadas (metros reales).
    meters, px = _nice_scale(M_PER_DEG_LAT / scale)
    x0, y0 = 18, height - 16
    label = f"{meters} m" if meters < 1000 else "1 km"
    parts.append(
        f'<path d="M{x0},{y0 - 5} V{y0} H{x0 + px:.1f} V{y0 - 5}" fill="none" stroke="#1b2430" stroke-width="1.6"/>'
        f'<text x="{x0 + px + 6:.1f}" y="{y0}" font-family="{FONT}" font-size="10.5" fill="#4b5563">{label}</text>'
    )
    parts.append("</svg>")
    return "\n".join(parts)
