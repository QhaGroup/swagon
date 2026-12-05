"""Prueba rápida de una zona: corre baseline + 4 intervenciones típicas sobre sus calles principales
y muestra la comparación como la vería el usuario.

    uv run python scripts/try_zone.py providencia-oriente

Usa la API real (en memoria, DB temporal) con el engine "auto".
"""

import json
import logging
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from fastapi.testclient import TestClient  # noqa: E402

from app.config import Settings  # noqa: E402
from app.main import create_app  # noqa: E402

API = "/api/v1"
SHOWN = ("avg_travel_time", "avg_waiting_time", "max_queue_length", "pending_trips", "co2_total")


def pick_targets(zone_dir: Path) -> tuple[dict, dict]:
    """Avenida con más pistas y el semáforo de 4 fases sobre ella."""
    features = json.loads((zone_dir / "map.json").read_text())["features"]
    edges = [f["properties"] for f in features if f["properties"]["kind"] == "edge" and f["properties"]["name"]]
    main = max(edges, key=lambda e: (e["lanes"], e["speed_kmh"]))
    tls_all = json.loads((zone_dir / "traffic_lights.json").read_text())
    tls = next(
        (t for t in tls_all if len(t["phases"]) == 4 and main["name"] in (t["name"] or "")),
        next((t for t in tls_all if len(t["phases"]) == 4), None),
    )
    return main, tls


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    zone_id = sys.argv[1]
    logging.disable(logging.INFO)
    main_edge, tls = pick_targets(ROOT / "app" / "data" / "zones" / zone_id)
    same_name = [main_edge["id"]]

    tests = {
        f"Cerrar pista 0 en {main_edge['name']}": [
            {"type": "LANE_CLOSURE", "params": {"edge_id": main_edge["id"], "lane_index": 0}}
        ],
        f"Pista bus en {main_edge['name']}": [
            {"type": "BUS_LANE", "params": {"edge_id": main_edge["id"], "lane_index": 0}}
        ],
        f"30 km/h en {main_edge['name']}": [
            {"type": "SPEED_LIMIT", "params": {"edge_ids": same_name, "speed_kmh": 30}}
        ],
    }
    if tls:
        g0, g2 = tls["phases"][0]["duration_s"], tls["phases"][2]["duration_s"]
        shift = min(15, g2 - 10)
        tests[f"Semáforo {tls['name']}: +{shift:g}s a fase 0"] = [
            {
                "type": "TRAFFIC_LIGHT_TIMING",
                "params": {
                    "tls_id": tls["id"],
                    "phase_durations": [{"index": 0, "duration_s": g0 + shift}, {"index": 2, "duration_s": g2 - shift}],
                },
            }
        ]

    with tempfile.TemporaryDirectory() as tmp:
        settings = Settings(database_url=f"sqlite:///{tmp}/try.db", fake_engine_delay_s=0)
        with TestClient(create_app(settings)) as c:

            def wait(run_id: str) -> dict:
                while True:
                    run = c.get(f"{API}/runs/{run_id}").json()
                    if run["status"] in ("DONE", "FAILED"):
                        return run
                    time.sleep(0.2)

            baseline = c.get(f"{API}/scenarios/baseline-{zone_id}").json()
            if "error" in baseline:
                raise SystemExit(f"Zona {zone_id} no existe")
            wait(baseline["latest_run"]["id"])

            for name, ivs in tests.items():
                scenario = c.post(f"{API}/scenarios", json={"zone_id": zone_id, "name": name, "interventions": ivs}).json()
                t0 = time.time()
                run = wait(c.post(f"{API}/scenarios/{scenario['id']}/runs").json()["id"])
                if run["status"] != "DONE":
                    print(f"\n== {name}: FAILED {run['error']}")
                    continue
                cmp = c.get(f"{API}/scenarios/{scenario['id']}/comparison").json()
                sc = cmp["impact_score"]
                print(
                    f"\n== {name}  ({time.time() - t0:.1f}s)\n"
                    f"   Impact Score {sc['score']} {'★' * sc['stars']}{'☆' * (5 - sc['stars'])} · "
                    f"complejidad {sc['complexity']} · riesgo {sc['risk']} · {len(cmp['edge_impacts'])} calles afectadas"
                )
                for m in cmp["metrics"]:
                    if m["key"] in SHOWN:
                        pct = f"{m['delta_pct']:+.1f}%" if m["delta_pct"] is not None else "—"
                        mark = "✓" if m["improved"] else ("✗" if m["delta"] else " ")
                        print(f"   {mark} {m['label']:36s} {m['baseline']:>8g} → {m['proposed']:>8g} {m['unit']:4s} ({pct})")
                for line in sc["rationale"]:
                    print(f"   · {line}")


if __name__ == "__main__":
    main()
