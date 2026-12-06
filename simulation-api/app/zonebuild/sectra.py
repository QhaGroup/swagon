"""Flujos vehiculares SECTRA y calibración de la demanda de autos (routeSampler de SUMO).

Fuente: capa ArcGIS "Flujo Vehicular en el Área Metropolitana de Santiago" (fuente original SECTRA,
publicada por el Observatorio de Ciudades UC, licencia CC BY-NC 4.0). Campos usados:
- nombre      nombre de la vía (nomenclatura antigua: p.ej. "11 DE SEPTIEMBRE" = Av. Nueva Providencia)
- transito    0 = doble sentido, 1 = sentido de digitalización de la línea, -1 = sentido contrario
- flujo_v_h   flujo estimado veh/h. Ojo: son valores discretos ≈ múltiplos de 1111 (≈ pistas × 1111),
              es decir una estimación por capacidad/categoría de la vía, NO conteos observados.

Lo usan `scripts/calibrate_zone.py` (zona ya construida) y `app/zonebuild/builder.py` (recortes de la ciudad).
"""

import json
import subprocess
import time
import unicodedata
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from collections import defaultdict
from pathlib import Path

from app.engine.sumo_tools import tool

LAYER = (
    "https://services9.arcgis.com/kKJR3Qt68ohAWuet/arcgis/rest/services/"
    "Calculo_de_flujo_vehicular_en_AMS/FeatureServer/0"
)
OUT_FIELDS = "nombre,clase,transito,flujo_v_h,comuna"
PAGE_SIZE = 2000  # maxRecordCount de la capa
# Nombres que cambiaron desde que se levantó el dato SECTRA (nombre normalizado -> nombre actual normalizado)
ALIASES = {"11 de septiembre": "nueva providencia"}
STOPWORDS = {"avenida", "av", "avda", "calle", "pasaje", "autopista"}
MATCH_RADIUS_M = 25.0
DEFAULT_SCALE = 0.6  # 1.0 satura la red: son estimaciones por capacidad


def norm(name: str | None) -> str:
    if not name:
        return ""
    s = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode().lower()
    s = s.replace(".", " ").replace("-", " ")
    words = [w for w in s.split() if w not in STOPWORDS]
    out = " ".join(words)
    return ALIASES.get(out, out)


def names_match(a: str, b: str) -> bool:
    if not a or not b:
        return False
    if a == b:
        return True
    wa, wb = a.split(), b.split()
    # uno contenido en el otro como secuencia de palabras completas ("costanera norte" ⊂ "costanera norte tunel")
    short, long_ = (wa, wb) if len(wa) <= len(wb) else (wb, wa)
    return any(long_[i : i + len(short)] == short for i in range(len(long_) - len(short) + 1))


def _get_json(url: str, retries: int = 4) -> dict:
    last: Exception | None = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "swagon-sectra/0.1"})
            with urllib.request.urlopen(req, timeout=90) as resp:
                data = json.loads(resp.read())
            if "error" in data:
                raise RuntimeError(str(data["error"])[:200])
            return data
        except Exception as exc:  # red o servicio caído: reintenta con espera creciente
            last = exc
            time.sleep(2 * (attempt + 1))
    raise RuntimeError(f"ArcGIS no respondió: {last}")


