"""Construye la red de Santiago urbano (una vez, ~30-60 min). Salida: sim-data/city/ (no se versiona).

    uv run python scripts/build_city.py [--bbox=-70.85,-33.65,-70.45,-33.30] [--skip-download] [--force]

Etapas (cada una se salta si su salida está al día; --force las rehace; --skip-download no toca la red):
  1. OSM: extracto Geofabrik de Chile (osm/chile.osm.pbf) -> osmium recorta el bbox y deja solo vías para autos
     (mismos `highway` que build_zone.py) + restricciones de giro      -> osm/city.osm.xml
     Decisión: Geofabrik + osmium y no Overpass. Overpass respondió 502 «at capacity» en las pruebas, las teselas
     de una ciudad entera son pesadas para un servicio compartido y los límites comunales necesitan relaciones
     completas. El extracto es una descarga única (~350 MB), reproducible y fechada.
  2. Comunas (admin_level=8) del extracto                               -> comunas.geojson
  3. SECTRA: capa completa de ArcGIS, paginada                          -> sectra_flows.geojson
  4. netconvert con las mismas opciones que build_zone.py               -> city.net.xml.gz
  5. Índice de calles (comuna por punto en polígono del centro del edge) -> streets.jsonl
  6. Resumen                                                            -> city.json

Requiere: SUMO (uv sync --extra sumo) y osmium-tool (brew install osmium-tool / apt install osmium-tool).
Datos: © colaboradores de OpenStreetMap (ODbL); flujos SECTRA vía Observatorio de Ciudades UC (CC BY-NC 4.0).
"""

import argparse
import json
import shutil
import subprocess
import sys
import time
from datetime import UTC, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.engine.sumo_tools import binary, sumo_available  # noqa: E402
from app.zonebuild.netio import BUS_LANE_MIN_LANES, PolygonIndex, iter_edges, read_location  # noqa: E402
from app.zonebuild.sectra import fetch_sectra  # noqa: E402

CITY_VERSION = 1
DEFAULT_BBOX = "-70.85,-33.65,-70.45,-33.30"  # Gran Santiago urbano (+ Puente Alto y San Bernardo)
GEOFABRIK = "https://download.geofabrik.de/south-america/chile-latest.osm.pbf"
HIGHWAYS = ("motorway,motorway_link,trunk,trunk_link,primary,primary_link,secondary,secondary_link,"
            "tertiary,tertiary_link,unclassified,residential,living_street")  # fmt: skip


def say(msg: str) -> None:
    print(msg, flush=True)


def run(cmd: list, **kw) -> subprocess.CompletedProcess:
    say("  $ " + " ".join(str(c) for c in cmd)[:220])
    return subprocess.run([str(c) for c in cmd], check=True, **kw)


def fresh(out: Path, *inputs: Path) -> bool:
    return out.exists() and all(out.stat().st_mtime >= i.stat().st_mtime for i in inputs if i.exists())


def need_osmium() -> str:
    exe = shutil.which("osmium")
    if not exe:
        raise SystemExit("Falta osmium-tool: brew install osmium-tool (o apt install osmium-tool)")
    return exe


class Stage:
    """Mide el tiempo de cada etapa."""

    times: dict[str, float] = {}

    def __init__(self, label: str):
        self.label = label

    def __enter__(self):
        say(f"\n== {self.label}")
        self.t0 = time.monotonic()

    def __exit__(self, *exc):
        Stage.times[self.label] = round(time.monotonic() - self.t0, 1)
        say(f"   ({Stage.times[self.label]:.0f} s)")


