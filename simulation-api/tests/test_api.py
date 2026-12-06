from tests.conftest import wait_done

API = "/api/v1"
ZONE = "demo-centro"
BASELINE = f"baseline-{ZONE}"

LANE_CLOSURE = {
    "zone_id": ZONE,
    "name": "Cierre pista Alameda",
    "interventions": [{"type": "LANE_CLOSURE", "params": {"edge_id": "alameda_e1", "lane_index": 0}}],
}

TLS_MORE_GREEN = {
    "zone_id": ZONE,
    "name": "Más verde Alameda",
    "interventions": [
        {
            "type": "TRAFFIC_LIGHT_TIMING",
            "params": {"tls_id": "tls_alameda_estado", "phase_durations": [{"index": 0, "duration_s": 60}]},
        }
    ],
}


def start_and_wait(client, scenario_id: str) -> dict:
    res = client.post(f"{API}/scenarios/{scenario_id}/runs")
    assert res.status_code == 202
    return wait_done(client, res.json()["id"])


def create(client, body: dict) -> dict:
    res = client.post(f"{API}/scenarios", json=body)
    assert res.status_code == 201, res.json()
    return res.json()


def test_zones_map_catalog_and_traffic_light(client):
    zones = client.get(f"{API}/zones").json()
    assert {z["id"] for z in zones} == {"demo-centro", "demo-providencia"}
    assert all(z["baseline_scenario_id"] == f"baseline-{z['id']}" for z in zones)

    m = client.get(f"{API}/zones/{ZONE}/map").json()
    assert m["type"] == "FeatureCollection"
    assert m["zone"]["id"] == ZONE
    assert {f["properties"]["kind"] for f in m["features"]} == {"edge", "traffic_light"}

    catalog = client.get(f"{API}/interventions/catalog").json()
    assert [t["type"] for t in catalog] == ["SPEED_LIMIT", "LANE_CLOSURE", "BUS_LANE", "TRAFFIC_LIGHT_TIMING"]
    assert all(t["complexity"] in ("low", "medium", "high") for t in catalog)

    tls = client.get(f"{API}/zones/{ZONE}/traffic-lights/tls_alameda_estado").json()
    assert len(tls["phases"]) == 4
    assert tls["controlled_edges"]

    assert client.get(f"{API}/zones/nope/map").status_code == 404


def test_one_baseline_per_zone_on_startup(client):
    scenarios = client.get(f"{API}/scenarios").json()
    baselines = {s["id"] for s in scenarios if s["is_baseline"]}
    assert baselines == {"baseline-demo-centro", "baseline-demo-providencia"}
    only_centro = client.get(f"{API}/scenarios", params={"zone_id": ZONE}).json()
    assert {s["zone_id"] for s in only_centro} == {ZONE}


def test_full_flow_create_run_compare(client):
    scenario = create(client, LANE_CLOSURE)
    assert scenario["zone_id"] == ZONE
    assert scenario["baseline_scenario_id"] == BASELINE
    assert "Cierre de la pista derecha" in scenario["interventions"][0]["summary"]

    start_and_wait(client, BASELINE)
    run = start_and_wait(client, scenario["id"])
    assert run["status"] == "DONE"
    assert run["progress"] == 1
    assert {m["key"] for m in run["metrics"]} == {
        "avg_travel_time", "avg_waiting_time", "avg_speed", "avg_queue_length",
        "max_queue_length", "throughput", "pending_trips", "co2_total",
    }

    cmp = client.get(f"{API}/scenarios/{scenario['id']}/comparison").json()
    travel = next(m for m in cmp["metrics"] if m["key"] == "avg_travel_time")
    assert travel["proposed"] > travel["baseline"]  # cerrar pista empeora
    assert travel["improved"] is False

    score = cmp["impact_score"]
    assert score["score"] < 50 and score["stars"] <= 2
    assert score["complexity"] == "medium"
    assert score["rationale"]

    intervened = [e for e in cmp["edge_impacts"] if e["is_intervened"]]
    assert intervened[0]["edge_id"] == "alameda_e1" and intervened[0]["effect"] == "worsened"
    secondary = [e for e in cmp["edge_impacts"] if not e["is_intervened"] and e["effect"] == "worsened"]
    assert secondary, "cerrar una pista debe desviar tráfico a otras calles"
    assert score["worsened_edges"] == len(secondary)

    edges = client.get(f"{API}/runs/{run['id']}/edges").json()
    assert any(e["edge_id"] == "alameda_e1" for e in edges)


