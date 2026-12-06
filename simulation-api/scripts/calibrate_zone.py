"""Calibra la demanda de autos de una zona con los flujos vehiculares de SECTRA (routeSampler de SUMO).

    uv run python scripts/calibrate_zone.py --id providencia-oriente [--scale 0.4] [--duration 3600]

Fuente: capa ArcGIS "Flujo Vehicular en el Área Metropolitana de Santiago" (fuente original SECTRA,
publicada por el Observatorio de Ciudades UC, licencia CC BY-NC 4.0). Campos usados:
- nombre      nombre de la vía (nomenclatura antigua: p.ej. "11 DE SEPTIEMBRE" = Av. Nueva Providencia)
- transito    0 = doble sentido, 1 = sentido de digitalización de la línea, -1 = sentido contrario
- flujo_v_h   flujo estimado veh/h. Ojo: son valores discretos ≈ múltiplos de 1111 (≈ pistas × 1111),
              es decir una estimación por capacidad/categoría de la vía, NO conteos observados.

Pasos:
  1. Descarga (y cachea) los tramos SECTRA dentro del bbox -> sim-data/zones/<id>/sectra_flows.geojson
  2. Empareja cada tramo con edges SUMO cercanos de nombre y sentido compatibles
  3. Escribe conteos objetivo por edge para el periodo simulado -> sectra_counts.xml
  4. Genera rutas candidatas (randomTrips) y corre routeSampler -> cars.rou.xml calibrado
     (el anterior queda en cars.random.rou.xml; la red NO se regenera)
  5. Si buses.rou.xml cubre menos que el periodo, repite su patrón (misma frecuencia y recorridos)
     hasta cubrirlo: demanda estacionaria de punta, igual que los autos
"""

import argparse
import json
import shutil
import subprocess
import sys
import unicodedata
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.engine.sumo_tools import sumo_available, tool  # noqa: E402

LAYER = (
    "https://services9.arcgis.com/kKJR3Qt68ohAWuet/arcgis/rest/services/"
    "Calculo_de_flujo_vehicular_en_AMS/FeatureServer/0"
)
# Nombres que cambiaron desde que se levantó el dato SECTRA (nombre normalizado -> nombre actual normalizado)
ALIASES = {"11 de septiembre": "nueva providencia"}
STOPWORDS = {"avenida", "av", "avda", "calle", "pasaje", "autopista"}
MATCH_RADIUS_M = 25.0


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


