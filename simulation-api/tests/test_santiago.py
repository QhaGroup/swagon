"""Zonas dinámicas, exploración, índice de calles y /city (con un constructor de zonas falso)."""

import json
import shutil
import threading
import time

import pytest
from fastapi.testclient import TestClient

from app import zonebuild
from app.config import Settings
from app.main import create_app
from tests.conftest import FIXTURE_STREETS, FIXTURE_ZONES, TEST_DATABASE_URL, wait_done

API = "/api/v1"
PROVIDENCIA = [-70.6051, -33.4201]  # Av. Andrés Bello (fixture streets.jsonl)
CITY_BBOX = [-70.80, -33.65, -70.45, -33.30]


class FakeBuilder:
    """Reemplaza app.zonebuild.build_zone: copia una zona de ejemplo con el id pedido."""

    def __init__(self):
        self.gate = threading.Event()
        self.gate.set()  # `gate.clear()` para dejar la construcción detenida a mitad de camino
        self.error: zonebuild.ZoneBuildError | None = None
        self.calls: list[zonebuild.ZoneBuildSpec] = []

    def __call__(self, spec, city_dir, out_dir, on_progress):
        self.calls.append(spec)
        on_progress(0.3, "Recortando red")
        assert self.gate.wait(10), "la prueba no liberó la construcción"
        if self.error:
            raise self.error
        shutil.copytree(FIXTURE_ZONES / "demo-providencia", out_dir)
        meta = json.loads((out_dir / "zone.json").read_text())
        meta.update(id=spec.zone_id, name=spec.name, bbox=list(spec.bbox), demand_window_s=3600)  # ventana por defecto del motor
        (out_dir / "zone.json").write_text(json.dumps(meta))
        return zonebuild.ZoneBuildResult(zone_dir=out_dir, edges=10, traffic_lights=1, area_km2=2.1)


def make_settings(tmp_path, **kw) -> Settings:
    city = tmp_path / "city"
    city.mkdir(exist_ok=True)
    return Settings(
        database_url=f"sqlite:///{tmp_path}/test.db", fake_engine_delay_s=0, engine="fake", zones_dir=FIXTURE_ZONES,
        data_dir=tmp_path / "data", city_dir=city, job_poll_s=0.05, **kw,
    )  # fmt: skip


def make_city(tmp_path, streets: bool = True) -> None:
    city = tmp_path / "city"
    city.mkdir(exist_ok=True)
    (city / "city.json").write_text(json.dumps({"bbox": CITY_BBOX, "version": "test"}))
    (city / "city.net.xml.gz").write_bytes(b"")
    if streets:
        shutil.copy(FIXTURE_STREETS, city / "streets.jsonl")


@pytest.fixture
def builder(monkeypatch):
    b = FakeBuilder()
    monkeypatch.setattr(zonebuild, "build_zone", b)
    return b


@pytest.fixture
def city(tmp_path, builder):
    make_city(tmp_path)
    with TestClient(create_app(make_settings(tmp_path))) as c:
        yield c


def wait_zone(client, zone_id, status="READY", timeout=10.0) -> dict:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        zone = client.get(f"{API}/zones/{zone_id}").json()
        if zone["status"] == status:
            return zone
        time.sleep(0.05)
    raise AssertionError(f"zona {zone_id} no llegó a {status}: {zone}")


# ---------- /city y calles ----------


def test_city_not_available_without_data(client):
    assert client.get(f"{API}/city").json() == {"available": False, "bbox": None, "comunas": [], "zones": 2}
    assert client.get(f"{API}/streets/search", params={"q": "alameda"}).status_code == 503
    res = client.post(f"{API}/zones/explore", json={"center": PROVIDENCIA})
    assert res.status_code == 503
    assert res.json()["error"]["code"] == "CITY_NOT_AVAILABLE"


def test_city_info(city):
    body = city.get(f"{API}/city").json()
    assert body["available"] is True
    assert body["bbox"] == CITY_BBOX
    assert body["comunas"] == ["La Florida", "Ñuñoa", "Providencia", "Santiago"]
    assert body["zones"] == 2


def test_street_search_ignores_accents_and_groups(city):
    res = city.get(f"{API}/streets/search", params={"q": "ANDRES bello"})
    assert res.status_code == 200
    [m] = res.json()
    assert (m["name"], m["comuna"]) == ("Avenida Andrés Bello", "Providencia")
    assert sorted(m["edge_ids"]) == ["pr1#0", "pr1#1"]
    assert m["lanes_max"] == 3 and m["allows_bus_lane"] is True
    assert m["zone_ids"] == ["demo-providencia"]  # el centro cae dentro de esa zona


