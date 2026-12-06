# Arquitectura de Swagon

Swagon es un Digital Twin de movilidad urbana. El usuario propone una intervención vial, **simulation-api** la simula con **SUMO** sobre una red real de **OpenStreetMap**, la compara contra la situación actual y el **ai-service** explica los resultados y propone alternativas.

> Si algo de aquí contradice a [faq.md](faq.md), manda el FAQ.

Contexto de producto, persona y guion de demo: [product-brief.md](product-brief.md).

---

## 1. Componentes

```mermaid
flowchart LR
    U([Usuario]) --> FE[frontend<br/>React + MapLibre]

    FE -- "REST /api/v1<br/>zonas, escenarios, runs,<br/>comparación, informe, asistente" --> SIM[simulation-api<br/>FastAPI]
    SIM -- "POST /ask<br/>(si APP_AI_SERVICE_URL)" --> AI[ai-service<br/>Express + LLM]
    AI -- "REST /api/v1<br/>lee comparación, crea y simula" --> SIM

    SIM --> DB[(SQLite<br/>scenarios, simulation_runs)]
    SIM --> ZF["app/data/zones/&lt;id&gt;/<br/>zone.json, map.json,<br/>traffic_lights.json"]
    SIM -- "TraCI<br/>1 proceso por run" --> SUMO[[SUMO]]
    SUMO --> SD["sim-data/zones/&lt;id&gt;/<br/>red, rutas, outputs"]

    AI -.-> LLM[[LLM]]

    BZ["scripts/build_zone.py<br/>offline"] -- "osmGet" --> OSM[(OSM / Overpass)]
    BZ --> SD
    BZ --> ZF
```

**Reglas de comunicación**

- El frontend solo habla con simulation-api. El asistente (`POST /assistant/ask`) lo atiende simulation-api: reenvía la pregunta al ai-service y, si este no está configurado o no responde, contesta con un resumen determinista (`source: fallback`).
- ai-service llama a simulation-api **solo por la API REST** para leer números y simular; redacta, no calcula.
- **Nadie lee la base de datos de otro servicio.** El contrato OpenAPI es la única interfaz.
- SUMO solo lo conoce simulation-api, y únicamente dentro de `engine/`.

---

## 2. Responsabilidades por servicio

| Servicio | Hace | No hace |
|---|---|---|
| **simulation-api** | Zonas, escenarios, runs asíncronos, métricas, comparación, Impact Score, `edge_impacts` | Llamar a un LLM, generar texto explicativo, guardar conversaciones |
| **ai-service** | Traducir lenguaje natural a intervenciones, usar la API como tools, explicar resultados, proponer alternativas | Simular, calcular métricas o recalcular/contradecir el Impact Score, leer la DB de simulation-api |
| **frontend** | Mapa, selector de zona, formulario de intervenciones, polling, visualización de comparación y efectos por calle | Lógica de simulación o scoring, llamar a SUMO |

### simulation-api (Python, FastAPI)

- **Zonas:** catálogo de 3 a 5 zonas cargadas desde carpetas (`GET /zones`, `/zones/{id}/map`, `/zones/{id}/traffic-lights/{tls_id}`).
- **Escenarios:** cada zona tiene un baseline (`baseline-{zone_id}`); los escenarios propuestos son baseline + lista de intervenciones validadas contra la zona.
- **Runs asíncronos:** `POST /scenarios/{id}/runs` responde `202` y la simulación corre en un `ThreadPoolExecutor`; el cliente hace polling a `GET /runs/{id}`. Si ya existe un run `DONE` o en curso, se reutiliza (caché), salvo `force: true`.
- **Métricas:** lista abierta con `key`, `label`, `unit`, `value` y `better` (`lower`/`higher`).
- **Comparación:** `GET /scenarios/{id}/comparison` devuelve deltas por métrica con su **intervalo de confianza 95%** (`ci95_low/high`, `significant`), `edge_impacts` (calles que mejoran o empeoran, marcando si fueron intervenidas), `trip_analysis` (mismos vehículos uno a uno), `method` (réplicas y ventana) e `impact_score`.
- **Impact Score determinista:** puntaje 0-100 (50 = neutro), estrellas, complejidad (por tipo de intervención), riesgo (por efectos secundarios) y `rationale` legible. Lo calcula el backend, no la IA.