def fetch_sectra(bbox: list[float], cache: Path, refresh: bool) -> dict:
    if cache.exists() and not refresh:
        print(f"  (reutilizando {cache.name})")
        return json.loads(cache.read_text())
    w, s, e, n = bbox
    params = {
        "where": "1=1",
        "geometry": f"{w},{s},{e},{n}",
        "geometryType": "esriGeometryEnvelope",
        "inSR": "4326",
        "spatialRel": "esriSpatialRelIntersects",
        "outFields": "nombre,clase,transito,flujo_v_h,comuna",
        "outSR": "4326",
        "f": "geojson",
    }
    url = f"{LAYER}/query?{urllib.parse.urlencode(params)}"
    print(f"  GET {LAYER}/query (bbox {w},{s},{e},{n})")
    req = urllib.request.Request(url, headers={"User-Agent": "swagon-calibrate-zone/0.1"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        data = json.loads(resp.read())
    if "features" not in data:
        raise SystemExit(f"Respuesta inesperada de ArcGIS: {str(data)[:300]}")
    cache.write_text(json.dumps(data, ensure_ascii=False))
    return data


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


def sh(cmd: list, capture: bool = False) -> str:
    print("  $", " ".join(str(c) for c in cmd)[:180])
    res = subprocess.run([str(c) for c in cmd], check=True, capture_output=capture, text=True)
    return (res.stdout or "") + (res.stderr or "") if capture else ""


def ensure_vtype(routes: Path, vtype: str) -> None:
    text = routes.read_text()
    if f'id="{vtype}"' in text:
        return
    i = text.index(">", text.index("<routes")) + 1
    routes.write_text(text[:i] + f'\n    <vType id="{vtype}" vClass="passenger"/>' + text[i:])


def extend_buses(buses: Path, duration: int) -> int:
    """Repite el patrón de buses (desplazado en el tiempo) hasta cubrir `duration`. Devuelve cuántos agregó."""
    tree = ET.parse(buses)
    root = tree.getroot()
    original = [v for v in root.iter("vehicle") if "_rep" not in v.get("id")]
    if not original:
        return 0
    period = max(float(v.get("depart")) for v in original)
    period = (period // 60 + 1) * 60  # p. ej. último bus en 840 s => patrón de 900 s
    for v in [v for v in root.iter("vehicle") if "_rep" in v.get("id")]:
        root.remove(v)
    added, k = 0, 1
    while k * period < duration:
        for v in original:
            depart = float(v.get("depart")) + k * period
            if depart >= duration:
                continue
            clone = ET.fromstring(ET.tostring(v))
            clone.set("id", f"{v.get('id')}_rep{k}")
            clone.set("depart", f"{depart:.2f}")
            root.append(clone)
            added += 1
        k += 1
    ET.indent(tree)
    tree.write(buses, encoding="utf-8", xml_declaration=True)
    return added


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--id", required=True)
    parser.add_argument("--duration", type=int, default=3600, help="debe cubrir calentamiento + medición + margen (APP_SIM_*)")
    parser.add_argument("--scale", type=float, default=0.4, help="factor sobre flujos SECTRA. 0.4 = la demanda más alta que la red sostiene sin una fila que crece sin fin (0.45 ya la acumula; ver docs/faq.md §4)")
    parser.add_argument("--candidates-per-hour", type=int, default=30000, help="rutas candidatas para routeSampler")
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--refresh", action="store_true", help="volver a descargar SECTRA")
    args = parser.parse_args()

    if not sumo_available():
        raise SystemExit("SUMO no está instalado. Ejecuta: uv sync --extra sumo")
    import sumolib

    zone = json.loads((ROOT / "app" / "data" / "zones" / args.id / "zone.json").read_text())
    sim_dir = ROOT / "sim-data" / "zones" / args.id
    cfg = ET.parse(sim_dir / "osm.sumocfg").getroot()
    net_path = sim_dir / cfg.find("input/net-file").get("value")
    net = sumolib.net.readNet(str(net_path))

    print("1/4 Flujos SECTRA...")
    sectra = fetch_sectra(zone["bbox"], sim_dir / "sectra_flows.geojson", args.refresh)
    print(f"  {len(sectra['features'])} tramos SECTRA en el bbox")

    print("2/4 Emparejando con la red SUMO...")
    assigned, stats = match_edges(net, sectra)
    if not assigned:
        raise SystemExit("Ningún tramo SECTRA calzó con la red: se mantiene la demanda actual.")
    print(f"  tramos emparejados: {stats['matched']}/{stats['features']} -> {len(assigned)} edges con conteo")
    if stats["unmatched_names"]:
        top = sorted(stats["unmatched_names"].items(), key=lambda kv: -kv[1])[:8]
        print("  sin emparejar:", ", ".join(f"{n} ({c})" for n, c in top))

    print("3/4 Conteos objetivo...")
    counts = sim_dir / "sectra_counts.xml"
    write_counts(assigned, counts, args.duration, args.scale)
    total_target = sum(int(e.get("entered")) for e in ET.parse(counts).getroot().iter("edge"))
    print(f"  {len(assigned)} edges, suma de conteos objetivo = {total_target} (periodo {args.duration}s, scale {args.scale})")

    print("4/4 Rutas candidatas + routeSampler...")
    candidates = sim_dir / "candidates.rou.xml"
    sh(tool("randomTrips.py") + [
        "-n", net_path, "-o", sim_dir / "candidates.trips.xml", "-r", candidates,
        "-b", 0, "-e", args.duration, "--insertion-rate", args.candidates_per_hour,
        "--vehicle-class", "passenger", "--prefix", "cand",
        "--fringe-factor", 10, "--min-distance", 300, "--lanes",
        "--seed", args.seed, "--validate",
    ])  # fmt: skip
    cars = sim_dir / "cars.rou.xml"
    backup = sim_dir / "cars.random.rou.xml"
    if not backup.exists():
        shutil.copy(cars, backup)
    log = sh(tool("routeSampler.py") + [
        "-r", candidates, "-d", counts, "-o", cars,
        "--prefix", "car", "-a", 'type="car_passenger" departLane="best"',
        "--mismatch-output", sim_dir / "sectra_mismatch.xml",
        "-b", 0, "-e", args.duration, "--seed", args.seed, "-v",
    ], capture=True)  # fmt: skip
    ensure_vtype(cars, "car_passenger")
    for leftover in [sim_dir / "candidates.trips.xml", candidates, *sim_dir.glob("candidates.rou.alt.xml")]:
        leftover.unlink(missing_ok=True)
    summary = [ln for ln in log.splitlines() if any(k in ln for k in ("GEH", "Wrote", "deficit", "Sampled", "count"))]
    print("  " + "\n  ".join(summary[-8:]))
    buses = sim_dir / "buses.rou.xml"
    if buses.exists():
        print(f"  buses: +{extend_buses(buses, args.duration)} repeticiones del patrón hasta {args.duration}s")
    n = sum(1 for _ in ET.parse(cars).getroot().iter("vehicle"))
    print(f"\n✅ {n} autos calibrados en {cars.relative_to(ROOT)} (anterior en {backup.name}).")
    print("   Revertir: cp sim-data/zones/<id>/cars.random.rou.xml sim-data/zones/<id>/cars.rou.xml")


if __name__ == "__main__":
    main()