def test_street_search_same_name_in_two_comunas(city):
    found = city.get(f"{API}/streets/search", params={"q": "santa rosa"}).json()
    assert sorted(m["comuna"] for m in found) == ["La Florida", "Santiago"]
    only = city.get(f"{API}/streets/search", params={"q": "santa rosa", "comuna": "la florida"}).json()
    assert [m["comuna"] for m in only] == ["La Florida"]
    assert only[0]["zone_ids"] == []
    near = city.get(f"{API}/streets/search", params={"q": "santa rosa", "near": "-70.59,-33.53"}).json()
    assert near[0]["comuna"] == "La Florida"


def test_street_search_zone_ids_limit_and_validation(city):
    [alameda] = city.get(f"{API}/streets/search", params={"q": "alameda"}).json()
    assert alameda["zone_ids"] == ["demo-centro"]
    assert len(city.get(f"{API}/streets/search", params={"q": "av", "limit": 2}).json()) == 2
    assert city.get(f"{API}/streets/search", params={"q": "x"}).status_code == 422
    assert city.get(f"{API}/streets/search", params={"q": "av", "near": "abc"}).status_code == 422
    assert city.get(f"{API}/streets/search", params={"q": "no existe esta calle"}).json() == []
    assert city.get(f"{API}/streets/search", params={"q": "100%"}).json() == []  # % no es comodín


def test_streets_reload_only_when_file_changes(tmp_path, builder):
    from sqlmodel import Session, func, select

    from app.models import StreetRow
    from app.services.streets import load_streets

    make_city(tmp_path)
    settings = make_settings(tmp_path)
    with TestClient(create_app(settings)) as c:
        engine = c.app.state.db_engine
        assert load_streets(engine, settings.city_dir) is False  # mismo hash: no recarga
        (settings.city_dir / "streets.jsonl").write_text(FIXTURE_STREETS.read_text().splitlines()[0] + "\n")
        assert load_streets(engine, settings.city_dir) is True
        with Session(engine) as s:
            assert s.exec(select(func.count()).select_from(StreetRow)).one() == 1


# ---------- Explorar ----------


def test_explore_builds_zone_and_baseline(city, builder):
    res = city.post(f"{API}/zones/explore", json={"center": PROVIDENCIA})
    assert res.status_code == 202
    zone = res.json()
    assert zone["status"] == "BUILDING" and zone["kind"] == "explored"
    assert zone["name"] == "Avenida Andrés Bello · Providencia"
    assert zone["build"]["progress"] == 0 or zone["build"]["stage"]
    assert zone["baseline_scenario_id"] == f"baseline-{zone['id']}"
    assert 1.5 < zone["area_km2"] < 3.0  # 1.500 m x 1.500 m

    ready = wait_zone(city, zone["id"])
    assert ready["build"]["progress"] == 1 and ready["build"]["error"] is None
    assert ready["area_km2"] == 2.1
    assert ready["id"] in [z["id"] for z in city.get(f"{API}/zones").json()]
    assert city.get(f"{API}/zones/{zone['id']}/map").status_code == 200
    # El baseline se crea y corre como un run normal.
    baseline = city.get(f"{API}/scenarios/{ready['baseline_scenario_id']}").json()
    assert baseline["is_baseline"] is True
    assert wait_done(city, baseline["latest_run"]["id"])["status"] == "DONE"
    assert builder.calls[0].bbox == tuple(zone["bbox"]) and builder.calls[0].kind == "explored"


def test_explore_dedupes_with_margin(city, builder):
    zone = city.post(f"{API}/zones/explore", json={"center": PROVIDENCIA}).json()
    wait_zone(city, zone["id"])
    again = city.post(f"{API}/zones/explore", json={"center": PROVIDENCIA})
    assert again.status_code == 200 and again.json()["id"] == zone["id"]
    near = city.post(f"{API}/zones/explore", json={"center": [PROVIDENCIA[0] + 0.004, PROVIDENCIA[1]]})  # ~370 m
    assert near.status_code == 200 and near.json()["id"] == zone["id"]
    edge = city.post(f"{API}/zones/explore", json={"center": [PROVIDENCIA[0] + 0.0075, PROVIDENCIA[1]]})  # ~700 m: margen < 300 m
    assert edge.status_code == 202 and edge.json()["id"] != zone["id"]
    wait_zone(city, edge.json()["id"])
    assert len(builder.calls) == 2


