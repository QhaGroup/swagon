import pytest

from app.services import assistant as service
from tests.conftest import wait_done

API = "/api/v1"
ZONE = "demo-centro"
PRESET_A = "preset-demo-centro-cierre-alameda"
PRESET_B = "preset-demo-centro-semaforo-estado"

AI_OK = {
    "answer": "Respuesta de la IA",
    "scenario_id": PRESET_A,
    "recommendation": {"text": "Prueba otra cosa", "scenario_id": None},
    "affected_edges": ["alameda_e1"],
    "assumptions": ["Calibrado con Google"],
}


def ask(client, **overrides):
    body = {"question": "¿Qué pasa si cierro esta calle?", "zone_id": ZONE, **overrides}
    return client.post(f"{API}/assistant/ask", json=body)


def wait_presets(client):
    for pid in (f"baseline-{ZONE}", PRESET_A, PRESET_B):
        wait_done(client, client.get(f"{API}/scenarios/{pid}").json()["latest_run"]["id"])


@pytest.fixture
def with_ai(client, monkeypatch):
    """IA 'configurada' y con la llamada HTTP reemplazada. calls registra cada invocación."""
    client.app.state.settings.ai_service_url = "http://ai.test"
    calls = []

    def fake_call(base_url, timeout_s, payload):
        calls.append((base_url, payload))
        return dict(AI_OK)

    monkeypatch.setattr(service, "call_ai_service", fake_call)
    return calls


def test_fallback_with_scenario(client):
    wait_presets(client)
    res = ask(client, scenario_id=PRESET_A)
    assert res.status_code == 200
    body = res.json()
    assert body["source"] == "fallback"
    assert body["cached"] is False
    assert body["scenario_id"] == PRESET_A
    assert "Impact Score" in body["answer"]
    assert len(body["affected_edges"]) <= 5
    rec = body["recommendation"]
    if rec is not None:  # solo si otro preset puntúa más
        assert rec["scenario_id"] == PRESET_B
        assert "Prueba «" in rec["text"]


def test_fallback_without_scenario(client):
    wait_presets(client)
    body = ask(client).json()
    assert body["source"] == "fallback"
    assert body["affected_edges"] == []
    assert "mapa" in body["answer"]


def test_fallback_run_not_done(client):
    created = client.post(
        f"{API}/scenarios",
        json={
            "zone_id": ZONE,
            "name": "Sin correr",
            "interventions": [{"type": "LANE_CLOSURE", "params": {"edge_id": "alameda_e1", "lane_index": 0}}],
        },
    ).json()
    body = ask(client, scenario_id=created["id"]).json()
    assert body["source"] == "fallback"
    assert "aún no termina" in body["answer"]


def test_unknown_scenario_zone_and_edge_are_404(client):
    assert ask(client, scenario_id="nope").status_code == 404
    assert ask(client, zone_id="nope").status_code == 404
    assert ask(client, selected_edge_id="no_existe").status_code == 404
    assert ask(client, selected_edge_id="alameda_e1").status_code == 200


def test_ai_success_overrides_assumptions(client, with_ai):
    wait_presets(client)
    res = ask(client, scenario_id=PRESET_A, selected_edge_id="alameda_e1")
    body = res.json()
    assert body["source"] == "llm"
    assert body["cached"] is False
    assert body["answer"] == "Respuesta de la IA"
    assert body["recommendation"] == {"text": "Prueba otra cosa", "scenario_id": None}
    assert body["assumptions"] == client.get(f"{API}/zones").json()[0]["assumptions"]
    assert "Google" not in " ".join(body["assumptions"])
    # se reenvía el cuerpo acordado
    assert with_ai[0][1] == {
        "question": "¿Qué pasa si cierro esta calle?",
        "zone_id": ZONE,
        "selected_edge_id": "alameda_e1",
        "scenario_id": PRESET_A,
    }


def test_ai_invalid_payload_or_error_falls_back(client, with_ai, monkeypatch):
    wait_presets(client)
    monkeypatch.setattr(service, "call_ai_service", lambda *a: {"nope": 1})
    assert ask(client, scenario_id=PRESET_A).json()["source"] == "fallback"

    def boom(*a):
        raise TimeoutError("timeout")

    monkeypatch.setattr(service, "call_ai_service", boom)
    assert ask(client, scenario_id=PRESET_A).json()["source"] == "fallback"


def test_llm_answers_are_cached_and_invalidated_by_rerun(client, with_ai):
    wait_presets(client)
    first = ask(client, scenario_id=PRESET_A).json()
    second = ask(client, question="  ¿QUÉ pasa   si cierro esta calle? ", scenario_id=PRESET_A).json()
    assert first["cached"] is False
    assert second["cached"] is True and second["source"] == "llm"
    assert len(with_ai) == 1

    # otra pregunta u otro escenario no comparten caché
    assert ask(client, question="otra cosa", scenario_id=PRESET_A).json()["cached"] is False

    # un nuevo run DONE del escenario invalida
    new = client.post(f"{API}/scenarios/{PRESET_A}/runs", json={"force": True}).json()
    wait_done(client, new["id"])
    assert ask(client, scenario_id=PRESET_A).json()["cached"] is False


def test_fallback_answers_are_not_cached(client, monkeypatch):
    wait_presets(client)
    assert ask(client, scenario_id=PRESET_A).json()["source"] == "fallback"
    client.app.state.settings.ai_service_url = "http://ai.test"
    monkeypatch.setattr(service, "call_ai_service", lambda *a: dict(AI_OK))
    body = ask(client, scenario_id=PRESET_A).json()
    assert body["source"] == "llm" and body["cached"] is False


def test_ai_declines_question_is_llm_answer_not_fallback(client, with_ai, monkeypatch):
    wait_presets(client)

    def declined(*a):
        raise service.AiDeclined("Los semáforos no se pueden apagar en este catálogo")

    monkeypatch.setattr(service, "call_ai_service", declined)
    body = {"question": "apaga el semáforo", "zone_id": ZONE}
    res = client.post(f"{API}/assistant/ask", json=body).json()
    assert res["source"] == "llm" and res["cached"] is False
    assert res["answer"].startswith("Los semáforos no se pueden apagar")
    assert "elígelo en el mapa" in res["answer"]


def test_answer_for_unfinished_run_is_not_cached(client, with_ai, monkeypatch):
    wait_presets(client)
    created = client.post(
        f"{API}/scenarios",
        json={"zone_id": ZONE, "name": "Sin correr", "interventions": [{"type": "LANE_CLOSURE", "params": {"edge_id": "alameda_e1", "lane_index": 0}}]},
    ).json()
    pending = {**AI_OK, "answer": "La simulación sigue corriendo", "scenario_id": created["id"]}
    monkeypatch.setattr(service, "call_ai_service", lambda *a: dict(pending))
    assert ask(client).json()["cached"] is False
    assert ask(client).json()["cached"] is False  # «vuelve a preguntar» no queda pegado en caché
