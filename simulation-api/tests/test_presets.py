from app.config import Settings
from app.main import create_app
from fastapi.testclient import TestClient
from tests.conftest import FIXTURE_ZONES, wait_done

API = "/api/v1"
PRESET = "preset-demo-centro-cierre-alameda"


def test_presets_are_loaded_and_simulated_on_startup(client):
    scenarios = client.get(f"{API}/scenarios", params={"zone_id": "demo-centro"}).json()
    presets = {s["id"]: s for s in scenarios if s["is_preset"]}
    assert set(presets) == {PRESET, "preset-demo-centro-semaforo-estado"}  # el inválido se ignora
    assert presets[PRESET]["interventions"][0]["summary"].startswith("Cierre de la pista derecha")
    run = wait_done(client, presets[PRESET]["latest_run"]["id"])
    assert run["status"] == "DONE"
    wait_done(client, client.get(f"{API}/scenarios/baseline-demo-centro").json()["latest_run"]["id"])
    cmp = client.get(f"{API}/scenarios/{PRESET}/comparison").json()
    assert cmp["impact_score"]["stars"] <= 2


def test_presets_survive_restart_without_resimulating(tmp_path):
    settings = Settings(database_url=f"sqlite:///{tmp_path}/t.db", fake_engine_delay_s=0, engine="fake", zones_dir=FIXTURE_ZONES)
    with TestClient(create_app(settings)) as c:
        first = wait_done(c, c.get(f"{API}/scenarios/{PRESET}").json()["latest_run"]["id"])
    with TestClient(create_app(settings)) as c:
        again = c.get(f"{API}/scenarios/{PRESET}").json()["latest_run"]
        assert again["id"] == first["id"]  # caché reutilizado


def test_cache_is_invalidated_when_zone_data_changes(client):
    service = client.app.state.run_service
    run = wait_done(client, client.post(f"{API}/scenarios/{PRESET}/runs").json()["id"])
    assert client.post(f"{API}/scenarios/{PRESET}/runs").json()["id"] == run["id"]

    service.sim_engine.fingerprint = lambda zone_id: "nueva-demanda"  # simula recalibrar la zona
    new = client.post(f"{API}/scenarios/{PRESET}/runs").json()
    assert new["id"] != run["id"]
    wait_done(client, new["id"])
    # la comparación exige un baseline con los mismos datos
    assert client.get(f"{API}/scenarios/{PRESET}/comparison").status_code == 409
    wait_done(client, client.post(f"{API}/scenarios/baseline-demo-centro/runs").json()["id"])
    assert client.get(f"{API}/scenarios/{PRESET}/comparison").status_code == 200
