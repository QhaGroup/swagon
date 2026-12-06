# swagon-service · Simulation Service

Servicio de simulación del gemelo digital de movilidad urbana (Hack Infra Futuro 2026, Track 02).
Recibe un escenario, ejecuta **SUMO** y devuelve las métricas. También expone el **agente IA** (OpenAI), que usa el simulador como herramienta.

**No guarda estado ni usa base de datos.** Guardar escenarios, resultados e historial es tarea del backend.

## Cómo correrlo

### Con Docker (recomendado: no necesitas SUMO instalado)

La imagen parte de la **imagen oficial de SUMO** (`ghcr.io/eclipse-sumo/sumo`) y le agrega Node 22.

```bash
cp .env.example .env
docker compose up                       # http://localhost:5002, se recarga al guardar
docker compose run --rm sim npm test    # tests dentro del contenedor
docker compose run --rm tools           # consola con las herramientas de SUMO (net2geojson, randomTrips...)
```

La primera vez tarda porque descarga la imagen de SUMO (más de 1 GB).

### Sin Docker

Necesitas Node 22 y, para el modo real, SUMO instalado (`SUMO_BIN`).

```bash
cp .env.example .env
npm install
npm run mock        # MOCK=1: responde con los JSON de mocks/, sin SUMO ni OpenAI
npm run dev         # modo real: necesita SUMO y los archivos de sumo/
npm test            # 38 tests (endpoints, traducción a SUMO, lectura de resultados, loop del agente)
```

### Imagen de producción (Render u otro)

```bash
docker build --target prod -t swagon-service .
docker run -p 5002:5002 --env-file .env swagon-service
```

En Render:
- **Tipo de servicio:** Docker. Se despliega la última etapa del Dockerfile (`prod`).
- **Health check:** `/health`.
- **Variables:** se configuran en el panel. El puerto lo pone Render en `PORT`.

### Versión de SUMO

La versión se fija en el `Dockerfile` (`SUMO_VERSION`). **Usa la misma versión en tu PC** para generar la red con `netedit` u `osmWebWizard`; si no coinciden, SUMO puede rechazar el `.net.xml`.

Para cambiarla:

```bash
docker compose build --build-arg SUMO_VERSION=v1_XX_0
```

## Integración con simulation-api: `POST /ask`

simulation-api (backend FastAPI, **fuente de verdad** de simulaciones, comparación e Impact Score) llama a este endpoint desde `POST /api/v1/assistant/ask`. Aquí **no se simula**: se leen los números de simulation-api y la IA solo interpreta y redacta.

```json
// Recibe
{ "question": "¿Qué pasa si bajo a 30 km/h esta calle?", "zone_id": "providencia-oriente", "selected_edge_id": "23350525#0", "scenario_id": null }
// Responde
{ "answer": "...", "scenario_id": "scn_f768bee2", "recommendation": { "text": "...", "scenario_id": "preset-..." }, "affected_edges": ["..."], "assumptions": [], "zone_id": null, "zone_status": null }
```

`zone_id` y `zone_status` (`READY` | `BUILDING` | `null`) son `null` mientras se responde en la zona pedida. Solo traen valor si la IA cambió de zona (`READY`, con el `zone_id` nuevo) o pidió preparar una (`BUILDING`). Diseño completo en `docs/santiago.md` §IA.