def fetch_sectra(bbox: list[float] | None, cache: Path, refresh: bool = False, log=print) -> dict:
    """Tramos SECTRA (GeoJSON) dentro del bbox, o toda la capa si bbox es None. Pagina por `resultOffset`."""
    if cache.exists() and not refresh:
        log(f"  (reutilizando {cache.name})")
        return json.loads(cache.read_text())
    base = {"where": "1=1", "outFields": OUT_FIELDS, "outSR": "4326", "f": "geojson", "orderByFields": "FID"}
    if bbox:
        w, s, e, n = bbox
        base |= {"geometry": f"{w},{s},{e},{n}", "geometryType": "esriGeometryEnvelope", "inSR": "4326",
                 "spatialRel": "esriSpatialRelIntersects"}  # fmt: skip
    features: list[dict] = []
    while True:
        params = base | {"resultOffset": len(features), "resultRecordCount": PAGE_SIZE}
        data = _get_json(f"{LAYER}/query?{urllib.parse.urlencode(params)}")
        if "features" not in data:
            raise RuntimeError(f"Respuesta inesperada de ArcGIS: {str(data)[:300]}")
        features += data["features"]
        log(f"  SECTRA: {len(features)} tramos")
        if len(data["features"]) < PAGE_SIZE and not data.get("exceededTransferLimit"):
            break
    out = {"type": "FeatureCollection", "crs": {"type": "name", "properties": {"name": "EPSG:4326"}}, "features": features}
    cache.parent.mkdir(parents=True, exist_ok=True)
    cache.write_text(json.dumps(out, ensure_ascii=False))
    return out


def filter_bbox(sectra: dict, bbox: list[float] | tuple, margin: float = 0.0005) -> dict:
    """Tramos cuyo bbox de geometría intersecta el bbox (con un pequeño margen en grados)."""
    w, s, e, n = bbox
    w, s, e, n = w - margin, s - margin, e + margin, n + margin
    keep = []
    for feat in sectra["features"]:
        geom = feat.get("geometry")
        if not geom:
            continue
        lines = geom["coordinates"] if geom["type"] == "MultiLineString" else [geom["coordinates"]]
        xs = [p[0] for line in lines for p in line]
        ys = [p[1] for line in lines for p in line]
        if xs and max(xs) >= w and min(xs) <= e and max(ys) >= s and min(ys) <= n:
            keep.append(feat)
    return {**sectra, "features": keep}


def edge_vector(edge) -> tuple[float, float]:
    (x1, y1), (x2, y2) = edge.getFromNode().getCoord(), edge.getToNode().getCoord()
    return x2 - x1, y2 - y1


def match_edges(net, sectra: dict) -> tuple[dict[str, list[float]], dict]:
    """Devuelve {edge_id: [flujos veh/h asignados]} y estadísticas."""
    assigned: dict[str, list[float]] = defaultdict(list)
    stats = {"features": 0, "matched": 0, "unmatched_names": defaultdict(int)}
    for feat in sectra["features"]:
        props, geom = feat["properties"], feat["geometry"]
        flow = float(props.get("flujo_v_h") or 0)
        if flow <= 0 or not geom:
            continue
        stats["features"] += 1
        lines = geom["coordinates"] if geom["type"] == "MultiLineString" else [geom["coordinates"]]
        pts = [net.convertLonLat2XY(lon, lat) for line in lines for lon, lat in line]
        if len(pts) < 2:
            continue
        dx, dy = pts[-1][0] - pts[0][0], pts[-1][1] - pts[0][1]
        target = norm(props.get("nombre"))

        # puntos de muestreo: vértices + puntos intermedios
        samples = []
        for (xa, ya), (xb, yb) in zip(pts, pts[1:]):
            samples += [(xa, ya), ((xa + xb) / 2, (ya + yb) / 2)]
        samples.append(pts[-1])

        fwd, bwd = set(), set()
        for x, y in samples:
            for edge, _dist in net.getNeighboringEdges(x, y, r=MATCH_RADIUS_M):
                if not edge.allows("passenger") or not names_match(target, norm(edge.getName())):
                    continue
                ex, ey = edge_vector(edge)
                dot = ex * dx + ey * dy
                (fwd if dot > 0 else bwd).add(edge.getID())

        transito = int(props.get("transito") or 0)
        if transito == 1:
            targets = [(fwd, flow)]
        elif transito == -1:
            targets = [(bwd, flow)]
        else:  # doble sentido: supuesto = flujo total del tramo, repartido 50/50 por sentido
            targets = [(fwd, flow / 2), (bwd, flow / 2)] if fwd and bwd else [(fwd | bwd, flow / 2)]

        hit = False
        for edges, f in targets:
            for eid in edges:
                assigned[eid].append(f)
                hit = True
        if hit:
            stats["matched"] += 1
        else:
            stats["unmatched_names"][props.get("nombre")] += 1
    return assigned, stats


