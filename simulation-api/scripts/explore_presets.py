"""Explora intervenciones candidatas en una zona y propone los escenarios del guion de demo.

    uv run python scripts/explore_presets.py providencia-oriente            # solo muestra el ranking
    uv run python scripts/explore_presets.py providencia-oriente --write    # escribe scenarios.json

Candidatos (sobre las calles con más tráfico del baseline):
  - semáforos de 4 fases: ±15 s y ±25 s de verde entre las fases 0 y 2
  - cierre de la pista derecha en calles de 2-3 pistas
  - pista bus en avenidas de 3+ pistas

Elige 4 escenarios que cuentan la historia del brief:
  1. "mala idea":   el cierre con peor Impact Score (efectos secundarios)
  2. "alternativa": el ajuste de semáforo con mejor Impact Score y riesgo no alto
  3. "trade-off":   semáforo que alivia una calle pero castiga otra (riesgo alto)
  4. "pista bus":   la pista bus con mejor score
Volver a correr si cambia la red o la demanda de la zona (por ejemplo tras calibrar con SECTRA).
"""

import argparse
import json
import re
import sys
import time
import unicodedata
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.engine.base import SimulationSpec  # noqa: E402
from app.engine.sumo import SumoEngine  # noqa: E402
from app.schemas import ComparisonMetric, InterventionList  # noqa: E402
from app.services.comparison import _compare_edges, _compare_metrics, _impact_score, _intervened_edges  # noqa: E402
from app.services.scenarios import summarize  # noqa: E402
from app.zone import Zone  # noqa: E402

TOP_EDGES = 15
TOP_TLS = 12
SHIFTS_S = (15, 25)