- **Con `scenario_id`:** lee `GET /scenarios/{id}/comparison` y explica (Impact Score, efectos secundarios, análisis viaje a viaje).
- **Sin `scenario_id`:** traduce la pregunta a una intervención del catálogo de simulation-api (`LANE_CLOSURE`, `BUS_LANE`, `SPEED_LIMIT`), crea el escenario allá, espera el run (~15–30 s) y lo explica.
- **Escala ciudad (sin `scenario_id`):** el paso de interpretación (JSON mode, igual que el resto del servicio: es lo más simple de probar con un cliente falso) extrae además la `comuna` si la hay. Decisión:
  1. Calle seleccionada, o nombrada y presente en la zona pedida → igual que antes.
  2. Calle nombrada que no está ahí → `GET /streets/search`. Varias comunas sin desempate → responde 200 con una pregunta de aclaración (lista de comunas), sin crear nada.
  3. Está en una zona `READY` (`zone_ids`) → usa esa zona (tramo con más pistas; con `allows_bus_lane` si es `BUS_LANE`) y devuelve `zone_id`.
  4. No hay zona → `POST /zones/explore` en el centro de la calle → `zone_status: "BUILDING"`, `zone_id` nuevo y un `answer` que pide volver a preguntar en ~2–3 min (también si la zona ya estaba `BUILDING`).
  5. `503 CITY_NOT_AVAILABLE` en search/explore → degrada a zona única (`422 STREET_NOT_FOUND` si la calle no está en la zona pedida).
- **Timeout del run:** se espera hasta 180 s (`runWaitMs`, bajo los 200 s de `APP_AI_TIMEOUT_S`); si no termina, responde con el `scenario_id` y que la simulación sigue corriendo, sin cifras.
- **Recomendación:** solo un escenario precargado de la zona *efectiva* con mejor score que el actual (se valida; IDs inventados se descartan).
- **Supuestos:** vacíos; los pone simulation-api (lista oficial de la zona).
- **Errores:** `422 QUESTION_NOT_SUPPORTED` (fuera del catálogo; simulation-api muestra el motivo), `422 STREET_NOT_FOUND` (calle que no existe en el índice), `503 AGENT_NOT_CONFIGURED` (sin `OPENAI_API_KEY`; simulation-api usa su resumen determinista).
- Variable: `SIMULATION_API_URL` (en el compose de la raíz: `http://simulation-api:8000/api/v1`).

Levantar todo junto desde la raíz del monorepo: `docker compose up --build` (necesita `ai-service/.env` con `OPENAI_API_KEY`).

## Endpoints

| Método | Ruta | Qué hace |
|---|---|---|
| GET | `/health` | Estado, zonas y redes cargadas |
| GET | `/catalog` | Zonas, y por zona: redes, perfiles horarios y semáforos. Más los tipos de intervención |
| GET | `/network?zone=providencia&network=base` | GeoJSON de la red (para el mapa) |
| GET | `/network/streets?q=leones&zone=providencia` | Busca calles por nombre (sin tildes ni "Av.") |
| POST | `/simulate` | `Scenario` → `SimulationResult` |
| POST | `/compare` | `{ base, proposed }` (dos `SimulationResult`) → `Comparison` |
| POST | `/agent` | `{ question, zone?, context: { currentScenario, baseResult } }` → respuesta del agente |

**`zone` es opcional en todo**: si no viene, se usa la zona por defecto (`DEFAULT_ZONE`, hoy `providencia`). Lo mismo con `network` (por defecto `base`) y `demandProfile` (el primero de la zona).

Errores: `{ "error": "CODIGO", "message": "..." }`, con 4xx o 5xx. Por ejemplo, `400 UNKNOWN_ID` para una zona, calle, pista o semáforo que no existe.

### Ejemplo

```bash
curl -s localhost:5002/simulate -H 'Content-Type: application/json' -d '{
  "scenarioId": "cierre-providencia", "zone": "providencia", "network": "base",
  "demandProfile": "punta_manana", "durationSec": 3600,
  "interventions": [{ "type": "CLOSE_EDGE", "edgeId": "38132609#0" }]
}'
```

## Diferencias con el contrato de PROYECTO.md (acordar con backend y frontend)

