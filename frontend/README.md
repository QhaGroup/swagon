# frontend

Mapa de la zona, creación de escenarios, ejecución de simulaciones y visualización de resultados.

## Integración

- simulation-api: `http://localhost:8000/api/v1`. Contrato en [`../contracts/simulation-api.yaml`](../contracts/simulation-api.yaml)
- Mock sin backend: `npx @stoplight/prism-cli mock ../contracts/simulation-api.yaml`
- ai-service: por definir

Flujo: `GET /zones` → `GET /zones/{zone_id}/map` → `GET /interventions/catalog` → `POST /scenarios` → `POST /scenarios/{id}/runs` → polling `GET /runs/{id}` → `GET /scenarios/{id}/comparison` (métricas + Impact Score + `edge_impacts` para pintar en el mapa qué calles mejoran/empeoran).

Zonas: usar `GET /zones` (no hardcodear ids). Hoy existe `providencia-oriente` con red real de OSM; las zonas `demo-*` ya no se sirven.

Ver el guion de demo en [`../docs/product-brief.md`](../docs/product-brief.md).
