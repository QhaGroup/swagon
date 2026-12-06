"""Construye las zonas prioritarias (curated) a partir de la red ciudad y las deja en el layout versionado.

    uv run python scripts/build_curated_zones.py [id ...]      # sin ids: todas

Salida (igual que providencia-oriente):
  app/data/zones/<id>/   zone.json, map.json, traffic_lights.json   (scenarios.json: scripts/explore_presets.py)
  sim-data/zones/<id>/   net.net.xml.gz, cars/buses.rou.xml, osm.sumocfg, sectra_counts.xml, ...
Requiere sim-data/city (scripts/build_city.py). `providencia-oriente` NO se toca: sus IDs los usa el front.
"""

import argparse
import shutil
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.zonebuild import ZoneBuildSpec, build_zone, city_available  # noqa: E402
from app.zonebuild.builder import bbox_around  # noqa: E402

API_FILES = ("zone.json", "map.json", "traffic_lights.json")

# id -> (nombre, centro lon/lat, lado en m)
ZONES = {
    "centro-alameda": ("Alameda · Centro (Santa Lucía – La Moneda)", (-70.6495, -33.4420), 1800),
    "plaza-italia": ("Plaza Italia · Baquedano", (-70.6130, -33.4365), 1800),
    "las-condes-el-golf": ("Apoquindo · El Golf (Las Condes)", (-70.5890, -33.4150), 1800),
    "maipu-centro": ("Pajaritos · Plaza de Maipú", (-70.7575, -33.5105), 1800),
}  # fmt: skip


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("ids", nargs="*", help=f"zonas a construir (por defecto todas): {', '.join(ZONES)}")
    args = ap.parse_args()
    city = ROOT / "sim-data" / "city"
    if not city_available(city):
        raise SystemExit("Falta sim-data/city: ejecuta scripts/build_city.py")
    for zid in args.ids or ZONES:
        name, center, side = ZONES[zid]
        print(f"== {zid}: {name} ({side} m)")
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / zid
            res = build_zone(ZoneBuildSpec(zid, name, bbox_around(center, side), "curated"), city, out,
                             lambda p, s: print(f"   {p:4.0%} {s}"))  # fmt: skip
            api, sim = ROOT / "app" / "data" / "zones" / zid, ROOT / "sim-data" / "zones" / zid
            for d in (api, sim):
                d.mkdir(parents=True, exist_ok=True)
            for f in out.iterdir():
                dest = (api if f.name in API_FILES else sim) / f.name
                shutil.copy2(f, dest)
        print(f"   {res.edges} edges, {res.traffic_lights} semáforos, {res.stats['cars']} autos, {res.stats['total_s']} s")


if __name__ == "__main__":
    main()
