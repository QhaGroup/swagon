# Swagon a escala Santiago: diseño técnico

Estado: en implementación (rama `feat/santiago`). Este documento es el acuerdo entre backend (`simulation-api`),
datos (pipeline de zonas) e IA (`ai-service`). Si algo cambia, se cambia aquí primero.

## Idea

No se simula toda la ciudad vehículo a vehículo en cada pregunta (horas por réplica). Se simula **por zonas
de ~1–4 km² recortadas de una red única de Santiago urbano**:

```
 una vez (pipeline, horas)                    a pedido (minutos)
 ─────────────────────────                    ───────────────────
 OSM Santiago ─► netconvert ─► city.net.xml ─┬─► recorte bbox ─► calibración SECTRA ─► zona ─► baseline
 comunas OSM  ─► índice de calles (streets)  │     (netconvert       (routeSampler,          (archivos)   (SUMO)
 SECTRA AMS   ─► flujos de toda la ciudad ───┘      --keep-edges.in-geo-boundary)
```

- **Zonas prioritarias (`kind: curated`)**: precalculadas, versionadas en el repo, con escenarios precargados.
  Hoy `providencia-oriente` (se mantiene tal cual: sus IDs los usa el front) + 4 nuevas.
- **Zonas exploradas (`kind: explored`)**: cualquier punto de Santiago urbano. `POST /zones/explore` encola su
  construcción (recorte + calibración + baseline). Mientras se construye, la zona existe con `status: BUILDING`.
- Como todas salen de la misma red ciudad, **los `edge_id` son los mismos en todas las zonas** (IDs de OSM vía
  netconvert): el índice de calles sirve para toda la ciudad. Excepción: `providencia-oriente` (red propia previa).
- Todo lo demás no cambia: escenarios, runs, comparación, Impact Score, viaje a viaje, asistente e informe
  operan sobre una zona.

Límites que se declaran (FAQ): el tráfico que se desvía fuera de la zona no se ve; la demanda es SECTRA
(estimación por capacidad, no conteos); semáforos generados por SUMO, no los programas de la UOCT.

## Disposición de datos

```
simulation-api/sim-data/city/                (NO se versiona: lo genera scripts/build_city.py)
  osm/                                       descargas OSM por teselas (cache)
  city.net.xml.gz                            red SUMO de Santiago urbano
  comunas.geojson                            límites comunales (OSM admin_level=8)
  sectra_flows.geojson                       capa SECTRA completa (AMS)
  streets.jsonl                              índice de calles (una línea por edge, ver abajo)
  city.json                                  {bbox, built_at, osm_date, edges, version}

simulation-api/app/data/zones/<zone_id>/     zonas prioritarias (versionadas): zone.json, map.json,
                                             traffic_lights.json, scenarios.json
simulation-api/sim-data/zones/<zone_id>/     red + demanda SUMO de cada zona prioritaria (versionado como hoy)

<APP_DATA_DIR>/zones/<zone_id>/              zonas exploradas: MISMO layout que arriba juntos
                                             (zone.json, map.json, traffic_lights.json, osm.sumocfg, net, rutas)
```

`streets.jsonl` (una línea por edge de la red ciudad, solo edges con nombre y para autos):

```json
{"edge_id": "23350525#0", "name": "Avenida Andrés Bello", "comuna": "Providencia",
 "lanes": 3, "speed_kmh": 50, "highway": "primary", "allows_bus_lane": true,
 "center": [-70.6051, -33.4201], "length_m": 120.4}
```

## Interfaz del constructor de zonas (`app/zonebuild`)

Contrato entre el pipeline de datos y el backend. El backend (worker) llama; el pipeline implementa.

```python
# app/zonebuild/__init__.py
@dataclass(frozen=True)
class ZoneBuildSpec:
    zone_id: str
    name: str
    bbox: tuple[float, float, float, float]   # (min_lon, min_lat, max_lon, max_lat)
    kind: Literal["curated", "explored"]

def build_zone(spec, city_dir: Path, out_dir: Path, on_progress: Callable[[float, str], None]) -> ZoneBuildResult
def city_available(city_dir: Path) -> bool
```

- Escribe en `out_dir` el layout completo de una zona (archivos de API + SUMO). Escribe primero en un directorio
  temporal y renombra al final (atómico): una zona a medias nunca es visible.
