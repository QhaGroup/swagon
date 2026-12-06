# frontend

Mapa de la zona, creación de escenarios, ejecución de simulaciones y visualización de resultados.

React + TypeScript + Vite + MapLibre.

    npm install
    npm run dev      # http://localhost:5173
    npm run build

Por defecto usa datos ficticios. Para el backend real: copiar `.env.example` a `.env` y poner `VITE_USE_MOCK=false`.

- `src/api/`  cliente real, simulado y tipos generados desde el contrato
- `src/map/`  MapLibre
- `src/components/`  componentes reutilizables
- Actualizar tipos: `npx openapi-typescript ../contracts/simulation-api.yaml -o src/api/schema.d.ts`

## Integración

- simulation-api: `http://localhost:8000/api/v1`. Contrato en [`../contracts/simulation-api.yaml`](../contracts/simulation-api.yaml)
- Mock sin backend: `npx @stoplight/prism-cli mock ../contracts/simulation-api.yaml`
- ai-service: por definir

Flujo: `GET /map` → `GET /interventions/catalog` → `POST /scenarios` → `POST /scenarios/{id}/runs` → polling `GET /runs/{id}` → `GET /scenarios/{id}/comparison`.

## Pendiente con backend
- `schedule` no existe en el contrato (el frontend lo envía como campo extra); falta caso base por horario.
- Semáforo apagado (`TLS_OFF`) y endpoint de IA.
- Zona: el mapa de ejemplo es la Alameda; la demo es Providencia / Los Leones.
