"""Benchmark del constructor de zonas: tiempo de construcción y de simulación según el tamaño.

    uv run python scripts/bench_zonebuild.py --center=-70.6495,-33.4420 --sides 1000,1500,2000,2500 [--out /tmp/bench]

Por cada lado construye una zona recortada de sim-data/city y corre el baseline con 1 réplica y con 3 en paralelo
(900 s simulados, semillas 42-44). Imprime una tabla markdown lista para docs/santiago.md.
"""

import argparse
import shutil
import sys
import time
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.engine.base import SimulationSpec  # noqa: E402
from app.engine.sumo import SumoEngine  # noqa: E402
from app.zonebuild import ZoneBuildSpec, build_zone  # noqa: E402
from app.zonebuild.builder import bbox_around  # noqa: E402


def run_stats(zone_root: Path) -> tuple[int, int]:
    """(vehículos cargados, teleports) de la última simulación (promedio de lo que haya dejado keep_outputs)."""
    loaded = tele = n = 0
    for f in (zone_root / "runs").glob("*/stats.xml"):
        r = ET.parse(f).getroot()
        loaded += int(r.find("vehicles").get("loaded"))
        tele += int(r.find("teleports").get("total"))
        n += 1
    return (loaded // max(n, 1), tele // max(n, 1))


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--center", required=True, help="lon,lat (usar --center=...)")
    ap.add_argument("--sides", default="1000,1500,2000,2500")
    ap.add_argument("--out", default="/tmp/swagon-bench")
    ap.add_argument("--duration", type=int, default=900)
    args = ap.parse_args()
    lon, lat = (float(x) for x in args.center.split(","))
    city, out = ROOT / "sim-data" / "city", Path(args.out)
    shutil.rmtree(out, ignore_errors=True)

    print("| lado (m) | km² | build (s) | recorte (s) | calibración (s) | edges | semáforos | autos | buses | "
          "run 1 réplica (s) | run 3 réplicas (s) | teleports/réplica | pendientes |")  # fmt: skip
    print("|---|---|---|---|---|---|---|---|---|---|---|---|---|")
    for side in (int(s) for s in args.sides.split(",")):
        zid = f"b{side}"
        t0 = time.monotonic()
        res = build_zone(ZoneBuildSpec(zid, "", bbox_around((lon, lat), side)), city, out / zid, lambda p, s: None)
        build_s = time.monotonic() - t0
        rows = []
        for reps in (1, 3):
            shutil.rmtree(out / zid / "runs", ignore_errors=True)
            engine = SumoEngine(out, timeout_s=1800, replications=reps, keep_outputs=True)
            t0 = time.monotonic()
            o = engine.run(SimulationSpec(scenario_id="bench", zone_id=zid, interventions=[], duration_s=args.duration),
                           lambda p: None)  # fmt: skip
            rows.append((time.monotonic() - t0, o, run_stats(out / zid)))
        pending = next(m.value for m in rows[1][1].metrics if m.key == "pending_trips")
        s = res.stats
        print(f"| {side} | {res.area_km2:.2f} | {build_s:.0f} | {s['cut_s']:.0f} | {s['calibrate_s']:.0f} | {res.edges} | "
              f"{res.traffic_lights} | {s['cars']} | {s['buses']} | {rows[0][0]:.0f} | {rows[1][0]:.0f} | "
              f"{rows[1][2][1]} | {pending:.0f} |", flush=True)  # fmt: skip


if __name__ == "__main__":
    main()