- No corre el baseline: lo encola el backend como un run normal del escenario `baseline-<zone_id>`.
- Lanza `ZoneBuildError(code, message)` con `code` en `OUTSIDE_CITY | NO_ROADS | CALIBRATION_FAILED | BUILD_FAILED`.
- Tamaño: lado entre 800 m y **2.000 m** (`EXPLORE_MIN_SIDE_M`, `EXPLORE_MAX_SIDE_M`); por defecto 1.500 m. El máximo bajó de 2.500 m según los benchmarks.

## Backend (`simulation-api`)

- **PostgreSQL 16 + PostGIS** en docker-compose (`postgis/postgis`). SQLite sigue soportado para tests y para
  levantar rápido (`APP_DATABASE_URL`). Migraciones: `create_all` + `ALTER` simples como hoy (sin Alembic).
- **Cola en la base de datos**: los runs `PENDING` y las construcciones de zona son trabajos. Un worker los toma con
  `SELECT … FOR UPDATE SKIP LOCKED` (PostgreSQL) o con un lock en proceso (SQLite).
  `APP_WORKER_MODE=embedded` (hilos dentro de la API, por defecto: un solo contenedor, sirve en Railway) |
  `external` (la API solo encola; `python -m app.worker` en otro contenedor) | `off`.
  `APP_WORKER_SLOTS` = trabajos simultáneos (cada run usa `sim_replications` procesos SUMO).
- **Zonas en la base**: tabla `zones` (id, name, kind, status, bbox, center, error, timestamps). Las prioritarias se
  registran al arrancar desde `app/data/zones`. El registro en memoria se refresca cuando una zona pasa a `READY`.
- **Índice de calles**: tabla `streets` cargada desde `streets.jsonl` (PostGIS: geometría punto + índice; búsqueda
  por nombre normalizado sin tildes, `pg_trgm` si está disponible). En SQLite: búsqueda simple por `LIKE`.

### Cambios al contrato (todos aditivos; `info.version` 0.6.0)

`ZoneInfo` agrega (opcionales, con default para no romper al front):
- `kind: "curated" | "explored"` (default `curated`)
- `status: "BUILDING" | "READY" | "FAILED"` (default `READY`)
- `area_km2: number`
- `build: ZoneBuild | null`: `{progress: 0..1, stage: string, error: Error | null, started_at, finished_at}`

`GET /zones` lista solo `READY` por defecto; `?status=all` incluye las que se construyen o fallaron.

Nuevos endpoints:

| Método y ruta | Qué hace |
|---|---|
| `GET /zones/{zone_id}` | Una zona (cualquier estado). 404 si no existe |
| `POST /zones/explore` | Body `{center: [lon, lat], side_m?: 1500, name?: string}`. Si una zona `READY` o `BUILDING` ya contiene el punto con margen ≥ 300 m, responde **200** con esa zona. Si no, crea una `explored` y responde **202** con `ZoneInfo` (`status: BUILDING`). 422 `OUTSIDE_CITY` si el punto está fuera de la red ciudad; 503 `CITY_NOT_AVAILABLE` si no se construyó la red ciudad |
| `GET /streets/search?q=&comuna=&near=lon,lat&limit=10` | Calles de toda la ciudad agrupadas por (nombre, comuna): `[{name, comuna, center, edge_ids (máx 20), lanes_max, allows_bus_lane, zone_ids}]`. `zone_ids` = zonas `READY` cuyo bbox contiene el centro de la calle |
| `GET /city` | `{available, bbox, comunas: [nombre], zones: n}` |

El nombre de una zona explorada por defecto: «<calle principal> · <comuna>» (calle con más pistas cerca del centro).

`AssistantQuestion` sin cambios. `AssistantAnswer` agrega (opcionales):
- `zone_id: string | null`: zona en la que se respondió (puede diferir de la pedida si la IA cambió de zona).
- `zone_status: "READY" | "BUILDING" | null`: `BUILDING` cuando la IA pidió preparar una zona nueva; `answer`
  explica que tarda ~2–3 min y que vuelva a preguntar.

### Decisiones de implementación del backend

- **READY al terminar la construcción**, sin esperar al baseline: el backend crea `baseline-<id>` (y los presets de la
  zona si trae `scenarios.json`) y los encola como runs normales. Comparar antes de que termine → 409 `RUN_NOT_DONE`.
- Mapa, semáforos y escenarios de una zona `BUILDING`/`FAILED` → 409 `ZONE_NOT_READY` (nuevo código, aditivo).
  Zona inexistente sigue siendo 404 (422 en `POST /scenarios`, como siempre).