def test_explore_returns_curated_zone_containing_point(city):
    res = city.post(f"{API}/zones/explore", json={"center": [-70.650, -33.443], "side_m": 800})
    assert res.status_code == 200 and res.json()["id"] == "demo-centro"
    assert res.json()["kind"] == "curated"


def test_explore_validation(city):
    res = city.post(f"{API}/zones/explore", json={"center": [0.0, 0.0]})
    assert res.status_code == 422 and res.json()["error"]["code"] == "OUTSIDE_CITY"
    for side in (100, 5000):
        res = city.post(f"{API}/zones/explore", json={"center": PROVIDENCIA, "side_m": side})
        assert res.status_code == 422 and res.json()["error"]["details"][0]["field"] == "side_m"
    assert city.post(f"{API}/zones/explore", json={"center": [1]}).status_code == 422
    assert city.post(f"{API}/zones/explore", json={"center": [-70.60, -33.40], "name": " Mi zona "}).status_code == 202


def test_building_zone_lifecycle(city, builder):
    builder.gate.clear()
    zone = city.post(f"{API}/zones/explore", json={"center": PROVIDENCIA}).json()
    zid = zone["id"]
    wait_zone(city, zid, "BUILDING")
    deadline = time.monotonic() + 5
    while city.get(f"{API}/zones/{zid}").json()["build"]["stage"] != "Recortando red" and time.monotonic() < deadline:
        time.sleep(0.05)
    building = city.get(f"{API}/zones/{zid}").json()
    assert building["build"]["stage"] == "Recortando red" and 0 < building["build"]["progress"] < 1
    assert building["build"]["started_at"] is not None
    # No aparece en la lista por defecto; sí con ?status=all
    assert zid not in [z["id"] for z in city.get(f"{API}/zones").json()]
    assert zid in [z["id"] for z in city.get(f"{API}/zones", params={"status": "all"}).json()]
    # Mientras se construye: dedupe 200 y 409 en lo que necesita la zona lista
    assert city.post(f"{API}/zones/explore", json={"center": PROVIDENCIA}).status_code == 200
    res = city.get(f"{API}/zones/{zid}/map")
    assert res.status_code == 409 and res.json()["error"]["code"] == "ZONE_NOT_READY"
    body = {"zone_id": zid, "name": "x", "interventions": [{"type": "LANE_CLOSURE", "params": {"edge_id": "a", "lane_index": 0}}]}
    assert city.post(f"{API}/scenarios", json=body).status_code == 409

    builder.gate.set()
    wait_zone(city, zid)
    assert zid in [z["id"] for z in city.get(f"{API}/zones").json()]
    assert city.get(f"{API}/zones/nope").status_code == 404


def test_failed_build_is_reported(city, builder):
    builder.error = zonebuild.ZoneBuildError("NO_ROADS", "No hay calles en el recorte")
    zone = city.post(f"{API}/zones/explore", json={"center": PROVIDENCIA}).json()
    failed = wait_zone(city, zone["id"], "FAILED")
    assert failed["build"]["error"] == {"code": "NO_ROADS", "message": "No hay calles en el recorte"}
    assert zone["id"] not in [z["id"] for z in city.get(f"{API}/zones").json()]
    # Una zona fallida no bloquea explorar de nuevo el mismo punto
    builder.error = None
    assert city.post(f"{API}/zones/explore", json={"center": PROVIDENCIA}).status_code == 202


def test_unexpected_build_error_is_build_failed(city, builder):
    builder.error = RuntimeError("boom")
    zone = city.post(f"{API}/zones/explore", json={"center": PROVIDENCIA}).json()
    assert wait_zone(city, zone["id"], "FAILED")["build"]["error"]["code"] == "BUILD_FAILED"


# ---------- Asistente ----------