### ai-service

- **Agente con tools:** recibe la pregunta ("¿qué pasa si cierro esta pista?"), consulta `/zones/{id}/map` para resolver nombres de calles a ids, crea el escenario, lanza el run, espera y lee la comparación.
- **Explica, no calcula:** narra `metrics`, `edge_impacts` e `impact_score.rationale`. No recalcula el score.
- **Propone alternativas** y puede simularlas él mismo con los mismos endpoints.
- **Persistencia propia** si la necesita (conversaciones, explicaciones).
- **Secretos solo en `.env`** (ignorado por git): el repositorio es público.

### frontend

- Selector de zona (`GET /zones`) y mapa con calles y semáforos (`GET /zones/{id}/map`).
- Formulario de intervenciones a partir de `GET /interventions/catalog` (incluye `complexity`).
- Polling de runs con barra de progreso (`progress` 0-1).
- Comparación: tabla de métricas, Impact Score y mapa pintado con `edge_impacts` (verde mejora, rojo empeora).
- Chat que conversa con ai-service.
- Puede trabajar sin backend con un mock del contrato (`npx @stoplight/prism-cli mock contracts/simulation-api.yaml`).

---

## 3. Dentro de simulation-api

```mermaid
flowchart TB
    subgraph api["api/ (routers HTTP delgados)"]
        Z[zones.py]
        S[scenarios.py]
        R[runs.py]
    end
    subgraph services["services/ (lógica)"]
        SC[scenarios.py<br/>validación + summary]
        RS[runs.py<br/>RunService + cola jobs.py]
        CMP[comparison.py<br/>deltas, edge_impacts, Impact Score]
    end
    subgraph engine["engine/"]
        BASE[base.py<br/>SimulationEngine]
        FAKE[fake.py<br/>FakeEngine]
        SUMOE[sumo.py<br/>SumoEngine]
    end
    api --> services
    RS --> BASE
    BASE --> FAKE & SUMOE
    services --> ZONE[zone.py<br/>ZoneRegistry]
    services --> CAT[catalog.py]
    services --> MET[metrics.py]
    services --> MOD[models.py<br/>SQLModel]
```

| Módulo | Responsabilidad |
|---|---|
| `api/` | Routers FastAPI: validan la entrada con Pydantic y delegan en `services/` |
| `services/scenarios.py` | Crear y listar escenarios, validar intervenciones contra la zona, generar el `summary` legible, crear los baselines y los escenarios precargados (`scenarios.json`) |
| `services/runs.py` | `RunService`: crear runs (los encola), ejecutarlos (lo llama un worker), guardar progreso, resultado o error |
| `services/jobs.py` | Cola de trabajos en la base (`SKIP LOCKED` en PostgreSQL) y `JobWorker` (hilos embebidos o `python -m app.worker`); recupera trabajos colgados |
| `services/zones.py` | Zonas dinámicas: `POST /zones/explore`, construcción en el worker, estado `BUILDING/READY/FAILED` |
| `services/streets.py` | Índice de calles (`streets.jsonl` → tabla `streets`) y `GET /streets/search` |
| `services/comparison.py` | Comparación baseline vs propuesto, `edge_impacts` e Impact Score |
| `engine/` | Abstracción `SimulationEngine.run(spec, on_progress) -> SimulationOutput` |
| `zone.py` | `ZoneRegistry`: carga cada carpeta `app/data/zones/<id>/` y, en caliente, las zonas exploradas de `APP_DATA_DIR` |
| `catalog.py` | Las 4 intervenciones soportadas y su complejidad |
| `metrics.py` | Catálogo de métricas (label, unidad, dirección de mejora) y pesos del Impact Score |
| `models.py` | Tablas `scenarios`, `simulation_runs`, `zones`, `jobs`, `streets`, `meta` y `assistant_answers` |
| `schemas.py` | Modelos de la API (deben coincidir con el contrato) |
| `errors.py` | Formato único de error |

