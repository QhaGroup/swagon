# frontend

Mapa de la zona, creación de escenarios, ejecución de simulaciones y visualización de resultados.

## Integración

- simulation-api: `http://localhost:8000/api/v1`. Contrato en [`../contracts/simulation-api.yaml`](../contracts/simulation-api.yaml)
- Mock sin backend: `npx @stoplight/prism-cli mock ../contracts/simulation-api.yaml`
- ai-service: por definir

Flujo: `GET /map` → `GET /interventions/catalog` → `POST /scenarios` → `POST /scenarios/{id}/runs` → polling `GET /runs/{id}` → `GET /scenarios/{id}/comparison`.