- `GET /streets/search` sin índice cargado → **503 `CITY_NOT_AVAILABLE`** (no lista vacía: distingue «sin datos» de
  «sin coincidencias»). `q` es obligatorio (2 a 100 caracteres), `limit` 1 a 50.
- `GET /city`: `available` = existen `city.net.xml.gz` y `city.json` en `APP_CITY_DIR`; `comunas` sale del índice de calles.
- **Dedupe de `POST /zones/explore`**: entre las zonas `READY`/`BUILDING` (incluidas las prioritarias) se elige la que deja
  el punto más adentro; si el margen al borde es ≥ 300 m, 200 con esa zona. `OUTSIDE_CITY` se decide con el `bbox` de
  `city.json` (el constructor puede además fallar la zona con el mismo código).
- **Cola**: tabla `jobs` (`QUEUED|RUNNING|DONE|FAILED`, `locked_at` como latido cada 15 s). Con `embedded`, al arrancar
  se marcan FAILED todos los RUNNING (no hay otro worker vivo) y los QUEUED se conservan y se ejecutan (antes los
  runs PENDING se perdían en cada reinicio). Con `external`, la API no toca los RUNNING y el worker solo da por
  colgado lo que lleva más de `APP_JOB_STALE_S` (90 s) sin latido. Varios procesos requieren PostgreSQL.
- Zona colgada (worker muerto mientras construía) → `FAILED` con `BUILD_FAILED`; se puede volver a explorar el punto.
- `AssistantAnswer.zone_id`/`zone_status` los fija el backend contra la base (la IA solo propone `zone_id`); una
  respuesta `BUILDING` no se cachea y su `assumptions` va vacío (la zona aún no tiene supuestos propios).
- `streets.jsonl` se recarga al arrancar solo si cambió su hash (sha1 del archivo, guardado en la tabla `meta`).
- SUMO resuelve la red en `APP_SUMO_ROOT/<id>` y, si no está, en `APP_DATA_DIR/zones/<id>`.

## IA (`ai-service`, `POST /ask`)

1. Si la pregunta nombra una calle (o un lugar) que no está en la zona pedida: `GET /streets/search`.
   - Varias comunas con ese nombre y nada que desempate → responde preguntando cuál (sin crear nada).
   - La calle está en una zona `READY` → trabaja en esa zona (`zone_id` en la respuesta).
   - No hay zona → `POST /zones/explore` en el centro de la calle → responde `zone_status: BUILDING`.
2. Con zona lista: igual que hoy (interpreta → crea escenario → corre → explica). Las alternativas que puede
   recomendar son los presets de **esa** zona; si no tiene, `recommendation: null`.
3. Timeouts: crear + simular puede tardar más en zonas grandes. Si el run no termina en ~180 s (12 réplicas de 1 h simulada), responde con el
   `scenario_id` y "la simulación sigue corriendo, pregunta de nuevo en un momento" (no inventa resultados).
4. Sin cambios en la regla: los números los calcula simulation-api; la IA solo interpreta y redacta.

## Benchmarks

Medidos en un MacBook M1 Pro (8 núcleos, 16 GB), SUMO 1.29, demanda SECTRA con escala adaptativa. Un lado cuadrado,
centrado en Alameda (denso, centro) y Plaza de Maipú (periferia). Scripts: `scripts/bench_zonebuild.py`, `scripts/bench_long.py`.

Red ciudad (`build_city.py`): descarga Geofabrik ~7 min (353 MB); recorte+filtro OSM 8 s; comunas 7 s; SECTRA 17 págs.
~10 s; **netconvert 80–140 s, 1,7 GiB de RAM**; índice de calles 18 s; total ≈ 2–3 min sin descarga. 307.738 edges
(288.351 con nombre), `city.net.xml.gz` 114 MB, `streets.jsonl` 61 MB.

Construcción de zona (`build_zone`) y run actual (900 s, 3 réplicas en paralelo):