def test_assistant_reports_zone_and_never_caches_building(city, builder, monkeypatch):
    from app.services import assistant as service

    city.app.state.settings.ai_service_url = "http://ai.test"
    builder.gate.clear()
    building = city.post(f"{API}/zones/explore", json={"center": PROVIDENCIA}).json()["id"]
    replies = [{"answer": "Preparo la zona, vuelve a preguntar.", "zone_id": building, "zone_status": "READY"}]
    monkeypatch.setattr(service, "call_ai_service", lambda *a: dict(replies[0]))
    body = {"question": "¿Y la calle Andrés Bello?", "zone_id": "demo-centro"}
    res = city.post(f"{API}/assistant/ask", json=body).json()
    assert (res["zone_id"], res["zone_status"], res["assumptions"], res["cached"]) == (building, "BUILDING", [], False)
    assert city.post(f"{API}/assistant/ask", json=body).json()["cached"] is False  # BUILDING no se cachea

    builder.gate.set()
    wait_zone(city, building)
    replies[0] = {"answer": "Listo", "zone_id": building}
    res = city.post(f"{API}/assistant/ask", json=body).json()
    assert (res["zone_id"], res["zone_status"]) == (building, "READY")


def test_assistant_fallback_fills_zone(client):
    res = client.post(f"{API}/assistant/ask", json={"question": "hola", "zone_id": "demo-centro"}).json()
    assert (res["zone_id"], res["zone_status"]) == ("demo-centro", "READY")


# ---------- Zona construida por otro proceso (worker externo) ----------


def test_explored_zone_with_short_demand_is_rebuilt_on_startup(tmp_path, builder):
    make_city(tmp_path)
    settings = make_settings(tmp_path)
    with TestClient(create_app(settings)) as c:
        zone_id = c.post(f"{API}/zones/explore", json={"center": PROVIDENCIA}).json()["id"]
        wait_zone(c, zone_id)
    with TestClient(create_app(settings)) as c:  # demanda al día: no se reconstruye
        assert c.get(f"{API}/zones/{zone_id}").json()["status"] == "READY"
    assert len(builder.calls) == 1

    meta_path = settings.data_dir / "zones" / zone_id / "zone.json"
    meta = json.loads(meta_path.read_text())
    meta["demand_window_s"] = 900  # construida antes de pasar a la ventana de 1 h
    meta_path.write_text(json.dumps(meta))
    with TestClient(create_app(settings)) as c:
        wait_zone(c, zone_id)
        assert len(builder.calls) == 2
        assert json.loads(meta_path.read_text())["demand_window_s"] >= 3600


def test_api_discovers_zone_built_by_external_worker(tmp_path, builder):
    from app.runtime import build_runtime

    make_city(tmp_path)
    api_settings = make_settings(tmp_path, worker_mode="external")
    with TestClient(create_app(api_settings)) as c:
        zone = c.post(f"{API}/zones/explore", json={"center": PROVIDENCIA}).json()
        time.sleep(0.3)
        assert c.get(f"{API}/zones/{zone['id']}").json()["status"] == "BUILDING"  # la API no ejecuta nada

        worker = build_runtime(make_settings(tmp_path, worker_mode="external"))  # otro "proceso", misma base
        worker.start_worker()
        try:
            wait_zone(c, zone["id"])
            assert c.get(f"{API}/zones/{zone['id']}/map").status_code == 200  # la API la carga en caliente
            # el worker marca READY y recién después encola el baseline: esperar a que aparezca su run
            deadline = time.monotonic() + 10
            while (run := c.get(f"{API}/scenarios/{zone['baseline_scenario_id']}").json().get("latest_run")) is None:
                assert time.monotonic() < deadline, "el baseline nunca se encoló"
                time.sleep(0.05)
            assert wait_done(c, run["id"])["status"] == "DONE"
        finally:
            worker.shutdown()


@pytest.mark.skipif(TEST_DATABASE_URL is None, reason="solo PostgreSQL")
def test_postgres_has_postgis_geometry(city):
    from sqlalchemy import text

    with city.app.state.db_engine.connect() as conn:
        assert conn.execute(text("SELECT count(*) FROM streets WHERE geom IS NOT NULL")).scalar() == 9
        assert conn.execute(text("SELECT postgis_version()")).scalar()
        assert conn.execute(text("SELECT indexname FROM pg_indexes WHERE indexname = 'ix_streets_name_trgm'")).scalar()


def test_street_zones_ordered_by_coverage():
    from types import SimpleNamespace as P

    from app.geo import contains
    from app.services.streets import _zones_for

    edges = [P(lon=x, lat=0.5) for x in (0.1, 0.2, 0.3, 1.5)]  # 3 tramos en «grande», 1 en el borde de «borde»
    zones = [("borde", [1.0, 0.0, 2.0, 1.0]), ("grande", [0.0, 0.0, 1.0, 1.0]), ("lejos", [5.0, 5.0, 6.0, 6.0])]
    assert _zones_for(edges, zones, contains) == ["grande", "borde"]
