"""Construye una zona simulable a partir de un bounding box. Un comando, sin GUI.

    uv run python scripts/build_zone.py --id providencia-oriente --name "Providencia Oriente" \
        --bbox=-70.6110,-33.4245,-70.5990,-33.4155

Pasos:
  1. Descarga OSM (Overpass) del bbox                    -> sim-data/zones/<id>/osm.osm.xml (no se versiona)
  2. netconvert: red SUMO con semáforos estáticos         -> sim-data/zones/<id>/net.net.xml.gz
  3. randomTrips: demanda sintética (autos + buses)       -> sim-data/zones/<id>/{cars,buses}.rou.xml
  4. osm.sumocfg
  5. Exporta lo que consume la API                        -> app/data/zones/<id>/{zone,map,traffic_lights}.json
  6. Simulación baseline de validación (tiempo real, teleports, métricas)

Ajustar demanda: --cars-per-hour. Si hay muchos teleports o viajes pendientes, bajarla.
El bbox es "oeste,sur,este,norte" (formato de la línea "Box" de bboxfinder.com).
"""

import argparse
import json
import shutil
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.engine.sumo_tools import binary, sumo_available, tool  # noqa: E402
from app.zone import bbox_polygon  # noqa: E402

# Solo calles para autos (formato JSON que espera osmGet --road-types).
ROAD_TYPES = json.dumps({"highway": [
    "motorway", "motorway_link", "trunk", "trunk_link", "primary", "primary_link", "secondary",
    "secondary_link", "tertiary", "tertiary_link", "unclassified", "residential", "living_street",
]})  # fmt: skip


def sh(cmd: list[str], cwd: Path | None = None) -> None:
    print("  $", " ".join(str(c) for c in cmd)[:200])
    subprocess.run([str(c) for c in cmd], check=True, cwd=cwd)


def parse_bbox(raw: str) -> list[float]:
    w, s, e, n = (float(x) for x in raw.split(","))
    if not (w < e and s < n):
        raise SystemExit("bbox inválido: debe ser 'oeste,sur,este,norte' (lon,lat,lon,lat)")
    return [w, s, e, n]


def area_km2(bbox: list[float]) -> float:
    import math

    w, s, e, n = bbox
    km_lat = 111.32
    km_lon = 111.32 * math.cos(math.radians((s + n) / 2))
    return (e - w) * km_lon * (n - s) * km_lat


# ---------- 1-4: red y demanda ----------


OVERPASS_MIRRORS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
]


def download_osm(bbox: list[float], out_dir: Path) -> Path:
    """API oficial de OSM primero (rápida para zonas chicas); Overpass con mirrors como respaldo."""
    import urllib.request

    target = out_dir / "osm.osm.xml"
    if target.exists():
        print(f"  (reutilizando {target.name})")
        return target
    w, s, e, n = bbox
    url = f"https://api.openstreetmap.org/api/0.6/map?bbox={w},{s},{e},{n}"
    try:
        print(f"  GET {url}")
        req = urllib.request.Request(url, headers={"User-Agent": "swagon-build-zone/0.1"})
        with urllib.request.urlopen(req, timeout=120) as resp, open(target, "wb") as f:
            shutil.copyfileobj(resp, f)
        return target
    except Exception as exc:  # zona muy grande (>50k nodos) o API caída
        target.unlink(missing_ok=True)
        print(f"  API de OSM falló ({exc}); probando Overpass...")
    cmd = tool("osmGet.py") + [f"--bbox={w},{s},{e},{n}", "--prefix", "osm", "--output-dir", out_dir,
                               "--road-types", ROAD_TYPES, "--timeout", "90", "--retries", "2"]  # fmt: skip
    for mirror in OVERPASS_MIRRORS:
        cmd += ["--url", mirror]
    sh(cmd)
    next(out_dir.glob("osm*.osm.xml")).rename(target)
    return target


