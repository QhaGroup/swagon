from tests.conftest import wait_done

API = "/api/v1"

LANE_CLOSURE = {
    "name": "Cierre pista Alameda",
    "interventions": [{"type": "LANE_CLOSURE", "params": {"edge_id": "alameda_e1", "lane_index": 0}}],
}


def start_and_wait(client, scenario_id: str) -> dict:
    res = client.post(f"{API}/scenarios/{scenario_id}/runs")
    assert res.status_code == 202
    return wait_done(client, res.json()["id"])


def test_map_catalog_and_traffic_light(client):
    m = client.get(f"{API}/map").json()
    assert m["type"] == "FeatureCollection"
    assert {f["properties"]["kind"] for f in m["features"]} == {"edge", "traffic_light"}

    types = [t["type"] for t in client.get(f"{API}/interventions/catalog").json()]
    assert types == ["SPEED_LIMIT", "LANE_CLOSURE", "BUS_LANE", "TRAFFIC_LIGHT_TIMING"]

    tls = client.get(f"{API}/traffic-lights/tls_alameda_estado").json()
    assert len(tls["phases"]) == 4


def test_baseline_exists_on_startup(client):
    baseline = client.get(f"{API}/scenarios/baseline").json()
    assert baseline["is_baseline"] is True
    assert baseline["latest_run"] is not None


def test_full_flow_create_run_compare(client):
    res = client.post(f"{API}/scenarios", json=LANE_CLOSURE)
    assert res.status_code == 201
    scenario = res.json()
    assert scenario["baseline_scenario_id"] == "baseline"
    assert "Cierre de pista 0" in scenario["interventions"][0]["summary"]

    start_and_wait(client, "baseline")
    run = start_and_wait(client, scenario["id"])
    assert run["status"] == "DONE"
    assert run["progress"] == 1
    assert {m["key"] for m in run["metrics"]} == {
        "avg_travel_time",
        "avg_waiting_time",
        "avg_queue_length",
        "throughput",
        "co2_total",
    }

    cmp = client.get(f"{API}/scenarios/{scenario['id']}/comparison").json()
    travel = next(m for m in cmp["metrics"] if m["key"] == "avg_travel_time")
    assert travel["proposed"] > travel["baseline"]  # cerrar pista empeora
    assert travel["improved"] is False

    edges = client.get(f"{API}/runs/{run['id']}/edges").json()
    assert any(e["edge_id"] == "alameda_e1" for e in edges)


def test_run_is_cached_unless_forced(client):
    scenario = client.post(f"{API}/scenarios", json=LANE_CLOSURE).json()
    first = start_and_wait(client, scenario["id"])
    again = client.post(f"{API}/scenarios/{scenario['id']}/runs").json()
    assert again["id"] == first["id"]
    forced = client.post(f"{API}/scenarios/{scenario['id']}/runs", json={"force": True}).json()
    assert forced["id"] != first["id"]


def test_fake_engine_is_deterministic(client):
    a = client.post(f"{API}/scenarios", json=LANE_CLOSURE).json()
    b = client.post(f"{API}/scenarios", json=LANE_CLOSURE).json()
    assert start_and_wait(client, a["id"])["metrics"] == start_and_wait(client, b["id"])["metrics"]


def test_unknown_edge_returns_validation_error(client):
    body = {"name": "x", "interventions": [{"type": "BUS_LANE", "params": {"edge_id": "nope", "lane_index": 0}}]}
    res = client.post(f"{API}/scenarios", json=body)
    assert res.status_code == 422
    err = res.json()["error"]
    assert err["code"] == "VALIDATION_ERROR"
    assert err["details"][0]["field"] == "interventions[0].params.edge_id"


def test_schema_validation_uses_error_format(client):
    body = {"name": "x", "interventions": [{"type": "SPEED_LIMIT", "params": {"edge_ids": ["alameda_e1"], "speed_kmh": 500}}]}
    res = client.post(f"{API}/scenarios", json=body)
    assert res.status_code == 422
    err = res.json()["error"]
    assert err["code"] == "VALIDATION_ERROR"
    assert err["details"][0]["field"] == "interventions[0].params.speed_kmh"


def test_not_found_and_not_implemented(client):
    res = client.get(f"{API}/scenarios/scn_nope")
    assert res.status_code == 404
    assert res.json()["error"]["code"] == "NOT_FOUND"

    run = start_and_wait(client, "baseline")
    res = client.get(f"{API}/runs/{run['id']}/trajectories")
    assert res.status_code == 501


def test_comparison_without_run_is_409(client):
    scenario = client.post(f"{API}/scenarios", json=LANE_CLOSURE).json()
    res = client.get(f"{API}/scenarios/{scenario['id']}/comparison")
    assert res.status_code == 409
    assert res.json()["error"]["code"] == "RUN_NOT_DONE"
