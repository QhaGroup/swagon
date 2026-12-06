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
uv run python scripts/explore_presets.py providencia-oriente [--write]   # rankea candidatos y arma el guion de demo
```

Genera `sim-data/zones/<id>/` (red, demanda, sumocfg) y `app/data/zones/<id>/` (lo que sirve la API).
Detalle en [`../docs/architecture.md`](../docs/architecture.md#4-sumo) y [`docs/sumo-getting-started.md`](docs/sumo-getting-started.md).

O desde la raíz del monorepo: `docker compose up --build simulation-api` (incluye SUMO; `INSTALL_SUMO=false` para una imagen liviana solo con engine fake). La red de cada zona (`sim-data/`) se monta como volumen y la base es PostgreSQL+PostGIS (servicio `postgres`) y las zonas exploradas viven en el volumen `sim-db`.

### Santiago urbano (zonas prioritarias y exploradas)

Una vez por máquina hay que generar la red de la ciudad (no se versiona; ~7 min la descarga + ~3 min de proceso):

```bash
uv run python scripts/build_city.py            # deja sim-data/city/ (red, índice de calles, comunas, SECTRA)
uv run python scripts/build_curated_zones.py   # reconstruye las zonas prioritarias desde esa red
```

Sin `sim-data/city/` la API sigue sirviendo las zonas versionadas, pero `GET /city`, `/streets/search` y
`POST /zones/explore` responden que la ciudad no está disponible. Alternativa: copiar `sim-data/city/` de otra
máquina. Diseño y límites en [`../docs/santiago.md`](../docs/santiago.md).

### Calibración con SECTRA

```bash
uv run python scripts/calibrate_zone.py --id providencia-oriente [--scale 0.6] [--refresh]
```

Reemplaza la demanda aleatoria de autos por una ajustada (routeSampler) a los flujos por tramo de la capa
*Flujo Vehicular en el Área Metropolitana de Santiago* (fuente **SECTRA**, publicada por el **Observatorio de
Ciudades UC**, licencia **CC BY-NC 4.0**: uso no comercial, citar la fuente). Cachea la descarga en
`sectra_flows.geojson` y deja `sectra_counts.xml` (objetivo) y `sectra_mismatch.xml` (error por edge). El
`cars.rou.xml` anterior queda en `cars.random.rou.xml`; la red y `buses.rou.xml` no se tocan.

⚠️ Vigencia: la capa se cargó en 2020 pero usa nombres anteriores a 2013 ("11 de Septiembre" = Nueva Providencia),
y `flujo_v_h` toma valores discretos (≈ múltiplos de 1111 veh/h): es una estimación por capacidad/pistas, no conteos
observados. Por eso se aplica `--scale 0.6` (con 1.0 la red se satura). Sirve para repartir la demanda entre ejes,
no como dato de tráfico real.

## Configuración (variables `APP_*`)

| Variable | Default | Descripción |
|---|---|---|
| `APP_ENGINE` | `auto` | `auto` (SUMO en zonas con red, fake en el resto o si SUMO no está), `fake` o `sumo` |
| `APP_SIM_TIMEOUT_S` | `600` | Máximo de segundos reales por simulación |
| `APP_SIM_REPLICATIONS` | `12` | Semillas por simulación SUMO (se promedian y dan el IC 95%) |
| `APP_KEEP_SIM_OUTPUTS` | `false` | Conservar los XML de SUMO de cada run (depuración) |
| `APP_DATABASE_URL` | `sqlite:///./data/app.db` | SQLite local, o PostgreSQL (`postgresql+psycopg://usuario:clave@host:5432/db`; también acepta `postgresql://`) |
| `APP_WORKER_MODE` | `embedded` | `embedded` (hilos de worker dentro de la API), `external` (la API solo encola; `python -m app.worker` en otro proceso, requiere PostgreSQL) u `off` |
| `APP_WORKER_SLOTS` | `2` | Trabajos simultáneos (cada run usa `APP_SIM_REPLICATIONS` procesos SUMO) |
| `APP_JOB_STALE_S` | `90` | Un trabajo RUNNING sin latido por más de esto se da por colgado (modo external) |
| `APP_DATA_DIR` | `./data` | Zonas exploradas en `<data_dir>/zones/<id>/` (en compose, volumen `sim-db`) |
| `APP_CITY_DIR` | `./sim-data/city` | Red ciudad: `city.net.xml.gz`, `city.json`, `streets.jsonl` (sin ellos: `/city` → `available:false`, `/zones/explore` → 503) |
| `APP_FAKE_ENGINE_DELAY_S` | `3` | Cuánto "tarda" el engine fake |
| `APP_SIM_WARMUP_S` | `900` | Calentamiento sin medir (la red parte vacía) |
| `APP_SIM_DURATION_S` | `1800` | Ventana de medición (s) |
| `APP_SIM_COOLDOWN_S` | `900` | Margen para que terminen los viajes medidos |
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
├── try_zone.py        # prueba rápida de intervenciones en una zona
└── explore_presets.py # busca intervenciones con efecto visible y escribe scenarios.json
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
- **Escenarios precargados**: `app/data/zones/<id>/scenarios.json` define el guion de demo. Al arrancar se crean como `preset-{zone_id}-{slug}` (`is_preset: true`) y se simulan después del baseline. Si cambian sus intervenciones se borran sus runs viejos; un preset inválido se ignora con un warning.
- **Caché con fingerprint**: cada run guarda un hash de la red + demanda de la zona. Si se recalibra la demanda, los resultados viejos dejan de servirse y la comparación exige baseline y propuesta con la misma versión (si no, `409`).
- **Réplicas**: cada simulación SUMO corre N semillas en paralelo y se promedia; sin eso, el ruido de la red saturada tapaba el efecto de las intervenciones (detalle en `docs/architecture.md`).
- **Impact Score determinista** (`services/comparison.py`): la IA lo explica, no lo calcula.
- **Comparación pareada por viaje** (`trip_analysis`): el promedio de la zona solo cuenta viajes terminados, así que una medida mala (ej. cerrar una pista) puede dejar vehículos atascados y *mejorar* el promedio (paradoja de Simpson / sesgo de composición). Por eso cada run guarda la duración de cada viaje por semilla y la comparación empareja el mismo vehículo en baseline y propuesto: viajes perdidos, mediana, % que empeora/mejora, desglose por autos/buses y calle de origen, y `warnings` deterministas. Es `null` en runs antiguos (el fingerprint cambió, así que se vuelven a simular al arrancar).
- **Efectos secundarios**: la comparación incluye `edge_impacts` (calles que mejoran/empeoran).
- **Engine fake determinista**: mismas intervenciones → mismos números. Es el respaldo de la demo.
- Las zonas `demo-*` ficticias quedaron solo para los tests; la API sirve las zonas reales de `app/data/zones/`.