def build_network(osm: Path, out_dir: Path) -> Path:
    net = out_dir / "net.net.xml.gz"
    sh([
        binary("netconvert"),
        "--osm-files", osm, "--output-file", net,
        "--geometry.remove", "--ramps.guess", "--roundabouts.guess",
        "--junctions.join", "--edges.join",
        "--tls.guess-signals", "--tls.discard-simple", "--tls.join",
        "--tls.default-type", "static",  # fases fijas: editables por la intervención de semáforo
        "--keep-edges.by-vclass", "passenger",
        "--remove-edges.isolated", "--keep-edges.components", "1",
        "--output.street-names", "--output.original-names",
        "--no-warnings",
    ])  # fmt: skip
    return net


def build_demand(net: Path, out_dir: Path, duration: int, cars_per_hour: int, buses_per_hour: int, seed: int) -> list[str]:
    files = []
    for kind, vclass, rate in (("cars", "passenger", cars_per_hour), ("buses", "bus", buses_per_hour)):
        if rate <= 0:
            continue
        routes = out_dir / f"{kind}.rou.xml"
        sh(tool("randomTrips.py") + [
            "-n", net, "-o", out_dir / f"{kind}.trips.xml", "-r", routes,
            "-b", 0, "-e", duration, "--insertion-rate", rate,
            "--vehicle-class", vclass, "--prefix", kind[:3],
            "--fringe-factor", 10, "--min-distance", 300,
            "--lanes",  # más viajes por avenidas con más pistas: corredores principales cargados
            "--seed", seed, "--validate",
        ])  # fmt: skip
        (out_dir / f"{kind}.trips.xml").unlink(missing_ok=True)
        for leftover in out_dir.glob(f"{kind}.rou.alt.xml"):
            leftover.unlink()
        files.append(routes.name)
    return files


def write_sumocfg(out_dir: Path, net: Path, routes: list[str], duration: int) -> Path:
    cfg = out_dir / "osm.sumocfg"
    cfg.write_text(f"""<configuration>
    <input>
        <net-file value="{net.name}"/>
        <route-files value="{",".join(routes)}"/>
    </input>
    <time>
        <begin value="0"/>
        <end value="{duration}"/>
    </time>
</configuration>
""")
    return cfg


# ---------- 5: archivos para la API ----------


def export_zone(net_path: Path, api_dir: Path, zone_id: str, name: str, description: str, bbox: list[float],
                cars_per_hour: int) -> tuple[int, int]:  # fmt: skip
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
                "name": e.getName() or None,
                "lanes": e.getLaneNumber(),
                "speed_kmh": round(e.getSpeed() * 3.6),
                "allows_bus_lane": e.getLaneNumber() >= 2,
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
                names = list(dict.fromkeys(e.getName() or e.getID() for e in greens))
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
        street_names = list(dict.fromkeys(e.getName() for e in incoming if e.getName()))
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

    w, s, e, n = bbox
    zone = {
        "id": zone_id,
        "name": name,
        "description": description,
        "demand_profile": f"Punta mañana (demanda sintética, ~{cars_per_hour} autos/h)",
        "bbox": bbox,
        "center": [round((w + e) / 2, 6), round((s + n) / 2, 6)],
        "polygon": bbox_polygon(bbox),  # la red se recorta por bbox: ese es el borde real de lo simulado
    }
    api_dir.mkdir(parents=True, exist_ok=True)
    (api_dir / "zone.json").write_text(json.dumps(zone, ensure_ascii=False, indent=2))
    (api_dir / "map.json").write_text(json.dumps({"type": "FeatureCollection", "features": features}, ensure_ascii=False))
    (api_dir / "traffic_lights.json").write_text(json.dumps(traffic_lights, ensure_ascii=False, indent=2))
    edges = sum(1 for f in features if f["properties"]["kind"] == "edge")
    return edges, len(traffic_lights)


# ---------- 6: validación ----------


