"""Mide el ruido de la simulación SUMO de una zona y deriva réplicas y umbrales de forma reproducible.

    uv run python scripts/measure_noise.py providencia-oriente [--seeds 12] [--workers 8]

Idea: una intervención "casi nula" (+1 s a la primera fase de un semáforo) no tiene efecto real
apreciable, pero en una red cargada SUMO es caótico y los resultados se mueven igual. Ese movimiento es
el ruido. Con él:

1. Réplicas: desviación estándar de la diferencia pareada por semilla (propuesto_s - baseline_s) de cada
   métrica → semiancho del IC 95% según el número de réplicas n (t de Student). Se elige el n más chico
   cuyo semiancho del tiempo de viaje sea ≤ 1% del baseline.
2. Falsos positivos: con ese n, cuántas métricas de los casos nulos salen "significativas" (debería ser ~5%).
3. Umbrales por calle: con ese n, distribución de |Δ congestión| por calle (≥30 vehículos) en los casos
   nulos. Umbral de "efecto por calle" ≈ percentil 95 y umbral de "efecto secundario" ≈ percentil 99,5,
   como mínimo los valores de criterio actuales (5 y 15 pts).
4. Contraste: el primer preset de la zona (debería salir claramente fuera del ruido).

Escribe docs/noise-study.md (resumen legible) y docs/noise-study.json (números).
"""

import argparse
import json
import statistics as st
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from math import sqrt
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.config import get_settings  # noqa: E402
from app.engine.base import SimulationSpec  # noqa: E402
from app.engine.sumo import SEED, SumoEngine, _average  # noqa: E402
from app.schemas import InterventionList  # noqa: E402
from app.services.comparison import (  # noqa: E402
    EDGE_THRESHOLD,
    MIN_EDGE_VEHICLES,
    SECONDARY_THRESHOLD,
    paired_ci,
    t975,
)
from app.zone import Zone  # noqa: E402

