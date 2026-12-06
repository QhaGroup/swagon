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


def friendly_name(iv: dict, zone: Zone) -> str:
    """«Cerrar una pista en X», «Pista exclusiva bus en X», «Más verde para X en Y / Z»."""
    p = iv["params"]
    if iv["type"] in ("LANE_CLOSURE", "BUS_LANE"):
        street = zone.edge_label(p["edge_id"])
        return f"Cerrar una pista en {street}" if iv["type"] == "LANE_CLOSURE" else f"Pista exclusiva bus en {street}"
    tls = zone.traffic_lights.get(p["tls_id"])
    phases = tls.phases if tls else []
    old = {i: ph.duration_s for i, ph in enumerate(phases)}
    up = max(p["phase_durations"], key=lambda d: d["duration_s"] - old.get(d["index"], d["duration_s"]))
    desc = (phases[up["index"]].description if up["index"] < len(phases) else None) or ""
    street = re.sub(r"^Verde\s+(para\s+)?", "", desc).split(",")[0].strip() or "una calle"
    others = [x.strip() for x in zone.tls_label(p["tls_id"]).split("/") if x.strip() and x.strip() != street]
    where = f"en el cruce con {others[0]}" if others else f"en {zone.tls_label(p['tls_id'])}"
    return f"Más verde para {street} {where}"



def preset_slug(role: str, name: str) -> str:
    short = re.sub(r"^(Cerrar una pista en|Pista exclusiva bus en|Más verde para) ", "", name).replace(" en el cruce con ", " ")
    return f"{role}-{slugify(short)}"[:60].rstrip("-")


def rename_presets(zone: Zone, presets: list[dict]) -> list[dict]:
    """Recalcula nombre y slug legibles de presets ya escritos (rol = prefijo del slug)."""
    roles = ("mala-idea", "alternativa", "trade-off", "pista-bus")
    for p in presets:
        role = next((r for r in roles if p["slug"].startswith(r)), p["slug"].split("-")[0])
        p["name"] = friendly_name(p["interventions"][0], zone)
        p["slug"] = preset_slug(role, p["name"])
    return presets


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
        # Sin cifras: el score oficial lo calcula la API con todas las réplicas y puede diferir de esta búsqueda.
        s = r["score"]
        side = "empeora calles no intervenidas" if s.worsened_edges else "sin efectos secundarios relevantes en la búsqueda"
        return {
            "mala-idea": f"Parece una medida acotada, pero el tráfico desviado congestiona calles vecinas ({side}). Caso de la mala idea del guion de demo.",
            "alternativa": f"Ajuste de semáforo con el mejor resultado de la búsqueda ({side}). Alternativa a evaluar.",
            "trade-off": "Alivia una calle pero traslada la congestión a otras. Trade-off: mira el mapa, no solo el número.",
            "pista-bus": "Pista exclusiva bus. Con la demanda SECTRA hay pocos buses para mostrar beneficio.",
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
            "slug": preset_slug(role, friendly_name(r["raw"][0], zone)),
            "name": friendly_name(r["raw"][0], zone),
            "description": describe(role, r),
            "interventions": r["raw"],
        })  # fmt: skip

    if args.write:
        target = ROOT / "app" / "data" / "zones" / zone.id / "scenarios.json"
        target.write_text(json.dumps(presets, ensure_ascii=False, indent=2))
        print(f"\n✅ {len(presets)} presets escritos en {target.relative_to(ROOT)}. Reinicia la API para simularlos.")


if __name__ == "__main__":
    main()
