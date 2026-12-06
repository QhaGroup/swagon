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

## Mapa base y teselas

El mapa usa teselas vectoriales de OpenFreeMap (datos de OpenStreetMap). `public/tiles/` trae una copia de la zona, más liviana (~70 KB por tesela en vez de ~400 KB, comprimida) y **sin nada que el estilo no dibuje**: cada objeto se evalúa contra los filtros reales de las capas y solo se descarta lo invisible. Si falta una tesela (otra zona, otro zoom), se pide al servidor público; el mapa nunca queda en blanco.

    npm run tiles                                  # regenera la zona por defecto
    npm run tiles -- --bbox=oeste,sur,este,norte   # otra zona (p. ej. otra comuna de Santiago)

Hay que regenerarlas cuando cambian las capas del mapa (`src/map/theme.ts`, `src/map/context.ts`): una capa nueva que lea un dato que no está en las teselas no mostraría nada. La prueba `teselas.test.ts` revisa que los archivos estén completos.

## Integración

- simulation-api: `http://localhost:8000/api/v1`. Contrato en [`../contracts/simulation-api.yaml`](../contracts/simulation-api.yaml)
- Mock sin backend: `npx @stoplight/prism-cli mock ../contracts/simulation-api.yaml`
- ai-service: por definir

Flujo: `GET /zones` → `GET /zones/{zone_id}/map` → `GET /interventions/catalog` → `POST /scenarios` → `POST /scenarios/{id}/runs` → polling `GET /runs/{id}` → `GET /scenarios/{id}/comparison` (métricas + Impact Score + `edge_impacts` para pintar en el mapa qué calles mejoran/empeoran).

Escenarios precargados del guion de demo: `GET /scenarios?zone_id={id}` y filtrar `is_preset: true`. Ya vienen simulados al arrancar la API, así que su comparación responde al tiro.

Zonas: usar `GET /zones` (no hardcodear ids). Hoy existe `providencia-oriente` con red real de OSM; las zonas `demo-*` ya no se sirven.

Ver el guion de demo en [`../docs/product-brief.md`](../docs/product-brief.md).

## Pendiente
- ai-service: la pregunta en texto se interpreta hoy por reglas (`src/ask.ts`).
- El periodo (punta mañana, mediodía, tarde) solo funciona con datos ficticios.
- `src/data/buses.json` va vacío hasta revisar las condiciones de uso del GTFS.
- Los componentes de `src/components/reactbits/` tienen licencia propia (ver `LICENSE.md` en esa carpeta).