def test_traffic_light_shows_tradeoff_between_streets(client):
    scenario = create(client, TLS_MORE_GREEN)
    assert "42s → 60s" in scenario["interventions"][0]["summary"]
    start_and_wait(client, BASELINE)
    start_and_wait(client, scenario["id"])
    cmp = client.get(f"{API}/scenarios/{scenario['id']}/comparison").json()
    effects = {e["edge_id"]: e["effect"] for e in cmp["edge_impacts"]}
    assert effects.get("alameda_e1") == "improved"  # acceso favorecido
    assert "worsened" in effects.values()  # la calle secundaria paga el costo
    assert cmp["impact_score"]["complexity"] == "low"


def test_zones_are_isolated(client):
    body = {**LANE_CLOSURE, "zone_id": "demo-providencia"}
    res = client.post(f"{API}/scenarios", json=body)
    assert res.status_code == 422  # alameda_e1 no existe en Providencia

    res = client.post(f"{API}/scenarios", json={**LANE_CLOSURE, "zone_id": "nope"})
    assert res.status_code == 422
    assert res.json()["error"]["details"][0]["field"] == "zone_id"


def test_run_is_cached_unless_forced(client):
    scenario = create(client, LANE_CLOSURE)
    first = start_and_wait(client, scenario["id"])
    again = client.post(f"{API}/scenarios/{scenario['id']}/runs").json()
    assert again["id"] == first["id"]
    forced = client.post(f"{API}/scenarios/{scenario['id']}/runs", json={"force": True}).json()
    assert forced["id"] != first["id"]


def test_fake_engine_is_deterministic(client):
    a = create(client, LANE_CLOSURE)
    b = create(client, LANE_CLOSURE)
    assert start_and_wait(client, a["id"])["metrics"] == start_and_wait(client, b["id"])["metrics"]


def test_unknown_edge_returns_validation_error(client):
    body = {"zone_id": ZONE, "name": "x", "interventions": [{"type": "BUS_LANE", "params": {"edge_id": "nope", "lane_index": 0}}]}
    res = client.post(f"{API}/scenarios", json=body)
    assert res.status_code == 422
    err = res.json()["error"]
    assert err["code"] == "VALIDATION_ERROR"
    assert err["details"][0]["field"] == "interventions[0].params.edge_id"


def test_schema_validation_uses_error_format(client):
    body = {
        "zone_id": ZONE,
        "name": "x",
        "interventions": [{"type": "SPEED_LIMIT", "params": {"edge_ids": ["alameda_e1"], "speed_kmh": 500}}],
    }
    res = client.post(f"{API}/scenarios", json=body)
    assert res.status_code == 422
    err = res.json()["error"]
    assert err["code"] == "VALIDATION_ERROR"
    assert err["details"][0]["field"] == "interventions[0].params.speed_kmh"


def test_not_found_and_not_implemented(client):
    res = client.get(f"{API}/scenarios/scn_nope")
    assert res.status_code == 404
    assert res.json()["error"]["code"] == "NOT_FOUND"

    run = start_and_wait(client, BASELINE)
    res = client.get(f"{API}/runs/{run['id']}/trajectories")
    assert res.status_code == 501


def test_comparison_without_run_is_409(client):
    scenario = create(client, LANE_CLOSURE)
    res = client.get(f"{API}/scenarios/{scenario['id']}/comparison")
    assert res.status_code == 409
    assert res.json()["error"]["code"] == "RUN_NOT_DONE"


def test_zone_polygon_defaults_to_bbox(client):
    zones = client.get(f"{API}/zones").json()
    for z in zones:
        poly = z["polygon"]
        assert poly["type"] == "Polygon"
        ring = poly["coordinates"][0]
        w, s, e, n = z["bbox"]
        assert ring == [[w, s], [e, s], [e, n], [w, n], [w, s]]
        assert client.get(f"{API}/zones/{z['id']}/map").json()["zone"]["polygon"] == poly


def test_zone_polygon_explicit_is_kept(tmp_path):
    import json
    import shutil

    from fastapi.testclient import TestClient

    from app.config import Settings
    from app.main import create_app
    from tests.conftest import FIXTURE_ZONES

    zones = tmp_path / "zones"
    shutil.copytree(FIXTURE_ZONES, zones)
    zone_json = zones / ZONE / "zone.json"
    meta = json.loads(zone_json.read_text())
    w, s, e, n = meta["bbox"]
    triangle = {"type": "Polygon", "coordinates": [[[w, s], [e, s], [w, n], [w, s]]]}
    meta["polygon"] = triangle
    zone_json.write_text(json.dumps(meta))
    settings = Settings(database_url=f"sqlite:///{tmp_path}/t.db", fake_engine_delay_s=0, engine="fake", zones_dir=zones)
    with TestClient(create_app(settings)) as c:
        z = next(z for z in c.get(f"{API}/zones").json() if z["id"] == ZONE)
        assert z["polygon"] == triangle
        assert c.get(f"{API}/zones/{ZONE}/map").json()["zone"]["polygon"] == triangle
