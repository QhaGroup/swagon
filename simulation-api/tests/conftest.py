import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app

FIXTURE_ZONES = Path(__file__).parent / "fixtures" / "zones"


@pytest.fixture
def client(tmp_path):
    settings = Settings(
        database_url=f"sqlite:///{tmp_path}/test.db",
        fake_engine_delay_s=0,
        engine="fake",
        zones_dir=FIXTURE_ZONES,  # zonas de ejemplo estables, independientes de las zonas reales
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