## Asistente (`POST /api/v1/assistant/ask`)

El frontend envía `{question, zone_id, selected_edge_id?, scenario_id?}`; simulation-api lo reenvía a
`{APP_AI_SERVICE_URL}/ask` (servicio de IA) y devuelve su respuesta más `source` (`llm` | `fallback`) y `cached`.

- Variables: `APP_AI_SERVICE_URL` (vacío = sin IA) y `APP_AI_TIMEOUT_S` (default 20). En docker compose: `AI_SERVICE_URL`
  (IA en el host: `http://host.docker.internal:8001`).
- **Fallback determinista** si la IA no está configurada, tarda, falla o responde algo inválido: con `scenario_id`
  resume la comparación (score, razones, efectos secundarios, calles afectadas) y sugiere el preset con mejor score;
  sin `scenario_id` invita a elegir una medida.
- `assumptions` siempre vienen de `zone.json` (lista canónica de la zona), nunca de la IA.
- Caché en la tabla `assistant_answers`, solo respuestas `llm`; un nuevo run del escenario la invalida.
- La ruta es `def` (threadpool) porque la IA vuelve a llamar a esta API mientras esperamos.

Probar el ciclo completo sin la IA real (`scripts/fake_ai_service.py` es un reemplazo temporal):

```bash
uv run uvicorn scripts.fake_ai_service:app --port 8001      # terminal 1
APP_AI_SERVICE_URL=http://localhost:8001 uv run uvicorn app.main:app --port 8000   # terminal 2
curl -s localhost:8000/api/v1/assistant/ask -H 'content-type: application/json' \
  -d '{"question":"¿Qué pasa?","zone_id":"providencia-oriente","scenario_id":"<id>"}'
```

## Informe (`GET /api/v1/scenarios/{id}/report?format=pdf|html`)

Informe del escenario contra su baseline (resumen, mapa de impacto, métricas, calles, análisis por viaje, supuestos).
`html` siempre funciona; `pdf` (default) se renderiza con WeasyPrint desde el mismo HTML y se descarga como
`swagon-<nombre>.pdf`. Sin las librerías del sistema responde 501 `PDF_UNAVAILABLE`. Baseline -> 422, sin run terminado -> 409.

- **Iterar el diseño**: abrir `http://localhost:8000/api/v1/scenarios/<id>/report?format=html` en el navegador y recargar.
- **PDF**: en Docker funciona (el Dockerfile instala pango). En el Mac solo con `brew install pango`.
- **Dónde está**: `app/reports/templates/report.html.j2` + `report.css` (se inlinea al renderizar). El contrato de
  variables está en el comentario al inicio de la plantilla; el HTML de un diseñador puede reemplazarla mientras
  use esas variables. Datos en `app/reports/data.py`, mapa SVG en `app/reports/map_svg.py`.
- La explicación es el resumen determinista del asistente (no llama a la IA externa).

## Pendiente

- [x] `SumoEngine` real
- [x] `scripts/build_zone.py` y `scripts/try_zone.py`
- [x] Métricas por calle reales (`edgeData`)
- [ ] Elegir las 3-5 zonas definitivas y calibrar demanda por zona
- [x] Escenarios del guion de demo precargados por zona (`scenarios.json`)
- [ ] Trayectorias para animación (opcional)
- [ ] Webhook al backend de IA cuando termina un run (opcional)
