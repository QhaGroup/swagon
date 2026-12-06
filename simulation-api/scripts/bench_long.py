"""Costo de una simulación larga (3.600 s con demanda sostenida) sobre las zonas que dejó bench_zonebuild.py.

    uv run python scripts/bench_long.py /tmp/swagon-bench-alameda [--reps 1,8]

Repite la demanda de 900 s cuatro veces (depart + 900·k, ids nuevos) para modelar 3.600 s de demanda sostenida
y mide 1 réplica y N réplicas en paralelo. Escribe una copia `bL<lado>` de cada zona (no toca las originales).
"""

import argparse
import re
import shutil
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.engine.base import SimulationSpec  # noqa: E402
from app.engine.sumo import SumoEngine  # noqa: E402

VEH = re.compile(r'<vehicle id="([^"]+)"([^>]*?)depart="([\d.]+)"')


def stretch(src: Path, dst: Path, times: int = 4, period: int = 900) -> None:
    text = src.read_text()
    head, body = text[: text.index("<vehicle")], text[text.index("<vehicle") : text.rindex("</routes>")]
    vehicles = re.findall(r"<vehicle .*?</vehicle>", body, re.S)
    out = []
    for k in range(times):
        for v in vehicles:
            v = re.sub(r'id="([^"]+)"', lambda m: f'id="{m.group(1)}_{k}"', v, count=1)
            v = re.sub(r'depart="([\d.]+)"', lambda m: f'depart="{float(m.group(1)) + k * period:.2f}"', v, count=1)
            out.append(v)
    out.sort(key=lambda v: float(re.search(r'depart="([\d.]+)"', v).group(1)))
    dst.write_text(head + "\n".join(out) + "\n</routes>\n")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("root")
    ap.add_argument("--reps", default="1,8")
    ap.add_argument("--sides", default="1000,1500,2000,2500")
    args = ap.parse_args()
    root = Path(args.root)
    print("| lado (m) | " + " | ".join(f"3.600 s, {r} réplica(s) (s)" for r in args.reps.split(",")) + " |")
    print("|---|" + "---|" * len(args.reps.split(",")))
    for side in args.sides.split(","):
        src, dst = root / f"b{side}", root / f"bL{side}"
        shutil.rmtree(dst, ignore_errors=True)
        shutil.copytree(src, dst, ignore=shutil.ignore_patterns("runs"))
        for f in ("cars.rou.xml", "buses.rou.xml"):
            if (dst / f).exists():
                stretch(src / f, dst / f)
        cells = []
        for reps in (int(r) for r in args.reps.split(",")):
            engine = SumoEngine(root, timeout_s=3600, replications=reps)
            t0 = time.monotonic()
            engine.run(SimulationSpec(scenario_id="long", zone_id=f"bL{side}", interventions=[], duration_s=3600), lambda p: None)
            cells.append(f"{time.monotonic() - t0:.0f}")
        print(f"| {side} | " + " | ".join(cells) + " |", flush=True)


if __name__ == "__main__":
    main()