def write_counts(assigned: dict[str, list[float]], out: Path, duration: int, scale: float) -> int:
    root = ET.Element("data")
    interval = ET.SubElement(root, "interval", id="sectra", begin="0", end=str(duration))
    for eid, flows in sorted(assigned.items()):
        count = sum(flows) / len(flows) * duration / 3600 * scale
        ET.SubElement(interval, "edge", id=eid, entered=str(round(count)))
    ET.ElementTree(root).write(out, encoding="utf-8", xml_declaration=True)
    return len(assigned)


def sh(cmd: list, capture: bool = False, log=print) -> str:
    log("  $ " + " ".join(str(c) for c in cmd)[:180])
    res = subprocess.run([str(c) for c in cmd], check=True, capture_output=capture, text=True)
    return (res.stdout or "") + (res.stderr or "") if capture else ""


def ensure_vtype(routes: Path, vtype: str) -> None:
    text = routes.read_text()
    if f'id="{vtype}"' in text:
        return
    i = text.index(">", text.index("<routes")) + 1
    routes.write_text(text[:i] + f'\n    <vType id="{vtype}" vClass="passenger"/>' + text[i:])


def strip_header(path: Path) -> None:
    """Quita el comentario inicial de SUMO (trae rutas absolutas de la máquina que lo generó)."""
    text = path.read_text()
    a = text.find("<!--")
    b = text.find("-->")
    if 0 <= a < b and text.find("<routes") > b:
        path.write_text(text[:a].rstrip() + "\n" + text[b + 3 :].lstrip("\n"))


def make_candidates(net_path: Path, work_dir: Path, duration: int, candidates_per_hour: int, seed: int, log=print) -> Path:
    """Rutas candidatas para routeSampler (randomTrips, más viajes por avenidas con más pistas)."""
    candidates = work_dir / "candidates.rou.xml"
    sh(tool("randomTrips.py") + [
        "-n", net_path, "-o", work_dir / "candidates.trips.xml", "-r", candidates,
        "-b", 0, "-e", duration, "--insertion-rate", candidates_per_hour,
        "--vehicle-class", "passenger", "--prefix", "cand",
        "--fringe-factor", 10, "--min-distance", 300, "--lanes",
        "--seed", seed, "--validate",
    ], log=log)  # fmt: skip
    (work_dir / "candidates.trips.xml").unlink(missing_ok=True)
    return candidates


def sample_routes(candidates: Path, counts: Path, work_dir: Path, cars_out: Path, duration: int, seed: int,
                  log=print) -> str:  # fmt: skip
    """routeSampler: elige rutas candidatas hasta acercarse a los conteos -> `cars_out`. Devuelve su log."""
    out = sh(tool("routeSampler.py") + [
        "-r", candidates, "-d", counts, "-o", cars_out,
        "--prefix", "car", "-a", 'type="car_passenger" departLane="best"',
        "--mismatch-output", work_dir / "sectra_mismatch.xml",
        "-b", 0, "-e", duration, "--seed", seed, "-v",
    ], capture=True, log=log)  # fmt: skip
    ensure_vtype(cars_out, "car_passenger")
    return out


def cleanup_candidates(work_dir: Path) -> None:
    for leftover in [work_dir / "candidates.trips.xml", work_dir / "candidates.rou.xml", *work_dir.glob("candidates.rou.alt.xml")]:
        leftover.unlink(missing_ok=True)


def route_sample(net_path: Path, counts: Path, work_dir: Path, cars_out: Path, duration: int, candidates_per_hour: int,
                 seed: int, log=print) -> str:  # fmt: skip
    """Rutas candidatas + routeSampler contra los conteos -> `cars_out`. Devuelve el log de routeSampler."""
    make_candidates(net_path, work_dir, duration, candidates_per_hour, seed, log)
    try:
        return sample_routes(work_dir / "candidates.rou.xml", counts, work_dir, cars_out, duration, seed, log)
    finally:
        cleanup_candidates(work_dir)