KEYS = ["avg_travel_time", "avg_waiting_time", "max_queue_length", "throughput", "pending_trips", "co2_total"]
TARGET_HALF_WIDTH_PCT = 1.0
N_NULL_TLS = 3


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("zone_id")
    parser.add_argument("--seeds", type=int, default=12, help="semillas por escenario en el estudio")
    parser.add_argument("--workers", type=int, default=8, help="procesos SUMO en paralelo")
    args = parser.parse_args()

    s = get_settings()
    zone_dir = ROOT / "app" / "data" / "zones" / args.zone_id
    zone = Zone(zone_dir)
    engine = SumoEngine(ROOT / "sim-data" / "zones", timeout_s=1200, warmup_s=s.sim_warmup_s, cooldown_s=s.sim_cooldown_s)
    seeds = [SEED + i for i in range(args.seeds)]

    # Semáforos con más vehículos controlados primero no es trivial sin correr: usamos los de más fases (cruces grandes).
    tls = sorted(json.loads((zone_dir / "traffic_lights.json").read_text()), key=lambda t: -len(t["phases"]))
    scenarios: dict[str, list[dict]] = {"baseline": []}
    for t in tls[:N_NULL_TLS]:
        p0 = t["phases"][0]
        scenarios[f"null:{t['name']}"] = [{"type": "TRAFFIC_LIGHT_TIMING", "params": {
            "tls_id": t["id"], "phase_durations": [{"index": 0, "duration_s": p0["duration_s"] + 1}]}}]  # fmt: skip
    presets = json.loads((zone_dir / "scenarios.json").read_text())
    presets = presets if isinstance(presets, list) else presets.get("scenarios", [])
    if presets:
        scenarios[f"contrast:{presets[0]['name']}"] = presets[0]["interventions"]

    jobs = [(name, seed) for name in scenarios for seed in seeds]
    print(f"{len(jobs)} simulaciones ({len(scenarios)} escenarios × {len(seeds)} semillas), {args.workers} en paralelo...")
    started = time.monotonic()

    def run(job):
        name, seed = job
        spec = SimulationSpec(scenario_id=f"noise-{abs(hash(name)) % 10**6}", zone_id=args.zone_id,
                              interventions=InterventionList.validate_python(scenarios[name]), duration_s=s.sim_duration_s)  # fmt: skip
        out = engine._run_once(spec, seed, lambda p: None)
        print(f"  {name[:50]:<50} seed={seed} ok")
        return job, out

    with ThreadPoolExecutor(args.workers) as pool:
        results = dict(pool.map(run, jobs))
    elapsed = time.monotonic() - started
    per_sim = elapsed * args.workers / len(jobs)

    base_vals = {seed: {m.key: m.value for m in results[("baseline", seed)].metrics} for seed in seeds}
    report: dict = {"zone_id": args.zone_id, "seeds": len(seeds), "window": engine.window(
        SimulationSpec("x", args.zone_id, [], s.sim_duration_s)), "seconds_per_simulation": round(per_sim, 1),
        "baseline": {k: round(st.mean(v[k] for v in base_vals.values()), 1) for k in KEYS}, "scenarios": {}}  # fmt: skip

    # 1. SD de la diferencia pareada y semiancho del IC según n (casos nulos juntos)
    sd_by_key: dict[str, float] = {}
    for k in KEYS:
        sds = []
        for name in scenarios:
            if name.startswith("null:"):
                diffs = [results[(name, sd)].metrics[_idx(results[(name, sd)], k)].value - base_vals[sd][k] for sd in seeds]
                sds.append(st.stdev(diffs))
        sd_by_key[k] = sqrt(st.mean(x * x for x in sds))  # SD combinada
    tt_base = report["baseline"]["avg_travel_time"]
    half = {n: {k: round(t975(n - 1) * sd_by_key[k] / sqrt(n), 2) for k in KEYS} for n in range(2, 21)}
    target = TARGET_HALF_WIDTH_PCT / 100 * tt_base
    reached = next((n for n in range(2, 21) if half[n]["avg_travel_time"] <= target), None)
    # Lo que se usa en producción (APP_SIM_REPLICATIONS) es una decisión de costo/precisión: ver docs/faq.md §5.
    chosen = min(s.sim_replications, len(seeds))
    report["paired_sd"] = {k: round(v, 2) for k, v in sd_by_key.items()}
    report["half_width_by_n"] = {n: half[n] for n in (3, 5, 8, 10, 12, 15, 20)}
    report["chosen_replications"] = chosen
    report["replications_for_target"] = reached
    report["target"] = f"semiancho IC 95% del tiempo de viaje ≤ {TARGET_HALF_WIDTH_PCT:g}% del baseline ({target:.1f} s)"

    # 2 y 3. Con n = chosen: falsos positivos y ruido por calle
    use = seeds[:chosen]
    base_avg = _average([results[("baseline", sd)] for sd in use])
    base_edges = {e.edge_id: e for e in base_avg.edge_metrics}
    null_deltas: list[float] = []
    fp = total = 0
    for name in scenarios:
        outs = [results[(name, sd)] for sd in use]
        avg = _average(outs)
        info: dict = {"metrics": {}}
        for k in KEYS:
            diffs = [o.metrics[_idx(o, k)].value - base_vals[sd][k] for o, sd in zip(outs, use)]
            low, high, sig = paired_ci(diffs)
            info["metrics"][k] = {"delta": round(st.mean(diffs), 1), "ci95": [low, high], "significant": sig}
            if name.startswith("null:"):
                total += 1
                fp += bool(sig)
        deltas = []
        for e in avg.edge_metrics:
            b = base_edges.get(e.edge_id)
            if b and e.edge_id in zone.edges and max(b.vehicles, e.vehicles) >= MIN_EDGE_VEHICLES:
                deltas.append(e.congestion - b.congestion)
        info["edges_over_edge_threshold"] = sum(abs(d) >= EDGE_THRESHOLD for d in deltas)
        info["edges_worse_over_secondary"] = sum(d >= SECONDARY_THRESHOLD for d in deltas)
        if name.startswith("null:"):
            null_deltas += [abs(d) for d in deltas]
        report["scenarios"][name] = info
    null_deltas.sort()
    p95, p995 = _pct(null_deltas, 95), _pct(null_deltas, 99.5)
    per_case = len(null_deltas) / max(1, sum(n.startswith("null:") for n in scenarios))
    report["false_positive_rate"] = round(fp / total, 3) if total else None
    report["edge_noise"] = {"edges": len(null_deltas), "edges_per_case": round(per_case), "p95": round(p95, 3),
                            "p99_5": round(p995, 3), "max": round(null_deltas[-1], 3) if null_deltas else None}  # fmt: skip
    # Umbral de calle = p99,5: un caso nulo muestra ~0,5% de sus calles (≈1) como "afectadas". Con p95 serían ~5%.
    report["suggested"] = {
        "EDGE_THRESHOLD": round(max(0.05, p995), 2),
        "SECONDARY_THRESHOLD": round(max(0.15, p995), 2),
    }

    out_json = ROOT / "docs" / "noise-study.json"
    out_json.write_text(json.dumps(report, ensure_ascii=False, indent=2))
    (ROOT / "docs" / "noise-study.md").write_text(_markdown(report))
    print(json.dumps({k: report[k] for k in ("chosen_replications", "false_positive_rate", "edge_noise", "suggested",
                                             "seconds_per_simulation")}, indent=2))  # fmt: skip
    print(f"Escrito {out_json.relative_to(ROOT)} y docs/noise-study.md en {elapsed:.0f}s")