def slugify(text: str) -> str:
    text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", "-", text).strip("-")[:50]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("zone_id")
    parser.add_argument("--duration", type=int, default=None, help="ventana de medición (por defecto APP_SIM_DURATION_S)")
    parser.add_argument("--workers", type=int, default=2, help="candidatos en paralelo (cada uno lanza N réplicas)")
    parser.add_argument("--replications", type=int, default=5, help="semillas por simulación (más = menos ruido)")
    parser.add_argument("--top-edges", type=int, default=TOP_EDGES, help="calles más cargadas a probar con cierre de pista")
    parser.add_argument("--top-bus", type=int, default=5, help="calles a probar con pista bus")
    parser.add_argument("--top-tls", type=int, default=TOP_TLS, help="semáforos de 4 fases más cargados a probar")
    parser.add_argument("--shifts", default=",".join(map(str, SHIFTS_S)), help="segundos de verde a mover entre fases 0 y 2")
    parser.add_argument("--write", action="store_true", help="escribir app/data/zones/<id>/scenarios.json")
    args = parser.parse_args()

    zone = Zone(ROOT / "app" / "data" / "zones" / args.zone_id)
    from app.config import get_settings

    settings = get_settings()
    args.duration = args.duration or settings.sim_duration_s
    engine = SumoEngine(ROOT / "sim-data" / "zones", timeout_s=1200, replications=args.replications,
                        warmup_s=settings.sim_warmup_s, cooldown_s=settings.sim_cooldown_s)  # fmt: skip

    def simulate(interventions: list[dict]):
        ivs = InterventionList.validate_python(interventions)
        return engine.run(
            SimulationSpec(scenario_id="explore", zone_id=zone.id, interventions=ivs, duration_s=args.duration),
            on_progress=lambda p: None,
        )

    shifts = [int(x) for x in args.shifts.split(",")]
    t0 = time.monotonic()
    base = simulate([])
    volume = {e.edge_id: e.vehicles for e in base.edge_metrics}

    # ---------- candidatos ----------
    # Autopistas (en Santiago, varias en túnel) no son intervenciones municipales: fuera de los candidatos.
    named = [e for e in zone.edges.values() if e.get("name") and not e["name"].lower().startswith("autopista") and e.get("speed_kmh", 0) < 80]
    busy = sorted(named, key=lambda e: -volume.get(e["id"], 0))
    candidates: list[tuple[str, list[dict]]] = []

    for e in [e for e in busy if 2 <= e["lanes"] <= 3][:args.top_edges]:
        candidates.append(("closure", [{"type": "LANE_CLOSURE", "params": {"edge_id": e["id"], "lane_index": 0}}]))
    for e in [e for e in busy if e["lanes"] >= 3 and e.get("allows_bus_lane")][:args.top_bus]:
        candidates.append(("bus", [{"type": "BUS_LANE", "params": {"edge_id": e["id"], "lane_index": 0}}]))

    def tls_volume(t) -> int:
        return sum(volume.get(e, 0) for e in t.controlled_edges)

    four_phase = [t for t in zone.traffic_lights.values() if len(t.phases) == 4 and t.name and "/" in t.name]
    for t in sorted(four_phase, key=lambda t: -tls_volume(t))[:args.top_tls]:
        g0, g2 = t.phases[0].duration_s, t.phases[2].duration_s
        for sign, shift in [(sg, sh) for sh in shifts for sg in (1, -1)]:
            new0, new2 = g0 + sign * shift, g2 - sign * shift
            if min(new0, new2) < 10:
                continue
            candidates.append(("tls", [{"type": "TRAFFIC_LIGHT_TIMING", "params": {
                "tls_id": t.id, "phase_durations": [{"index": 0, "duration_s": new0}, {"index": 2, "duration_s": new2}],
            }}]))  # fmt: skip

    print(f"Baseline listo. Evaluando {len(candidates)} candidatos con {args.workers} simulaciones en paralelo...")

    def evaluate(item):
        kind, raw = item
        try:
            out = simulate(raw)
        except Exception as exc:  # un candidato que falla no detiene la exploración
            return None, f"{kind}: {exc}"
        ivs = InterventionList.validate_python(raw)
        b_seeds = {str(k): v for k, v in (base.replicate_metrics or {}).items()}
        p_seeds = {str(k): v for k, v in (out.replicate_metrics or {}).items()}
        metrics = _compare_metrics([m.model_dump() for m in base.metrics], [m.model_dump() for m in out.metrics],
                                   b_seeds, p_seeds)  # fmt: skip
        edges = _compare_edges(zone, base.edge_metrics, out.edge_metrics, _intervened_edges(ivs))
        score = _impact_score(metrics, edges, ivs, len(set(b_seeds) & set(p_seeds)))
        return {"kind": kind, "raw": raw, "summary": summarize(ivs[0], zone), "score": score, "metrics": metrics}, None

    with ThreadPoolExecutor(args.workers) as pool:
        results = list(pool.map(evaluate, candidates))
    evaluated = [r for r, _ in results if r]
    for _, err in results:
        if err:
            print("  ⚠️ ", err)
    print(f"Listo en {time.monotonic() - t0:.0f}s\n")

    def delta(r, key: str) -> str:
        m: ComparisonMetric | None = next((m for m in r["metrics"] if m.key == key), None)
        return f"{m.delta_pct:+.1f}%" if m and m.delta_pct is not None else "—"

    print(f"{'score':>5} {'★':5} {'riesgo':6} {'demora':>7} {'fila máx':>8} {'pend.':>7}  intervención")
    for r in sorted(evaluated, key=lambda r: -r["score"].score):
        s = r["score"]
        print(f"{s.score:>5} {'★' * s.stars:5} {s.risk:6} {delta(r, 'avg_waiting_time'):>7} "
              f"{delta(r, 'max_queue_length'):>8} {delta(r, 'pending_trips'):>7}  {r['summary']}")  # fmt: skip

    # ---------- selección del guion ----------
    def best(kind: str, key, reverse: bool = True, cond=lambda r: True):
        pool = [r for r in evaluated if r["kind"] == kind and cond(r)]
        return sorted(pool, key=key, reverse=reverse)[0] if pool else None

    picks = [
        ("mala-idea", "Mala idea", best("closure", lambda r: r["score"].score, reverse=False)),
        ("alternativa", "Alternativa recomendada", best("tls", lambda r: r["score"].score, cond=lambda r: r["score"].risk != "high")),
        ("trade-off", "Trade-off", best("tls", lambda r: r["score"].worsened_edges, cond=lambda r: r["score"].risk == "high")),
        ("pista-bus", "Prioridad bus", best("bus", lambda r: r["score"].score)),
    ]
    def describe(role: str, r) -> str:
        s = r["score"]
        side = f"empeora la congestión en {s.worsened_edges} calle(s) no intervenidas" if s.worsened_edges else "sin efectos secundarios relevantes"
        return {
            "mala-idea": f"Parece una medida acotada, pero obtiene {s.score}/100 y {side}. Caso de la mala idea del guion de demo.",
            "alternativa": f"Ajuste de semáforo que obtiene {s.score}/100 ({side}). Alternativa recomendada.",
            "trade-off": f"Alivia una calle pero traslada la congestión: {s.score}/100 y {side}. Trade-off: mira el mapa, no solo el número.",
            "pista-bus": f"Pista exclusiva bus: {s.score}/100 ({side}). Con la demanda SECTRA hay pocos buses para mostrar beneficio.",
        }[role]

    presets, used = [], set()
    print("\nGuion propuesto:")
    for role, label, r in picks:
        if r is None or r["summary"] in used:
            continue
        used.add(r["summary"])
        s = r["score"]
        print(f"  {label:24s} {s.score:>3} {'★' * s.stars:5} riesgo {s.risk:6} {r['summary']}")
        presets.append({
            "slug": f"{role}-{slugify(r['summary'])}"[:60],
            "name": r["summary"],
            "description": describe(role, r),
            "interventions": r["raw"],
        })  # fmt: skip

    if args.write:
        target = ROOT / "app" / "data" / "zones" / zone.id / "scenarios.json"
        target.write_text(json.dumps(presets, ensure_ascii=False, indent=2))
        print(f"\n✅ {len(presets)} presets escritos en {target.relative_to(ROOT)}. Reinicia la API para simularlos.")


if __name__ == "__main__":
    main()