- **`POST /compare` es nuevo.** La comparación vive solo aquí, para que la IA y la tabla del frontend muestren los mismos números. El backend lo llama en vez de reimplementarlo.
- **`level` puede ser `"CLOSED"`**, para las calles cerradas.
- **`metrics.teleports`**: autos que SUMO tuvo que sacar porque se atascaron más de 300 s. Si sube, el escenario está atascando la red.
- **`metrics.truncatedTrips`**: viajes cuyo destino era una calle cerrada; SUMO los termina antes y los cuenta como llegados. Si es mayor que 0, la demora puede verse mejor de lo real. Con demanda solo en el borde de la zona es 0.
- **`500 EMPTY_SIMULATION`**: SUMO no cargó ningún auto (demanda vacía o inválida). Se responde como error, no como métricas en cero.
- **Zonas:** los escenarios aceptan `zone`, y `/network` acepta `?zone=` y `?network=`. `/catalog` agrega `zones` y `defaultZone`, y mantiene `networks` y `demandProfiles` (de la zona por defecto) por compatibilidad. Las respuestas de `/simulate` no cambian.
- **El GeoJSON puede traer puntos `{ tlsId }`** con los semáforos, para poder elegirlos en el mapa (`TLS_OFF`).
- **La comparación agrega** `maxQueueBase/Proposed`, `levelBase/Proposed`, deltas, `impact` (para ordenar) y `summary`. Las calles que existen en una sola red quedan con `null` en la otra.
- **`/agent` agrega** `assumptions` (supuestos de los datos) y `trace` (herramientas que usó, para mostrar los pasos en la demo). `recommendation` es `null` si ninguna alternativa mejoró.

## Cómo se mide (para que la comparación sea justa)

- **Semilla fija** (`SUMO_SEED`): el mismo escenario da siempre el mismo resultado, y las diferencias se deben a la intervención y no al azar.
- **Calentamiento** (`WARMUP_SEC`, 15 min por defecto): se simula, pero no se mide, porque la red parte vacía. La corrida dura `WARMUP_SEC + durationSec`.
- **`averageDelay` incluye los viajes que no terminaron.** Si no, un escenario que atasca la red parecería mejor.
- **`pendingTrips`** = autos en ruta + autos que no pudieron entrar al terminar la simulación.
- **`level`** compara la velocidad con el límite **vigente**: si se bajó a 30 km/h, se compara con 30. Las calles con muy poco tráfico quedan en `LOW`.
- **`maxQueue` por calle** es el máximo en el tiempo de la suma de las filas de sus pistas, dividida por 7,5 m por auto.
- **Caché en memoria:** un escenario ya simulado no se vuelve a correr mientras el servicio esté arriba.
- **Ruido de la simulación:** en Providencia, la misma demanda con 6 semillas distintas da una demora entre 94,1 y 95,3 s (±1,3 %). **Diferencias de demora menores a 2 % no son significativas.** El agente lo sabe y lo dice así.

## Zonas

Cada zona es una carpeta en `sumo/zones/<zona>/`. **Agregar una zona = generar su carpeta**; no se toca el código.

```
sumo/zones/providencia/
├── zone.json                 # ficha (a mano): nombre, centro, bbox, redes, perfiles, semáforos UOCT, fuentes
├── osm/
│   ├── providencia_bbox.osm.xml.gz   # mapa crudo de OpenStreetMap (para regenerar igual aunque OSM cambie)
│   └── typemap.typ.xml               # tipos de calle usados (velocidad urbana chilena)
├── networks/
│   ├── base.net.xml.gz       # red de SUMO: calles, pistas, cruces, semáforos
│   └── base.geojson          # la misma red como mapa (mismos IDs de calle)
└── demand/
    └── demand.rou.xml        # viajes (trips) desde y hacia el borde de la zona
```

### Crear o regenerar una zona

```bash
docker compose run --rm tools scripts/build-zone.sh providencia "-70.6114,-33.4244,-70.6006,-33.4154"
```

El bbox va en orden oeste, sur, este, norte. El script:
1. Descarga OpenStreetMap.
2. Convierte a red de SUMO, con nombres de calle y sin pedazos desconectados.
3. Exporta el GeoJSON.
4. Genera la demanda desde el borde y descarta los viajes imposibles.