def _idx(out, key: str) -> int:
    return next(i for i, m in enumerate(out.metrics) if m.key == key)


def _pct(xs: list[float], p: float) -> float:
    if not xs:
        return 0.0
    return xs[min(len(xs) - 1, int(round(p / 100 * (len(xs) - 1))))]


def _markdown(r: dict) -> str:
    w = r["window"]
    lines = [
        f"# Estudio de ruido: {r['zone_id']}",
        "",
        "Generado por `scripts/measure_noise.py`. No editar a mano: volver a correr si cambia la red, la demanda o la ventana.",
        "",
        f"- Ventana: {w['warmup_s'] // 60} min de calentamiento + {w['measure_s'] // 60} min medidos + {w['cooldown_s'] // 60} min de margen.",
        f"- {r['seeds']} semillas por escenario; ~{r['seconds_per_simulation']} s por simulación.",
        f"- Casos nulos: +1 s a la primera fase de {N_NULL_TLS} semáforos grandes (sin efecto real esperable).",
        "",
        "## 1. Réplicas",
        "",
        f"Desviación estándar de la diferencia pareada por semilla (casos nulos): "
        + ", ".join(f"`{k}` {v}" for k, v in r["paired_sd"].items()) + ".",
        "",
        "| Réplicas | Semiancho IC 95% tiempo de viaje (s) | Demora (s) | Viajes terminados (veh) |",
        "|---|---|---|---|",
    ]
    for n, h in r["half_width_by_n"].items():
        lines.append(f"| {n} | ±{h['avg_travel_time']} | ±{h['avg_waiting_time']} | ±{h['throughput']} |")
    lines += [
        "",
        f"Objetivo de referencia: {r['target']} → "
        + (f"se alcanza con {r['replications_for_target']} réplicas." if r["replications_for_target"]
           else "no se alcanza ni con 20 réplicas.")
        + f" En producción se usan **{r['chosen_replications']}** (`APP_SIM_REPLICATIONS`), por costo de cómputo: "
        f"cambios menores que el semiancho de esa fila no se distinguen del ruido y la API los marca así. "
        f"Baseline: tiempo de viaje {r['baseline']['avg_travel_time']} s.",
        "",
        "## 2. Falsos positivos",
        "",
        f"Con {r['chosen_replications']} réplicas, fracción de métricas de los casos nulos que salen \"significativas\": "
        f"**{r['false_positive_rate']:.0%}** (lo esperable con IC 95% es ~5%; son pocas pruebas y `throughput` y "
        f"`pending_trips` son complementarias, así que no son independientes). Un +1 s en un cruce grande puede "
        f"tener además un efecto real pequeño.",
        "",
        "## 3. Ruido por calle",
        "",
        f"|Δ congestión| en casos nulos ({r['edge_noise']['edges']} calle-casos con ≥{MIN_EDGE_VEHICLES} vehículos, "
        f"~{r['edge_noise']['edges_per_case']} por caso): "
        f"p95 = {r['edge_noise']['p95']}, p99,5 = {r['edge_noise']['p99_5']}, máx = {r['edge_noise']['max']}.",
        "",
        f"Umbrales sugeridos: efecto por calle ≥ {r['suggested']['EDGE_THRESHOLD']} "
        f"y efecto secundario ≥ {r['suggested']['SECONDARY_THRESHOLD']} (p99,5 del ruido; umbrales en uso: "
        f"{EDGE_THRESHOLD} y {SECONDARY_THRESHOLD}). La tabla de abajo cuenta calles con los umbrales en uso.",
        "",
        "## 4. Detalle por escenario",
        "",
        "| Escenario | Δ tiempo de viaje (IC 95%) | ¿Distinguible? | Calles ≥ umbral | Calles que empeoran ≥ secundario |",
        "|---|---|---|---|---|",
    ]
    for name, info in r["scenarios"].items():
        if name == "baseline":
            continue
        tt = info["metrics"]["avg_travel_time"]
        lines.append(
            f"| {name} | {tt['delta']:+} s [{tt['ci95'][0]}, {tt['ci95'][1]}] | {'sí' if tt['significant'] else 'no'} "
            f"| {info['edges_over_edge_threshold']} | {info['edges_worse_over_secondary']} |"
        )
    return "\n".join(lines) + "\n"


if __name__ == "__main__":
    main()
