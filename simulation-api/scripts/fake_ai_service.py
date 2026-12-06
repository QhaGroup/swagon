"""REEMPLAZO TEMPORAL del servicio de IA (el real lo construye César). No es la IA real.

Implementa el contrato `POST /ask` para probar el ciclo completo antes de que exista: consulta
`GET /scenarios/{id}/comparison` de simulation-api y devuelve una respuesta con plantilla.

    uvicorn scripts.fake_ai_service:app --port 8001      # desde simulation-api/
    python scripts/fake_ai_service.py

Env: SIMULATION_API_URL (default http://localhost:8000/api/v1).
Luego arrancar simulation-api con APP_AI_SERVICE_URL=http://localhost:8001.
"""

import json
import os
import urllib.request

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

SIMULATION_API_URL = os.environ.get("SIMULATION_API_URL", "http://localhost:8000/api/v1").rstrip("/")

# A propósito falso: sirve para comprobar que simulation-api lo reemplaza por los supuestos reales.
FAKE_ASSUMPTIONS = ["Calibrado con Google (dato inventado por la IA simulada: el backend lo reemplaza)."]

app = FastAPI(title="Fake AI service (stand-in)")


class Question(BaseModel):
    question: str
    zone_id: str
    selected_edge_id: str | None = None
    scenario_id: str | None = None


# `def` (threadpool): este servicio llama de vuelta a simulation-api mientras ella espera nuestra respuesta.
@app.post("/ask")
def ask(q: Question) -> dict:
    if not q.scenario_id:
        return {
            "answer": "[IA simulada] Selecciona una medida en el mapa o un escenario para que pueda explicarte su impacto.",
            "scenario_id": None,
            "recommendation": None,
            "affected_edges": [],
            "assumptions": FAKE_ASSUMPTIONS,
        }
    try:
        url = f"{SIMULATION_API_URL}/scenarios/{q.scenario_id}/comparison"
        with urllib.request.urlopen(url, timeout=10) as res:
            comp = json.loads(res.read())
    except Exception as exc:
        raise HTTPException(502, f"No pude obtener la comparación: {exc}")

    score = comp["impact_score"]
    worsened = [e["edge_id"] for e in comp["edge_impacts"] if e["effect"] == "worsened"]
    improved = [e["edge_id"] for e in comp["edge_impacts"] if e["effect"] == "improved"]
    reasons = "; ".join(score["rationale"][:2])
    return {
        "answer": (
            f"[IA simulada] Sobre «{q.question}»: «{comp['scenario']['name']}» tiene Impact Score "
            f"{score['score']}/100, riesgo {score['risk']}. {reasons}."
        ),
        "scenario_id": q.scenario_id,
        "recommendation": None,
        "affected_edges": (worsened + improved)[:5],
        "assumptions": FAKE_ASSUMPTIONS,
    }


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="0.0.0.0", port=8001)
