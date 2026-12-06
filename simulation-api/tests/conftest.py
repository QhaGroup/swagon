import os
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app

FIXTURE_ZONES = Path(__file__).parent / "fixtures" / "zones"
FIXTURE_STREETS = Path(__file__).parent / "fixtures" / "streets.jsonl"

# Suite contra PostgreSQL real: TEST_DATABASE_URL=postgresql+psycopg://postgres:test@localhost:5433/postgres
# Todas las pruebas (también las que arman su propio Settings con SQLite) usan esa base, limpia en cada prueba.
TEST_DATABASE_URL = os.environ.get("TEST_DATABASE_URL")


@pytest.fixture(autouse=True)
def _use_test_database(monkeypatch):
    if not TEST_DATABASE_URL:
        yield
        return
    from sqlmodel import SQLModel

    import app.runtime as runtime
    from app import models  # noqa: F401
    from app.db import init_db, make_engine

    real_make_engine = make_engine
    engine = real_make_engine(TEST_DATABASE_URL)
    init_db(engine)  # asegura extensiones antes de limpiar
    SQLModel.metadata.drop_all(engine)
    engine.dispose()
    monkeypatch.setattr(runtime, "make_engine", lambda _url: real_make_engine(TEST_DATABASE_URL))
    yield


@pytest.fixture(autouse=True)
def _isolated_city(tmp_path, monkeypatch):
    """Ningún test lee la red ciudad ni las zonas exploradas reales (sim-data/city, ./data)."""
    monkeypatch.setenv("APP_CITY_DIR", str(tmp_path / "city"))
    monkeypatch.setenv("APP_DATA_DIR", str(tmp_path / "data"))


@pytest.fixture
def client(tmp_path):
    settings = Settings(
        database_url=f"sqlite:///{tmp_path}/test.db",
        fake_engine_delay_s=0,
        engine="fake",
        zones_dir=FIXTURE_ZONES,  # zonas de ejemplo estables, independientes de las zonas reales
        data_dir=tmp_path / "data",  # zonas exploradas aisladas por test
        city_dir=tmp_path / "city",  # sin red ciudad: no leer sim-data/city real aunque exista
    )
    with TestClient(create_app(settings)) as c:
        yield c


def wait_done(client: TestClient, run_id: str, timeout: float = 5.0) -> dict:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        run = client.get(f"/api/v1/runs/{run_id}").json()
        if run["status"] in ("DONE", "FAILED"):
            return run
        time.sleep(0.05)
    raise AssertionError(f"run {run_id} did not finish")


@pytest.fixture
def trip_zone():
    """Zona mínima para el análisis de viajes: solo necesita `edges` con nombre."""
    from types import SimpleNamespace

    return SimpleNamespace(edges={"a1": {"name": "Alameda"}, "a2": {"name": "Alameda"}, "p1": {"name": "Providencia"}})


@pytest.fixture
def make_trips():
    """Construye registros {semilla: {veh: [dur, clase, origen]}} a partir de (id, dur, clase, origen)."""

    def build(rows, seed="42"):
        return {seed: {veh: [dur, cls, origin] for veh, dur, cls, origin in rows}}

    return build
