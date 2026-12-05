# simulation-api

Servicio de simulación del Digital Twin: FastAPI + SUMO. Orquesta escenarios, ejecuta simulaciones y entrega métricas y comparaciones.

Contrato: [`../contracts/simulation-api.yaml`](../contracts/simulation-api.yaml). Swagger en vivo: http://localhost:8000/docs

## Correr local

```bash
cd simulation-api
uv sync
uv run uvicorn app.main:app --reload     # http://localhost:8000
uv run pytest                            # tests
```

O desde la raíz del monorepo: `docker compose up --build simulation-api`.

## Configuración (variables `APP_*`)

| Variable | Default | Descripción |
|---|---|---|
| `APP_ENGINE` | `fake` | `fake` (resultados plausibles sin SUMO) o `sumo` |
| `APP_DATABASE_URL` | `sqlite:///./data/app.db` | SQLite local |
| `APP_FAKE_ENGINE_DELAY_S` | `3` | Cuánto "tarda" el engine fake |
| `APP_SIM_DURATION_S` | `900` | Segundos simulados |
| `APP_SUMO_ROOT` | `./sim-data/zones` | Red y demanda SUMO, una carpeta por zona |
| `APP_ZONES_DIR` | `app/data/zones` | Una carpeta por zona: `zone.json` + `map.json` + `traffic_lights.json` |

## Estructura

```
app/
├── main.py            # create_app(): wiring, lifespan, CORS
├── config.py          # Settings (env APP_*)
├── api/               # routers HTTP (delgados)
├── services/          # lógica: escenarios, runs (background), comparación + Impact Score
├── engine/            # SimulationEngine (abstracción) + fake + sumo
├── schemas.py         # modelos de la API (= contrato)
├── models.py          # tablas: scenarios, simulation_runs (JSON para intervenciones/métricas)
├── metrics.py         # catálogo de métricas (label, unidad, mejor = lower/higher) + pesos del score
├── catalog.py         # intervenciones soportadas + complejidad
├── zone.py            # ZoneRegistry: 3-5 zonas (mapa + semáforos)
└── data/zones/<id>/   # datos de ejemplo; se regeneran desde la red SUMO
docs/
├── sumo-getting-started.md
└── prompt-inicio.md
```

## Decisiones

- **Un solo proceso**, simulaciones en un `ThreadPoolExecutor`. Sin colas ni Redis.
- **Async con polling**: `POST /scenarios/{id}/runs` → `202`; `GET /runs/{id}` hasta `DONE`/`FAILED`.
- **Caché**: si un escenario ya tiene un run `DONE` (o en curso), se devuelve ese salvo `{"force": true}`.
- **Multi-zona**: cada zona es una carpeta; su baseline (`baseline-{zone_id}`) se crea y se simula al arrancar.
- **Impact Score determinista** (`services/comparison.py`): la IA lo explica, no lo calcula.
- **Efectos secundarios**: la comparación incluye `edge_impacts` (calles que mejoran/empeoran).
- **Engine fake determinista**: mismas intervenciones → mismos números. Es el respaldo de la demo.
- Las zonas `demo-*` y sus ids son de ejemplo. Cuando la red SUMO esté lista se reemplazan por los reales.

## Pendiente

- [ ] `SumoEngine` real (ver `app/engine/sumo.py` y `docs/sumo-getting-started.md`)
- [ ] `scripts/build_zone.py`: red SUMO → `zone.json` + `map.json` + `traffic_lights.json` (con `controlled_edges`)
- [ ] Escenarios del guion de demo precargados por zona (`scenarios.json`)
- [ ] Métricas por calle reales (`edgeData`)
- [ ] Trayectorias para animación (opcional)
- [ ] Webhook al backend de IA cuando termina un run (opcional)