### Motores de simulación

| Engine | Cuándo | Qué hace |
|---|---|---|
| `FakeEngine` | Desarrollo, zonas sin red SUMO, respaldo de demo | Resultados plausibles y deterministas, incluidos efectos secundarios por calle |
| `SumoEngine` | Zonas con `sim-data/zones/<id>/` | Simulación real con SUMO vía TraCI |

Modo **`auto`** (`APP_ENGINE=auto`): usa SUMO para las zonas que tienen red en `sim-data/`, fake para el resto, y fake para todas si SUMO no está instalado. Así la API nunca queda caída por SUMO.

---

## 4. SUMO

[SUMO](https://eclipse.dev/sumo/) es un simulador de tráfico **microscópico** open source: simula cada vehículo segundo a segundo sobre una red vial. Se instala como dependencia Python (`uv sync --extra sumo`), sin pasos manuales.

### 4.1 Pipeline offline: construir una zona

Una vez por zona:

```bash
uv run python scripts/build_zone.py --id el-cortijo --name "Acceso El Cortijo" --bbox=-70.68,-33.38,-70.66,-33.37
uv run python scripts/try_zone.py el-cortijo   # prueba 4 intervenciones típicas y muestra la comparación
```

Construir una zona de ~1 km² toma ~10 s. En `providencia-oriente` cada réplica de 1 hora simulada tarda ~12–20 s; después de construirla, calibrar la demanda para 1 h (`calibrate_zone.py --duration 3600`), porque `build_zone.py` genera 15 min.

```mermaid
flowchart LR
    A[bbox] --> B["descarga OSM<br/>(API OSM; Overpass de respaldo)"]
    B --> C[netconvert<br/>red SUMO, semáforos estáticos]
    C --> D[randomTrips.py<br/>demanda sintética autos + buses]
    D --> E[sumocfg]
    E --> F[baseline de validación<br/>tiempo, teleports]
    F --> G[export JSON para la API]
```

| Paso | Detalle |
|---|---|
| OSM | API oficial de OSM (`/api/0.6/map`, rápida para zonas chicas); si falla, `osmGet.py` con mirrors de Overpass. El OSM crudo no se versiona |
| Red | `netconvert` con semáforos estáticos, para que sus fases se puedan editar |
| Demanda | `randomTrips.py` genera viajes sintéticos (~4000 autos/h + 60 buses/h). En `providencia-oriente` los autos se recalibran con los flujos de SECTRA para 1 hora (`scripts/calibrate_zone.py --duration 3600` + routeSampler, escala 0,4: la demanda más alta que la red sostiene sin que la fila crezca sin fin) y el patrón de buses se repite hasta cubrir la hora |
| Config | `osm.sumocfg` une red y demanda |
| Validación | Corre un baseline y reporta duración real, vehículos completados y teleports |
| Salida para la API | `app/data/zones/<id>/zone.json`, `map.json` (GeoJSON con edges y semáforos) y `traffic_lights.json` (fases + `controlled_edges`) |
| Salida para SUMO | Red, rutas y config en `sim-data/zones/<id>/` |

### 4.2 Ejecución online: un run

1. Se lanza **un proceso `sumo` por run**, controlado vía TraCI con un *label* propio, lo que permite runs en paralelo.
2. En **t = 0** se aplican las intervenciones. La simulación dura 1 hora: **15 min de calentamiento** (la red parte vacía; no se mide), **30 min de medición** y **15 min de margen** con demanda para que los viajes medidos alcancen a terminar (`APP_SIM_WARMUP_S`, `APP_SIM_DURATION_S`, `APP_SIM_COOLDOWN_S`):

| Intervención | Llamada TraCI |
|---|---|
| `SPEED_LIMIT` | `edge.setMaxSpeed(edge, kmh / 3.6)` |
| `LANE_CLOSURE` | `lane.setDisallowed(f"{edge}_{i}", ["all"])` |
| `BUS_LANE` | `lane.setAllowed(f"{edge}_{i}", ["bus"])` |
| `TRAFFIC_LIGHT_TIMING` | `trafficlight.getAllProgramLogics` → editar `phases[i].duration` → `setProgramLogic` |

3. La simulación avanza por bloques para reportar `progress`.
4. Hay un **timeout**: si se excede, se mata el proceso y el run queda `FAILED` con `SIMULATION_TIMEOUT`.
5. El **rerouting** está habilitado, para que el tráfico se desvíe ante cierres. Así aparecen los efectos secundarios.
6. `--ignore-route-errors`: si un cierre deja a un vehículo sin ruta válida, SUMO no aborta.
7. Se parsean los outputs, se guardan las métricas y se borran los XML (salvo `APP_KEEP_SIM_OUTPUTS=true`).

### 4.3 De outputs de SUMO a métricas

Se miden los viajes cuya **salida programada** cae en la ventana de medición (los mismos vehículos en todos los escenarios).

| Métrica (`key`) | Fuente SUMO |
|---|---|
| `avg_travel_time` | `tripinfo.xml`: promedio de `duration + departDelay` (desde la salida programada; incluye la espera para entrar a la red) |
| `avg_waiting_time` | `tripinfo.xml`: promedio de `waitingTime + departDelay` |
| `avg_speed` | `tripinfo.xml`: `routeLength / (duration + departDelay)` |
| `avg_queue_length`, `max_queue_length` | queue output dentro de la ventana: la fila más larga de la zona en cada segundo → promedio y máximo |
| `throughput` | viajes medidos que terminaron |
| `pending_trips` | viajes medidos que no terminaron al final del margen (programados − terminados; incluye los que ni entraron) |
| `co2_total` | `tripinfo.xml`: `emissions/CO2_abs` de los viajes medidos (con `--device.emissions.probability 1`) |
| `edge_metrics` (por calle) | `edgeData` de la ventana: velocidad, espera y vehículos. Congestión = `1 − velocidad / límite` |

En la comparación, `edge_impacts` ignora calles con menos de 30 vehículos (ruido estadístico) y muestra como máximo las 20 más afectadas. El riesgo del Impact Score cuenta calles no intervenidas que empeoran ≥ 15 pts: bajo ≤ 2, medio ≤ 5, alto > 5 (o si los viajes pendientes suben > 15%).

**Validez de la comparación:** todos los escenarios de una zona usan **la misma demanda y las mismas semillas**; la única diferencia entre baseline y propuesto es la intervención.

**Réplicas e intervalos de confianza:** con la red cargada SUMO es caótico: un cambio de +1 s en un semáforo (sin efecto real) mueve las métricas igual. Por eso cada simulación corre `APP_SIM_REPLICATIONS` semillas en paralelo y se guardan las métricas **de cada réplica**. La comparación calcula, para cada métrica y para el cambio medio por viaje, la diferencia pareada por semilla (propuesto_s − baseline_s) y su IC 95% con t de Student. La unidad independiente es la semilla, no el viaje: los viajes de una misma corrida comparten el mismo caos. Si el IC incluye el 0 (`significant: false`), el cambio "no se distingue del ruido" y aporta 0 al Impact Score.

El número de réplicas y los umbrales por calle salen de `scripts/measure_noise.py`, que corre intervenciones casi nulas con muchas semillas y escribe [`simulation-api/docs/noise-study.md`](../simulation-api/docs/noise-study.md).

---

## 5. Flujos

### 5.1 Pregunta en lenguaje natural (momento mágico)

```mermaid
sequenceDiagram
    actor U as Usuario
    participant FE as frontend
    participant AI as ai-service
    participant SIM as simulation-api
    participant S as SUMO

    U->>FE: "¿Qué pasa si cierro esta pista?"
    FE->>AI: mensaje + zone_id (+ calle seleccionada)
    AI->>SIM: GET /zones/{zone_id}/map
    AI->>SIM: POST /scenarios {zone_id, interventions:[LANE_CLOSURE]}
    SIM-->>AI: 201 Scenario
    AI->>SIM: POST /scenarios/{id}/runs
    SIM-->>AI: 202 Run (PENDING)
    SIM->>S: sumo + TraCI (background)
    loop cada 1-2 s
        AI->>SIM: GET /runs/{run_id}
        SIM-->>AI: RUNNING, progress
    end
    S-->>SIM: outputs
    AI->>SIM: GET /scenarios/{id}/comparison
    SIM-->>AI: metrics + impact_score + edge_impacts
    AI-->>FE: explicación + scenario_id + alternativa sugerida
    FE->>SIM: GET /scenarios/{id}/comparison (para pintar mapa y tabla)
    FE-->>U: explicación + mapa de efectos + Impact Score
```

### 5.2 Clic en el mapa (sin IA)

```mermaid
sequenceDiagram
    actor U as Usuario
    participant FE as frontend
    participant SIM as simulation-api

    U->>FE: selecciona calle y configura intervención
    FE->>SIM: POST /scenarios
    FE->>SIM: POST /scenarios/{id}/runs
    loop polling
        FE->>SIM: GET /runs/{run_id}
    end
    FE->>SIM: GET /scenarios/{id}/comparison
    FE-->>U: tabla de métricas + Impact Score + mapa
```

---

## 6. Modelo de datos

Dos tablas en SQLite. Intervenciones y métricas van en columnas JSON.

```mermaid
erDiagram
    scenarios ||--o{ simulation_runs : "tiene"
    scenarios {
        string id PK "scn_xxx o baseline-{zone_id}"
        string zone_id "indexado"
        string name
        string description
        bool is_baseline
        string baseline_scenario_id
        json interventions
        datetime created_at
    }
    simulation_runs {
        string id PK "run_xxx"
        string scenario_id FK
        string status "PENDING, RUNNING, DONE, FAILED"
        float progress
        datetime created_at
        datetime started_at
        datetime finished_at
        json error
        json metrics
        json edge_metrics
    }
```

**Por qué SQLite:** un solo servicio escribe, el volumen es mínimo (decenas de escenarios), no hay servidor que levantar y en Docker persiste en un volumen. Migrar a Postgres es cambiar `APP_DATABASE_URL` y agregar el driver. No hay migraciones: si cambia el esquema se borra `data/app.db` y los baselines se regeneran solos.

Las zonas no viven en la DB: son archivos versionados en git (`app/data/zones/`).

---

## 7. Contratos

- **Fuente de verdad:** [`contracts/simulation-api.yaml`](../contracts/simulation-api.yaml) (OpenAPI 3.1).
- **Sincronización:** `simulation-api/tests/test_contract.py` falla si un endpoint o campo existe en el código y no en el contrato, o viceversa.
- **Convenciones:**
  - Base path `/api/v1`, JSON en `snake_case`, coordenadas `[lon, lat]`.
  - Errores siempre como `{"error": {"code", "message", "details"}}`.
  - Métricas como **lista abierta**: el cliente renderiza métricas nuevas con `label` y `unit` sin cambiar código.
  - Los clientes ignoran campos desconocidos, así se pueden agregar campos sin romper nada.
- Los cambios al contrato se avisan al equipo antes de mergear.

---

## 8. Decisiones y trade-offs

| Decisión | Por qué | Costo |
|---|---|---|
| Python/FastAPI en vez de Java/Spring | SUMO, TraCI y sumolib son Python; un solo lenguaje para orquestar y simular | Menos estructura impuesta por el framework |
| Sin colas (Redis, RabbitMQ) | Un `ThreadPoolExecutor` basta para una demo; menos piezas que se pueden caer | No escala horizontalmente; los runs en curso se pierden al reiniciar |
| SQLite | Cero configuración, un solo escritor | Sin concurrencia de escritura real; sin migraciones |
| Engine fake | Front e IA trabajan desde el día 1; respaldo de la demo | Hay que mantener dos implementaciones del mismo contrato |
| Multi-zona por carpetas | Agregar una zona es dejar archivos, sin tocar código | Los datos de zona viven en git |
| Impact Score determinista | Reproducible y defendible ante el jurado; la IA no decide | Fórmula simple, no calibrada (pesos de criterio); ignora cambios dentro del ruido |
| IC por semilla (t de Student) | Honesto con pocas réplicas; no subestima la incertidumbre como un IC sobre miles de viajes correlacionados | Con pocas réplicas los IC son anchos; cada run tarda más |
| Ventana de 1 h (calentamiento + medición + margen) | Sin calentamiento se miden calles vacías; sin margen el promedio excluye los viajes largos | ~4× más tiempo de simulación por réplica |
| Demanda sintética | No depende de conseguir datos reales | Menos realismo; hay que explicarlo (ver product brief) |
| Sin CI pagado | No usamos GitHub Actions | Los tests se corren a mano: `uv run pytest` |

---

## 9. Riesgos y plan B

| Riesgo | Mitigación |
|---|---|
| SUMO falla o no está instalado | Modo `auto` cae a `FakeEngine`; la API sigue funcionando |
| Simulación lenta en vivo | Zonas de ~1 km², réplicas en paralelo, timeout; escenarios del guion precalculados al arrancar (caché) |
| Red OSM con errores (calles cortadas, gridlock) | Validación del baseline en `build_zone.py` (teleports, completados); elegir otra zona o ajustar la demanda |
| Intervención sin efecto visible | Elegir calles y semáforos con flujo alto para el guion |
| ai-service no disponible | El camino por clic en el mapa funciona sin IA; `impact_score.rationale` ya trae texto legible |
| Cambios de contrato rompen al front | Test de sincronización + aviso al equipo + campos solo aditivos |
| Fuga de secretos (repo público) | `.env` ignorado; solo `.env.example` en git |

---

## 10. Cómo correr y cómo agregar una zona

- Monorepo: [README.md](../README.md) (`docker compose up --build`).
- simulation-api: [simulation-api/README.md](../simulation-api/README.md) (`uv sync && uv run uvicorn app.main:app --reload`, Swagger en `http://localhost:8000/docs`).
- Guía de SUMO: [simulation-api/docs/sumo-getting-started.md](../simulation-api/docs/sumo-getting-started.md).

**Agregar una zona**

1. Obtener el bounding box del área en bboxfinder.com: dibujar un rectángulo y copiar la línea `Box` (`oeste,sur,este,norte`), idealmente ~1 km².
2. Construirla:
   ```bash
   cd simulation-api
   uv sync --extra sumo
   uv run python scripts/build_zone.py --id <zone_id> --name "<Nombre>" --bbox=<oeste,sur,este,norte>
   uv run python scripts/try_zone.py <zone_id>
   ```
3. Revisar el reporte del baseline (duración, completados, teleports < 3%) y si las intervenciones de prueba tienen efecto visible.
4. Reiniciar simulation-api: la zona aparece en `GET /zones` con su baseline.
5. Commit de `app/data/zones/<zone_id>/` y `sim-data/zones/<zone_id>/` (el OSM crudo y los outputs de runs están ignorados).

Las zonas `demo-*` con ids ficticios viven solo en `simulation-api/tests/fixtures/zones/` (para los tests).