def validate(sumo_root: Path, zone_id: str, duration: int) -> None:
    from app.engine.base import SimulationSpec
    from app.engine.sumo import SumoEngine

    engine = SumoEngine(sumo_root, timeout_s=600, keep_outputs=True)
    t0 = time.monotonic()
    output = engine.run(
        SimulationSpec(scenario_id="build-check", zone_id=zone_id, interventions=[], duration_s=duration),
        on_progress=lambda p: print(f"\r  simulando... {p:.0%}", end="", flush=True),
    )
    print(f"\r  baseline simulado en {time.monotonic() - t0:.1f}s reales ({duration}s simulados)")
    for m in output.metrics:
        print(f"    {m.label:38s} {m.value:>10g} {m.unit}")
    run_dirs = sorted((sumo_root / zone_id / "runs").glob("build-check-*"))
    stats = run_dirs[-1] / "stats.xml" if run_dirs else None
    if stats and stats.exists():
        import xml.etree.ElementTree as ET

        root = ET.parse(stats).getroot()
        teleports = int(root.find("teleports").get("total"))
        loaded = int(root.find("vehicles").get("loaded"))
        pct = teleports / loaded * 100 if loaded else 0
        print(f"    teleports: {teleports} de {loaded} vehículos ({pct:.1f}%)")
        if pct > 3:
            print("  ⚠️  Muchos teleports: baja --cars-per-hour o achica el bbox.")
    for d in run_dirs:
        shutil.rmtree(d, ignore_errors=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--id", required=True, help="zone_id corto, sin espacios (ej: el-cortijo)")
    parser.add_argument("--name", required=True, help="Nombre legible de la zona")
    parser.add_argument("--bbox", required=True, help="oeste,sur,este,norte. Usar --bbox=... (los negativos confunden al parser)")
    parser.add_argument("--description", default=None)
    parser.add_argument("--duration", type=int, default=900, help="segundos de demanda/simulación")
    parser.add_argument("--cars-per-hour", type=int, default=4000)
    parser.add_argument("--buses-per-hour", type=int, default=60)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--redownload", action="store_true", help="volver a descargar OSM")
    parser.add_argument("--skip-validation", action="store_true")
    args = parser.parse_args()

    if not sumo_available():
        raise SystemExit("SUMO no está instalado. Ejecuta: uv sync --extra sumo")

    bbox = parse_bbox(args.bbox)
    km2 = area_km2(bbox)
    print(f"Zona '{args.id}': {km2:.2f} km²")
    if km2 > 4:
        print("  ⚠️  Zona grande: la simulación puede ser lenta. Recomendado: 1-2 km².")

    sumo_dir = ROOT / "sim-data" / "zones" / args.id
    api_dir = ROOT / "app" / "data" / "zones" / args.id
    sumo_dir.mkdir(parents=True, exist_ok=True)
    if args.redownload:
        (sumo_dir / "osm.osm.xml").unlink(missing_ok=True)

    print("1/6 Descargando OSM...")
    osm = download_osm(bbox, sumo_dir)
    print("2/6 Construyendo red SUMO...")
    net = build_network(osm, sumo_dir)
    print("3/6 Generando demanda sintética...")
    routes = build_demand(net, sumo_dir, args.duration, args.cars_per_hour, args.buses_per_hour, args.seed)
    print("4/6 Escribiendo osm.sumocfg...")
    write_sumocfg(sumo_dir, net, routes, args.duration)
    print("5/6 Exportando archivos de la API...")
    description = args.description or f"Zona generada desde OpenStreetMap (bbox {args.bbox})"
    edges, tls = export_zone(net, api_dir, args.id, args.name, description, bbox, args.cars_per_hour)
    print(f"  {edges} calles, {tls} semáforos -> {api_dir.relative_to(ROOT)}")
    if args.skip_validation:
        print("6/6 Validación omitida")
    else:
        print("6/6 Validando con una simulación baseline...")
        validate(ROOT / "sim-data" / "zones", args.id, args.duration)
    print(f"\n✅ Zona '{args.id}' lista. Reinicia la API: si usaba resultados viejos, borra data/app.db.")


if __name__ == "__main__":
    main()
