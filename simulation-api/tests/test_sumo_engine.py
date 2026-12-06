"""Integración con SUMO real sobre una grilla sintética (sin internet). Se salta si SUMO no está instalado."""

import subprocess

import pytest

from app.engine.sumo_tools import binary, sumo_available, tool

pytestmark = pytest.mark.skipif(not sumo_available(), reason="SUMO no instalado (uv sync --extra sumo)")

DURATION = 600


@pytest.fixture(scope="module")
def grid_zone(tmp_path_factory):
    root = tmp_path_factory.mktemp("sumo")
    zone = root / "grid"
    zone.mkdir()
    subprocess.run(
        [binary("netgenerate"), "--grid", "--grid.number", "4", "--grid.length", "150",
         "--default.lanenumber", "2", "--tls.guess", "true", "--tls.default-type", "static",
         "-o", zone / "net.net.xml"],
        check=True, capture_output=True,
    )  # fmt: skip
    subprocess.run(
        tool("randomTrips.py") + ["-n", zone / "net.net.xml", "-o", zone / "trips.xml", "-r", zone / "cars.rou.xml",
                                  "-e", str(DURATION), "--insertion-rate", "3000", "--seed", "1", "--validate"],
        check=True, capture_output=True,
    )  # fmt: skip
    (zone / "osm.sumocfg").write_text(
        '<configuration><input><net-file value="net.net.xml"/><route-files value="cars.rou.xml"/></input></configuration>'
    )
    return root


def run(root, interventions, replications=1):
    from app.engine.base import SimulationSpec
    from app.engine.sumo import SumoEngine

    progress = []
    out = SumoEngine(root, replications=replications).run(
        SimulationSpec(scenario_id="t", zone_id="grid", interventions=interventions, duration_s=DURATION),
        on_progress=progress.append,
    )
    assert progress[-1] == 1
    assert not list((root / "grid" / "runs").glob("*/*.xml")), "outputs deben limpiarse"
    run.last_output = out
    return {m.key: m.value for m in out.metrics}, out.edge_metrics


def test_baseline_produces_all_metrics(grid_zone):
    metrics, edges = run(grid_zone, [])
    assert set(metrics) == {
        "avg_travel_time", "avg_waiting_time", "avg_speed", "avg_queue_length",
        "max_queue_length", "throughput", "pending_trips", "co2_total",
    }  # fmt: skip
    assert metrics["throughput"] > 50
    assert edges and all(0 <= e.congestion <= 1 for e in edges)


def test_interventions_change_results(grid_zone):
    from app.schemas import LaneClosureIntervention, SpeedLimitIntervention, TrafficLightTimingIntervention

    base, _ = run(grid_zone, [])
    central = ["B1C1", "C1B1", "B2C2", "C2B2", "B1B2", "B2B1", "C1C2", "C2C1"]
    closed, _ = run(grid_zone, [LaneClosureIntervention(params={"edge_id": e, "lane_index": 0}) for e in central])
    assert closed["avg_travel_time"] > base["avg_travel_time"]

    slow, _ = run(grid_zone, [SpeedLimitIntervention(params={"edge_ids": central, "speed_kmh": 15})])
    assert slow["avg_travel_time"] > base["avg_travel_time"]

    tls, _ = run(
        grid_zone,
        [TrafficLightTimingIntervention(params={"tls_id": "B1", "phase_durations": [{"index": 0, "duration_s": 80}]})],
    )
    assert tls != base


def test_deterministic(grid_zone):
    assert run(grid_zone, [])[0] == run(grid_zone, [])[0]


def test_replications_average_seeds_and_survive_consecutive_batches(grid_zone):
    """Varias semillas en paralelo, dos lotes seguidos (antes el 2º lote caía con SIGSEGV en macOS)."""
    single, _ = run(grid_zone, [])
    first, edges = run(grid_zone, [], replications=3)
    second, _ = run(grid_zone, [], replications=3)
    assert first == second  # promedio determinista
    assert first != single  # otras semillas => otro promedio
    assert edges and all(0 <= e.congestion <= 1 for e in edges)


def test_trip_records_per_seed(grid_zone):
    run(grid_zone, [], replications=3)
    trips = run.last_output.trips
    assert set(trips) == {42, 43, 44}
    dur, cls, origin = next(iter(trips[42].values()))
    assert dur > 0 and cls in ("c", "b") and origin.startswith(("A", "B", "C", "D")) and "_" not in origin
    assert trips[42].keys() != trips[43].keys() or trips[42] != trips[43]  # semillas distintas, registros propios


def test_measurement_window_and_replicates(grid_zone):
    """Calentamiento + ventana + margen: solo se miden viajes programados en la ventana, y hay métricas por réplica."""
    from app.engine.base import SimulationSpec
    from app.engine.sumo import SumoEngine

    engine = SumoEngine(grid_zone, replications=2, warmup_s=200, cooldown_s=200)
    out = engine.run(SimulationSpec(scenario_id="w", zone_id="grid", interventions=[], duration_s=200), lambda p: None)
    scheduled = engine.scheduled_departures(grid_zone / "grid" / "osm.sumocfg", (200, 400))
    metrics = {m.key: m.value for m in out.metrics}
    assert 0 < metrics["throughput"] <= scheduled
    assert metrics["throughput"] + metrics["pending_trips"] == scheduled  # cada viaje programado: terminó o quedó pendiente
    assert set(out.replicate_metrics) == {42, 43}
    assert out.window == {"warmup_s": 200, "measure_s": 200, "cooldown_s": 200}
    assert all(len(t) <= scheduled for t in out.trips.values())
