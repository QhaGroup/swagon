# ai-service

Agente IA que explica los resultados de las simulaciones y recomienda alternativas.

## Integración con simulation-api

- Base URL: `SIMULATION_API_URL` (en Docker Compose: `http://simulation-api:8000/api/v1`)
- Contrato: [`../contracts/simulation-api.yaml`](../contracts/simulation-api.yaml)

Endpoints más útiles para el agente:

| Endpoint | Uso |
|---|---|
| `GET /scenarios/{id}/comparison` | Baseline vs propuesto: métricas con unidades, `impact_score` (con `rationale`) y `edge_impacts` (efectos secundarios por calle) |
| `GET /zones` | Zonas disponibles y su baseline |
| `GET /interventions/catalog` | Tipos de intervención y su complejidad |
| `GET /zones/{zone_id}/map` | Calles y semáforos intervenibles (ids + nombres) |
| `GET /zones/{zone_id}/traffic-lights/{id}` | Fases de un semáforo y qué calles controla |
| `POST /scenarios` + `POST /scenarios/{id}/runs` + `GET /runs/{id}` | Que el agente pruebe su propia recomendación |

**Importante:** el `impact_score` es determinista y lo calcula simulation-api. El agente debe **explicarlo**, no recalcularlo ni contradecirlo.