Después hay que escribir el `zone.json` (se puede copiar el de `providencia`).

**Opciones del script:**
- `SKIP_DOWNLOAD=1` reutiliza el mapa ya descargado.
- `TRIP_PERIOD` controla el volumen (1,2 s entre viajes ≈ 3.000 autos/hora).
- `URBAN_SPEED_KMH` (50 por defecto) es la velocidad para calles sin límite en OpenStreetMap. Sin esto, SUMO asume 100 km/h en las avenidas.

### Reglas de la demanda

- **Debe empezar y terminar en el borde de la zona.** Si un viaje termina en una calle interior y esa calle se cierra, SUMO lo recorta y el cierre parece mejor de lo que es (`truncatedTrips` lo detecta). El script ya lo hace así.
- **Perfiles horarios:** van en `zone.json`. Hoy los tres usan `demand.rou.xml` con distinto factor (1,0 / 0,5 / 0,9). Si se generan demandas por perfil, basta cambiar `file`.
- **Si hay varias redes en una zona** (ej. una variante con una vía nueva), los orígenes y destinos deben existir en todas, para compararlas con la misma demanda.

### Probar con otras zonas sin tocar `sumo/`

`SUMO_DIR=/otra/carpeta`, con `zones/<zona>/` adentro.

### Providencia con Los Leones

- **Red:** 252 tramos con nombre, 30 semáforos; velocidades de OSM o 50 km/h.
- **Demanda:** 3.751 viajes base en 75 min, entrando y saliendo por el borde de la zona. El **volumen** está calibrado con Google (ver abajo); los orígenes y destinos siguen siendo sintéticos.

#### Calibración con Google Routes

`scripts/calibrate.py` ajusta el factor de volumen (`demandProfiles[].scale`) de cada horario:

1. Arma tramos de medición automáticamente: recorridos continuos de las avenidas principales, en cada sentido. Descarta los tramos donde Google toma otro camino.
2. Pide a Google Routes el tiempo **con tráfico** y **sin tráfico** de cada tramo, para un martes típico (08:00, 11:30 y 18:30).
3. Compara **congestión**, no tiempos absolutos. Google da tiempo con tráfico ÷ sin tráfico; SUMO da tiempo con la demanda ÷ con la red casi vacía. Incluso sin tráfico, en la calle real se anda más lento que en SUMO (peatones, buses, semáforos reales), así que forzar tiempos absolutos lleva la red al colapso.
4. Barre factores de 0.4 a 1.8 y elige el que mejor reproduce la congestión de Google. La mitad de los tramos ajusta y la otra mitad solo valida.

Resultado (martes 2026-12-08, 10 tramos válidos):

| Perfil | Factor | Error ajuste | Error validación |
|---|---|---|---|
| punta_manana (08:00) | 1.1 | 34 % | 29 % |
| valle (11:30) | 0.8 | 14 % | 12 % |
| punta_tarde (18:30) | 1.2 | 32 % | 45 % |

Cómo leer la tabla:
- El orden de los horarios es el esperado (valle < mañana < tarde), y en valle el modelo calza bien.
- En las puntas, Google ve congestión concentrada en ciertos sentidos (por ejemplo, Los Leones hacia el norte en la mañana) que una demanda uniforme desde el borde no reproduce.
- Mejorarlo requiere una matriz origen-destino (EOD) o conteos. El detalle por tramo queda en `zone.json → calibration`.