def stage_osm(city: Path, bbox: str, skip_download: bool, refresh: bool, force: bool) -> Path:
    osm = city / "osm"
    osm.mkdir(parents=True, exist_ok=True)
    pbf = osm / "chile.osm.pbf"
    if refresh:
        pbf.unlink(missing_ok=True)
    if not pbf.exists():
        if skip_download:
            raise SystemExit(f"--skip-download: falta {pbf}")
        with Stage("Descarga extracto Chile (Geofabrik)"):
            run(["curl", "-L", "--fail", "-C", "-", "-o", osm / "chile.osm.pbf.part", GEOFABRIK])
            (osm / "chile.osm.pbf.part").rename(pbf)
    xml = osm / "city.osm.xml"
    if not force and fresh(xml, pbf):
        say(f"\n== OSM: reutilizando {xml.name}")
        return pbf
    need_osmium()
    with Stage("OSM: recorte del bbox y filtro de vías para autos"):
        box = osm / "bbox.osm.pbf"
        run(["osmium", "extract", "-b", bbox, "-s", "complete_ways", "--overwrite", pbf, "-o", box])
        roads = osm / "roads.osm.pbf"
        run(["osmium", "tags-filter", "--overwrite", box, f"w/highway={HIGHWAYS}", "r/type=restriction",
             "-o", roads])  # fmt: skip
        run(["osmium", "cat", "--overwrite", roads, "-o", xml])
        box.unlink(missing_ok=True)
        roads.unlink(missing_ok=True)
    return pbf


def osm_date(pbf: Path) -> str | None:
    try:
        out = subprocess.run(["osmium", "fileinfo", "-g", "header.option.timestamp", pbf], capture_output=True, text=True)
        txt = out.stdout.strip()
        if not txt:
            out = subprocess.run(["osmium", "fileinfo", "-g", "header.option.osmosis_replication_timestamp", pbf],
                                 capture_output=True, text=True)  # fmt: skip
            txt = out.stdout.strip()
        return txt or None
    except Exception:
        return None


def stage_comunas(city: Path, pbf: Path, bbox: list[float], force: bool) -> Path:
    out = city / "comunas.geojson"
    if not force and fresh(out, pbf):
        say(f"\n== Comunas: reutilizando {out.name}")
        return out
    need_osmium()
    with Stage("Comunas (admin_level=8)"):
        tmp = city / "osm" / "admin.osm.pbf"
        raw = city / "osm" / "admin.geojson"
        run(["osmium", "tags-filter", "--overwrite", pbf, "r/admin_level=8", "-o", tmp])
        run(["osmium", "export", "--overwrite", "--geometry-types=polygon", tmp, "-f", "geojson", "-o", raw])
        w, s, e, n = bbox
        feats = []
        for f in json.loads(raw.read_text())["features"]:
            p = f["properties"]
            if p.get("boundary") != "administrative" or not p.get("name") or f["geometry"]["type"] not in ("Polygon", "MultiPolygon"):
                continue
            polys = f["geometry"]["coordinates"] if f["geometry"]["type"] == "MultiPolygon" else [f["geometry"]["coordinates"]]
            xs = [pt[0] for poly in polys for pt in poly[0]]
            ys = [pt[1] for poly in polys for pt in poly[0]]
            if max(xs) < w or min(xs) > e or max(ys) < s or min(ys) > n:
                continue  # no toca el bbox de la ciudad

            def r(c):
                return [[round(x, 5), round(y, 5)] for x, y in c]

            geom = {"type": "MultiPolygon", "coordinates": [[r(ring) for ring in poly] for poly in polys]}
            feats.append({"type": "Feature", "geometry": geom, "properties": {"name": p["name"], "osm_id": p.get("@id")}})
        out.write_text(json.dumps({"type": "FeatureCollection", "features": feats}, ensure_ascii=False))
        for f in (tmp, raw):
            f.unlink(missing_ok=True)
        say(f"   {len(feats)} comunas")
    return out


def stage_sectra(city: Path, skip_download: bool, refresh: bool) -> Path:
    out = city / "sectra_flows.geojson"
    if out.exists() and not refresh:
        say(f"\n== SECTRA: reutilizando {out.name}")
        return out
    if skip_download:
        raise SystemExit(f"--skip-download: falta {out}")
    with Stage("SECTRA (ArcGIS, Observatorio de Ciudades UC)"):
        data = fetch_sectra(None, out, True, log=say)
        say(f"   {len(data['features'])} tramos")
    return out