| Zona | Lado | Edges | Semáf. | Autos | Build (s) | Recorte (s) | Calibr. (s) | 1 réplica (s) | 3 réplicas (s) | Teleports/réplica | Pendientes (3 rép.) |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Alameda | 1.000 | 168 | 36 | 2.207 | 28 | 18 | 8 | 2 | 4 | 3 | 613 |
| Alameda | 1.500 | 363 | 85 | 4.408 | 38 | 18 | 18 | 4 | 7 | 12 | 1.439 |
| Alameda | 2.000 | 775 | 154 | 6.968 | 68 | 18 | 47 | 10 | 13 | 33 | 2.628 |
| Alameda | 2.500 | 1.242 | 209 | 9.361 | 106 | 18 | 85 | 18 | 22 | 31 | 3.758 |
| Maipú | 1.000 | 376 | 14 | 2.432 | 25 | 19 | 4 | 3 | 5 | 64 | 894 |
| Maipú | 1.500 | 989 | 26 | 2.995 | 36 | 18 | 15 | 4 | 7 | 21 | 985 |
| Maipú | 2.000 | 1.892 | 37 | 7.103 | 44 | 20 | 23 | 15 | 21 | 169 | 3.883 |
| Maipú | 2.500 | 3.170 | 49 | 8.432 | 65 | 18 | 44 | 26 | 36 | 232 | 4.789 |

Versión larga (propuesta `feat/sim-rigor`: 3.600 s simulados, 8 réplicas). Para modelarla se repitió 4 veces la demanda
de 900 s (demanda sostenida), 1 réplica y 8 réplicas **realmente en paralelo** (8 núcleos, no extrapolado):

| Zona | Lado | 3.600 s, 1 réplica (s) | 3.600 s, 8 réplicas (s) |
|---|---|---|---|
| Alameda | 1.000 | 15 | 44 |
| Alameda | 1.500 | 27 | 107 |
| Alameda | 2.000 | 200 | 213 |
| Alameda | 2.500 | 248 | 444 |
| Maipú | 1.000 | 28 | 57 |
| Maipú | 1.500 | 44 | 97 |
| Maipú | 2.000 | no medido (cortado) | no medido |
| Maipú | 2.500 | no medido | no medido |

Lectura:
- Construir una zona de 1.500 m toma ~35–40 s (la mitad es cargar la red ciudad para recortarla); 2.000 m, 45–70 s.
- Con 8 réplicas en 8 núcleos el costo no es 1/8: es ~3–4× el de una réplica (memoria y núcleos eficientes/de
  rendimiento mezclados). Hasta 1.500 m una corrida de 3.600 s × 8 réplicas queda en 1,5–2 min; a 2.000 m ~3,5 min
  (Alameda) y a 2.500 m ~7 min.
- Los teleports suben con el tamaño (hasta 232/réplica a 2.500 m en Maipú, ~3 % de los autos): la red de borde
  se satura. Por eso **máximo 2.000 m, por defecto 1.500 m** (`app/zonebuild/__init__.py`).
- La zona de Alameda de 1.500 m ya necesita escala 0,33 sobre SECTRA para que la red absorba la demanda.
- Medición de 900 s con 3 réplicas: el run (4–21 s) es mucho menor que la construcción; los costos de producción
  los domina el run largo.

Configuración final (main tras `feat/sim-rigor`: 900 s calentamiento + 1.800 s medición + 900 s margen, **12
réplicas**, escala SECTRA adaptativa desde 0,4), zonas prioritarias de 1.800 m, mismo M1 Pro, sin otra carga:

| Zona | Edges | Semáf. | Autos (1 h) | Build (s) | Run 12 réplicas (s) | Búsqueda de presets (s) |
|---|---|---|---|---|---|---|
| centro-alameda | 575 | 121 | 21.933 | 216 | 126 | 392 |
| plaza-italia | 754 | 65 | 25.997 | 117 | — | 434 |
| las-condes-el-golf | 634 | 41 | 13.247 | 61 | 48 | 158 |
| maipu-centro | 1.476 | 29 | 13.429 | 93 | — | 350 |

El peor caso medido (centro-alameda, 126 s) queda bajo la espera de la IA (`RUN_WAIT_MS` = 180 s). Si los dos
slots del worker corren a la vez, cada run puede tardar hasta el doble: la IA responde entonces "sigue
corriendo" con el `scenario_id` y no inventa números.

## Producción (Railway)

Ver `docs/faq.md` §Producción. Resumen: un servicio `simulation-api` (API + worker embebido, con volumen para la
red ciudad y las zonas exploradas), `ai-service` y el PostgreSQL de Railway (o la imagen PostGIS). Los volúmenes
de Railway se montan en un solo servicio: por eso el worker va embebido en la API por defecto.