```bash
docker compose run --rm tools -c 'python3 scripts/calibrate.py providencia --date 2026-12-08 --corridors "Avenida Andrés Bello,Avenida Los Leones,Avenida Providencia,Avenida Nueva Providencia,Avenida Santa María,Avenida Suecia,Lota,Avenida Holanda"'
```
Necesita `GOOGLE_MAPS_API_KEY` en `.env` (Routes API habilitada). Cada corrida hace unas 36 consultas a Google y unas 40 simulaciones (~1,5 min).
- **Semáforo UOCT J001311** = `GS_cluster_1547127122_334697380_334697401` en SUMO.
- **Ojo:** en OpenStreetMap, **Av. Los Leones pasa bajo nivel (túnel)** en ese cruce, así que en SUMO no conecta con Providencia en superficie. Hay que confirmarlo en terreno; si no es así, corregirlo en OSM o en la red.
- **Tiempo:** cada simulación (15 min de calentamiento + 1 hora) tarda ~1,5 s dentro de Docker.

## Estructura

Sigue el esqueleto del equipo: **Route → Controller → Service**, con una carpeta por dominio.

```
server.js                  # carga la red a memoria y levanta el servidor (cierre ordenado con SIGTERM)
app.js                     # arma Express: CORS, JSON, logger, rutas, 404 y errores (los tests lo usan directo)
config/
  index.js                 # variables de entorno
  catalog.js               # redes, perfiles de demanda e intervenciones válidas
routes/
  index.js                 # monta todos los dominios
  <dominio>/<dominio>Routes.js
controllers/
  <dominio>/<dominio>.controller.js   # recibe req, llama al service, responde según el contrato
services/
  index.js                 # crea cada service una vez y conecta sus dependencias
  simulation/              # orquesta: validar → .add.xml → SUMO → resultados (caché en memoria)
  network/                 # red en memoria: calles, pistas, semáforos, GeoJSON, búsqueda
  catalog/                 # catálogo
  compare/                 # única implementación de la comparación
  agent/                   # agente: agent.service (loop), agent.tools (herramientas), agent.prompt
  health/                  # estado del servicio
libs/                      # integraciones con herramientas externas
  sumo/                    # netReader · scenarioBuilder · sumoRunner · resultParser
  openai.js                # cliente de OpenAI
validators/                # scenario · compare · agent
middlewares/               # requestLogger · notFound · errorHandler
utils/                     # response (ok/fail/send) · hash · text
mocks/                     # respuestas de ejemplo (MOCK=1)
tests/                     # node:test, sin dependencias extra
sumo/zones/                # una carpeta por zona (red, mapa, demanda, ficha)
scripts/build-zone.sh      # genera una zona desde OpenStreetMap (dentro de Docker)
runs/                      # una carpeta por corrida con los XML de SUMO (no se sube a git)
```

**Dominios:** `health`, `catalog`, `network`, `simulation`, `compare` y `agent`.

**Capas:**
- Los **services** devuelven `{ success, data }` o `{ success: false, status, error, message }`.
- Los **controllers** los traducen al contrato con `send()`.
- `libs/` no depende de los services: recibe todo por parámetro.

### Cómo agregar un endpoint

1. Si es un dominio nuevo, crear su carpeta en `routes/`, `controllers/` y `services/`, con los mismos nombres.
2. Escribir la lógica en el service y devolver `ok(data)` o `fail(status, 'CODIGO', 'mensaje')`.
3. Si recibe datos, agregar su validador en `validators/`.
4. En el controller, llamar al service y responder con `send(res, response)`, dentro de `try/catch` con `sendUnexpected`.
5. Si el service es nuevo, crearlo en `services/index.js`; montar la ruta en `routes/index.js`.
6. Agregar su test en `tests/`.

## Pendiente

- **Mejorar la calibración en horas punta:** reemplazar la demanda uniforme desde el borde por una matriz origen-destino (EOD 2012) o conteos de la UOCT.
- **Confirmar el túnel de Los Leones** en terreno.
- **Probar el agente con la API key** y ajustar el prompt con preguntas reales.
- **`TLS_OFF`** funciona en SUMO (sin avisos), pero aplica la prioridad del cruce y no exactamente la regla chilena de preferencia al de la derecha.

---

## Integración con simulation-api (próximo paso: `POST /ask`)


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
