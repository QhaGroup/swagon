"""Comparación pareada por viaje (sesgo de composición / paradoja de Simpson)."""

from app.schemas import ComparisonMetric
from app.services.comparison import _trip_analysis
from tests.test_api import API, BASELINE, LANE_CLOSURE, create, start_and_wait


def travel_metric(improved: bool) -> list[ComparisonMetric]:
    return [
        ComparisonMetric(
            key="avg_travel_time", label="Tiempo de viaje", unit="s", better="lower", baseline=200,
            proposed=190 if improved else 210, delta=-10 if improved else 10, delta_pct=-5, improved=improved,
        )  # fmt: skip
    ]


def rows(n, dur, cls="c", origin="a1", prefix="v"):
    return [(f"{prefix}{i}", dur, cls, origin) for i in range(n)]


def test_paired_lost_and_new(trip_zone, make_trips):
    base = make_trips(rows(100, 100) + [("lost", 300, "c", "a1")])
    prop = make_trips(rows(100, 100) + [("new", 50, "c", "a1")])
    t = _trip_analysis(trip_zone, base, prop, travel_metric(False))
    assert (t.paired_trips, t.lost_trips, t.new_trips) == (100, 1, 1)
    assert t.median_delta_s == 0 and t.share_worse == 0 and t.share_better == 0
    assert t.warnings == []  # 1/101 < 5%


def test_simpson_warning_when_average_improves_but_paired_trips_worsen(trip_zone, make_trips):
    # 100 viajes comparables empeoran 50%; los 40 más largos del baseline no terminan => el promedio "mejora"
    base = make_trips(rows(100, 100) + rows(40, 900, prefix="long"))
    prop = make_trips(rows(100, 150))
    t = _trip_analysis(trip_zone, base, prop, travel_metric(True))
    assert t.median_delta_s == 50 and t.median_delta_pct == 50
    assert t.share_worse == 1.0 and t.share_better == 0
    assert t.lost_trips == 40
    assert "promedio de la zona mejora" in t.warnings[0]
    assert any("40 viajes" in w for w in t.warnings)


def test_no_simpson_warning_when_average_also_worsens(trip_zone, make_trips):
    t = _trip_analysis(trip_zone, make_trips(rows(100, 100)), make_trips(rows(100, 150)), travel_metric(False))
    assert t.warnings == []


def test_groups_by_class_and_street_and_divergence(trip_zone, make_trips):
    base_rows = rows(60, 100, "c", "a1") + rows(40, 100, "c", "a2", "b") + rows(35, 100, "c", "p1", "p")
    base_rows += rows(10, 100, "b", "p1", "bus")  # buses: <30 viajes, se ignora el grupo
    base = make_trips(base_rows)
    # Alameda mejora 30%, Providencia empeora 40%
    prop_rows = [(v, 70 if o in ("a1", "a2") else 140, c, o) for v, _, c, o in base_rows]
    t = _trip_analysis(trip_zone, base, make_trips(prop_rows), travel_metric(True))
    by_key = {g.key: g for g in t.groups}
    assert set(by_key) == {"car", "street:Alameda", "street:Providencia"}
    assert by_key["street:Alameda"].paired_trips == 100  # a1 + a2 se agrupan por nombre de calle
    assert by_key["street:Alameda"].median_delta_s == -30
    assert by_key["street:Providencia"].median_delta_pct == 40
    assert any("Salen de Providencia" in w and "empeora" in w for w in t.warnings)


def test_pairs_by_seed(trip_zone, make_trips):
    base = {**make_trips(rows(50, 100), "42"), **make_trips(rows(50, 100), "43")}
    prop = {**make_trips(rows(50, 100), "42"), **make_trips(rows(50, 200), "43")}
    t = _trip_analysis(trip_zone, base, prop, travel_metric(False))
    assert t.paired_trips == 100 and t.median_delta_s == 50  # mismo id en otra semilla no se mezcla


def test_none_when_records_missing(trip_zone, make_trips):
    some = make_trips(rows(50, 100))
    assert _trip_analysis(trip_zone, None, some, []) is None
    assert _trip_analysis(trip_zone, some, None, []) is None
    assert _trip_analysis(trip_zone, {}, some, []) is None


def test_comparison_endpoint_includes_trip_analysis(client):
    scenario = create(client, LANE_CLOSURE)
    start_and_wait(client, BASELINE)
    start_and_wait(client, scenario["id"])
    cmp = client.get(f"{API}/scenarios/{scenario['id']}/comparison").json()
    t = cmp["trip_analysis"]
    assert t["paired_trips"] > 0 and t["lost_trips"] > 0
    assert t["median_delta_s"] > 0 and t["share_worse"] > t["share_better"]
    assert {g["key"] for g in t["groups"]} >= {"car"}
    assert t["warnings"] and t["warnings"][0] in cmp["impact_score"]["rationale"]


def co2_metrics(co2_improved: bool, done_improved: bool) -> list[ComparisonMetric]:
    def m(key, improved, delta):
        return ComparisonMetric(
            key=key, label=key, unit="u", better="lower", baseline=100, proposed=100 + delta,
            delta=delta, delta_pct=float(delta), improved=improved,
        )  # fmt: skip

    return travel_metric(False) + [m("co2_total", co2_improved, -5), m("throughput", done_improved, -40)]


def test_co2_composition_warning_when_trips_are_lost(trip_zone, make_trips):
    base = make_trips(rows(100, 100) + rows(40, 900, prefix="long"))
    prop = make_trips(rows(100, 150))
    t = _trip_analysis(trip_zone, base, prop, co2_metrics(co2_improved=True, done_improved=False))
    assert any(w.startswith("El CO₂ baja 5%") and "40 vehículos menos" in w for w in t.warnings)
    # sin viajes perdidos netos no hay advertencia de CO₂
    t = _trip_analysis(trip_zone, make_trips(rows(100, 100)), make_trips(rows(100, 90)), co2_metrics(True, False))
    assert not any("CO₂" in w for w in t.warnings)
