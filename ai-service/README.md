# ai-service

Agente IA que explica los resultados de las simulaciones y recomienda alternativas.

## Integración con simulation-api

- Base URL: `SIMULATION_API_URL` (en Docker Compose: `http://simulation-api:8000/api/v1`)
- Contrato: [`../contracts/simulation-api.yaml`](../contracts/simulation-api.yaml)

Endpoints más útiles para el agente:

| Endpoint | Uso |
|---|---|
| `GET /scenarios/{id}/comparison` | Baseline vs propuesto, con unidades, deltas e intervenciones legibles (`summary`) |
| `GET /interventions/catalog` | Qué tipos de intervención existen |
| `GET /map` | Calles y semáforos intervenibles (ids + nombres) |
| `GET /traffic-lights/{id}` | Fases de un semáforo |
| `POST /scenarios` + `POST /scenarios/{id}/runs` + `GET /runs/{id}` | Que el agente pruebe su propia recomendación |