def stage_net(city: Path, force: bool) -> Path:
    xml, net = city / "osm" / "city.osm.xml", city / "city.net.xml.gz"
    if not force and fresh(net, xml):
        say(f"\n== Red: reutilizando {net.name}")
        return net
    with Stage("netconvert (red SUMO de la ciudad)"):
        tmp = city / "city.tmp.net.xml.gz"
        cmd = [
            binary("netconvert"),
            "--osm-files", xml, "--output-file", tmp,
            "--geometry.remove", "--ramps.guess", "--roundabouts.guess",
            "--junctions.join", "--edges.join",
            "--tls.guess-signals", "--tls.discard-simple", "--tls.join",
            "--tls.default-type", "static",  # fases fijas: editables por la intervención de semáforo
            "--keep-edges.by-vclass", "passenger",
            "--remove-edges.isolated", "--keep-edges.components", "1",
            "--output.street-names", "--output.original-names",
            "--no-warnings",
        ]  # fmt: skip
        time_bin = shutil.which("time")
        if time_bin and sys.platform == "darwin":  # /usr/bin/time -l reporta el pico de RAM
            cmd = [time_bin, "-l", *cmd]
        res = run(cmd, stderr=subprocess.PIPE, text=True)
        for ln in (res.stderr or "").splitlines():
            if "maximum resident" in ln:
                say(f"   RAM pico netconvert: {int(ln.split()[0]) / 2**30:.1f} GiB")
        tmp.rename(net)
    return net


def stage_streets(city: Path, net: Path, force: bool) -> int:
    out, comunas = city / "streets.jsonl", city / "comunas.geojson"
    if not force and fresh(out, net, comunas):
        n = sum(1 for _ in out.open())
        say(f"\n== Calles: reutilizando {out.name} ({n})")
        return n
    import numpy as np

    with Stage("Índice de calles (streets.jsonl)"):
        geo = read_location(net)
        index = PolygonIndex(json.loads(comunas.read_text())["features"])
        edges = [e for e in iter_edges(net) if e["passenger"] and e["name"] and e["center_xy"]]
        centers = np.array([geo(*e["center_xy"]) for e in edges])
        names = index.assign(centers[:, 0], centers[:, 1])
        tmp = out.with_suffix(".tmp")
        with tmp.open("w") as f:
            for e, (lon, lat), comuna in zip(edges, centers, names):
                f.write(json.dumps({
                    "edge_id": e["id"], "name": e["name"], "comuna": comuna, "lanes": e["lanes"],
                    "speed_kmh": e["speed_kmh"], "highway": e["highway"],
                    "allows_bus_lane": e["lanes"] >= BUS_LANE_MIN_LANES,
                    "center": [round(float(lon), 6), round(float(lat), 6)], "length_m": e["length_m"],
                }, ensure_ascii=False) + "\n")  # fmt: skip
        tmp.rename(out)
        sin = sum(1 for c in names if c is None)
        say(f"   {len(edges)} calles con nombre; {sin} sin comuna (fuera de los polígonos)")
    return len(edges)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--bbox", default=DEFAULT_BBOX, help="oeste,sur,este,norte (usar --bbox=... con negativos)")
    ap.add_argument("--out", default=str(ROOT / "sim-data" / "city"))
    ap.add_argument("--skip-download", action="store_true", help="no usar la red: falla si falta algún archivo descargable")
    ap.add_argument("--refresh", action="store_true", help="volver a descargar Geofabrik y SECTRA")
    ap.add_argument("--force", action="store_true", help="rehacer todas las etapas derivadas")
    args = ap.parse_args()
    if not sumo_available():
        raise SystemExit("SUMO no está instalado. Ejecuta: uv sync --extra sumo")
    bbox = [float(x) for x in args.bbox.split(",")]
    city = Path(args.out)
    city.mkdir(parents=True, exist_ok=True)
    t0 = time.monotonic()

    pbf = stage_osm(city, args.bbox, args.skip_download, args.refresh, args.force)
    stage_comunas(city, pbf, bbox, args.force)
    stage_sectra(city, args.skip_download, args.refresh)
    net = stage_net(city, args.force)
    n_streets = stage_streets(city, net, args.force)

    n_edges = sum(1 for e in iter_edges(net) if e["passenger"])
    info = {
        "version": CITY_VERSION, "bbox": bbox, "built_at": datetime.now(UTC).isoformat(timespec="seconds"),
        "osm_date": osm_date(pbf), "edges": n_edges, "named_edges": n_streets,
        "stage_seconds": Stage.times,
    }  # fmt: skip
    (city / "city.json").write_text(json.dumps(info, ensure_ascii=False, indent=2))
    say(f"\nListo en {time.monotonic() - t0:.0f} s: {n_edges} edges ({n_streets} con nombre) -> {city}")


if __name__ == "__main__":
    main()
