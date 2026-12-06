# simulation-api

Servicio de simulación del Digital Twin: FastAPI + SUMO. Orquesta escenarios, ejecuta simulaciones y entrega métricas y comparaciones.

Contrato: [`../contracts/simulation-api.yaml`](../contracts/simulation-api.yaml). Swagger en vivo: http://localhost:8000/docs

## Correr local

```bash
cd simulation-api
uv sync --extra sumo                     # incluye SUMO (sin --extra sumo: solo engine fake)
uv run uvicorn app.main:app --reload     # http://localhost:8000
uv run pytest                            # tests (los de SUMO se saltan si no está instalado)
```

## Zonas (SUMO)

```bash
# bbox = línea "Box" de bboxfinder.com (oeste,sur,este,norte). Ojo: --bbox=... con "="
uv run python scripts/build_zone.py --id providencia-oriente --name "Providencia Oriente" \
    --bbox=-70.6120,-33.4240,-70.5995,-33.4160 [--cars-per-hour 4000]
uv run python scripts/try_zone.py providencia-oriente   # 4 intervenciones de prueba + comparación
```

Genera `sim-data/zones/<id>/` (red, demanda, sumocfg) y `app/data/zones/<id>/` (lo que sirve la API).
Detalle en [`../docs/architecture.md`](../docs/architecture.md#4-sumo) y [`docs/sumo-getting-started.md`](docs/sumo-getting-started.md).

O desde la raíz del monorepo: `docker compose up --build simulation-api`.

## Configuración (variables `APP_*`)

| Variable | Default | Descripción |
|---|---|---|
| `APP_ENGINE` | `auto` | `auto` (SUMO en zonas con red, fake en el resto o si SUMO no está), `fake` o `sumo` |
| `APP_SIM_TIMEOUT_S` | `180` | Máximo de segundos reales por simulación |
| `APP_KEEP_SIM_OUTPUTS` | `false` | Conservar los XML de SUMO de cada run (depuración) |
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
├── engine/            # SimulationEngine + FakeEngine + SumoEngine + AutoEngine
├── schemas.py         # modelos de la API (= contrato)
├── models.py          # tablas: scenarios, simulation_runs (JSON para intervenciones/métricas)
├── metrics.py         # catálogo de métricas (label, unidad, mejor = lower/higher) + pesos del score
├── catalog.py         # intervenciones soportadas + complejidad
├── zone.py            # ZoneRegistry: 3-5 zonas (mapa + semáforos)
└── data/zones/<id>/   # datos de ejemplo; se regeneran desde la red SUMO
scripts/
├── build_zone.py      # bbox -> zona simulable (OSM, netconvert, demanda, JSON para la API)
└── try_zone.py        # prueba rápida de intervenciones en una zona
sim-data/zones/<id>/   # red + demanda SUMO por zona
tests/fixtures/zones/  # zonas demo-* ficticias, solo para tests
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
- Las zonas `demo-*` ficticias quedaron solo para los tests; la API sirve las zonas reales de `app/data/zones/`.

## Pendiente

- [x] `SumoEngine` real
- [x] `scripts/build_zone.py` y `scripts/try_zone.py`
- [x] Métricas por calle reales (`edgeData`)
- [ ] Elegir las 3-5 zonas definitivas y calibrar demanda por zona
- [ ] Escenarios del guion de demo precargados por zona (`scenarios.json`)
- [ ] Trayectorias para animación (opcional)
- [ ] Webhook al backend de IA cuando termina un run (opcional)
