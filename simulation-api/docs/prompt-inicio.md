# Rol

Actúa como Tech Lead Backend senior, experto en Python/FastAPI, simulación de tráfico con SUMO y diseño de APIs para integración entre equipos.

Estoy en una hackathon construyendo un **Digital Twin de movilidad urbana**. Yo soy responsable del backend de simulación.

No quiero una solución académica ni enterprise: necesito algo que **funcione, sea demostrable y fácil de explicar al jurado**, con arquitectura limpia pero mínima.

---

# Contexto de la hackathon

- Tiempo disponible: **[X] horas**
- Equipo: **[N] personas**
  - Backend de simulación (yo)
  - Frontend
  - IA y datos (con su propio backend)
  - [otros roles]
- Zona de la demo: **[nombre de la zona / bounding box]**. Es **una sola zona fija**: no diseñar soporte multi-ciudad ni multi-zona.
- Visualización: **[solo métricas | métricas + animación de vehículos en el mapa]**

---

# Objetivo del producto

Evaluar cambios en infraestructura vial antes de implementarlos.

Experiencia de usuario:

1. El usuario ve la zona en un mapa.
2. Ve el escenario actual (baseline).
3. Propone una intervención.
4. El sistema simula el escenario propuesto.
5. El sistema compara baseline vs propuesto.
6. Muestra métricas.
7. Un agente IA explica los resultados y sugiere alternativas.

No construimos un simulador: usamos **OpenStreetMap** (red vial) y **SUMO** (microsimulación). Nuestro backend orquesta.

---

# Decisiones ya tomadas (no re-evaluar)

- **Un solo servicio Python + FastAPI**, con SUMO en el mismo contenedor. No hay backend Java ni microservicios.
- **Sin Redis, sin RabbitMQ/Kafka, sin colas.** La simulación corre en background dentro del mismo proceso (BackgroundTasks / subprocess / thread pool).
- **Modelo async con polling:** `POST` devuelve `202` + `run_id`. Se consulta el estado con `GET`. Opcionalmente, un webhook al terminar (ver integración IA).
- **Persistencia mínima:** SQLite (o Postgres en Docker Compose si es trivial) y archivos en disco para los outputs de SUMO. Parámetros y métricas en columnas JSON.
- **Sin autenticación ni usuarios.**
- **Una sola zona y un solo perfil de demanda** (hora punta), precalculados.
- Debe existir una abstracción `SimulationEngine` (por ejemplo `run(scenario) -> RunResult`) con una implementación SUMO, y una implementación **fake/mock** que devuelva resultados plausibles para desarrollo y como respaldo en la demo.

---

# Alcance: catálogo cerrado de intervenciones

Solo soportamos estas (cada una con parámetros tipados con Pydantic, guardada como `{type, params}`):

| Tipo | Parámetros ejemplo | Implementación en SUMO |
|---|---|---|
| `TRAFFIC_LIGHT_TIMING` | `tls_id`, fases/duraciones | archivo adicional con `tlLogic` |
| `LANE_CLOSURE` | `edge_id`, `lane_index` | `disallow` en el lane / `closeLanes` |
| `SPEED_LIMIT` | `edge_ids`, `speed_kmh` | `speed` del edge |
| `BUS_LANE` | `edge_id`, `lane_index` | lane con `allow="bus"` |

Cualquier otra intervención queda fuera de alcance.

---

# Métricas (fuente: outputs de SUMO)

- Tiempo de viaje promedio (`tripinfo.xml`)
- Tiempo de espera / delay promedio (`tripinfo.xml`)
- Largo de colas (`queue output` o `summary.xml`)
- Throughput: vehículos que completan su viaje (`summary.xml`)
- Emisiones CO₂ (emission output)
- Si hay animación: trayectorias vía FCD output, muestreadas y simplificadas para el frontend.

La comparación entrega, por métrica: baseline, propuesto, delta absoluto y delta %.

---

# Integración con el backend de IA y datos (crítico)

La persona de IA y datos tiene **su propio backend**, que es quien implementa el agente. Nuestro servicio **no** llama a un LLM: expone datos y acciones limpias para que su backend las consuma.

Necesito que diseñes nuestra API pensando en dos consumidores:

1. **Frontend:** mapa, escenarios, ejecución, resultados.
2. **Backend de IA:**
   - Leer la comparación completa de un escenario en un formato fácil de pasar a un LLM (JSON compacto, con nombres de métricas y unidades explícitas y contexto de la intervención).
   - Consultar el catálogo de intervenciones y los elementos intervenibles de la zona (semáforos, calles con nombre legible), para que el agente pueda **proponer alternativas concretas**.
   - Opcionalmente, **crear y ejecutar escenarios** él mismo, para que el agente "pruebe" su recomendación. Los endpoints deben servir directamente como *tools* de un agente.
   - Opcionalmente, recibir un **webhook** cuando termina una simulación.

Define también quién llama a quién en el flujo "explicar resultados": ¿el frontend llama al backend de IA y este nos consulta a nosotros, o al revés? Recomienda una opción y justifícala.

---

# Lo que necesito que diseñes conmigo

Ve paso a paso. **No escribas código todavía.**

## 1. Arquitectura

- Diagrama de componentes: Frontend, nuestro servicio, SUMO, backend de IA.
- Estructura interna del servicio: capas y módulos.
- Pipeline previo (offline, una vez): OSM → `netconvert` → red; generación de demanda (`randomTrips` u otra); simulación baseline precalculada.

## 2. Modelo de dominio

Entidades mínimas (no agregues más sin justificarlo):

- `Scenario`: baseline o propuesto, con `baseline_scenario_id` y lista de intervenciones (JSON).
- `SimulationRun`: estado (`PENDING`, `RUNNING`, `DONE`, `FAILED`), tiempos, error y métricas (JSON).
- `Intervention`: value object dentro del escenario, no tabla aparte.

Para cada una: propósito, atributos, relaciones y decisiones.

## 3. Contratos API (OpenAPI)

Proponer como mínimo:

- `GET /map`: GeoJSON precalculado de la zona más los elementos intervenibles.
- `GET /interventions/catalog`: tipos y schema de parámetros.
- `POST /scenarios`: crea un escenario propuesto a partir del baseline más sus intervenciones.
- `GET /scenarios/{id}`
- `POST /scenarios/{id}/runs`: devuelve `202` + `run_id`.
- `GET /runs/{id}`: estado y métricas.
- `GET /scenarios/{id}/comparison`: baseline vs propuesto.
- `GET /runs/{id}/trajectories` (solo si hay animación).

Para cada endpoint: request, response, errores y decisiones. Marca cuáles consume el frontend y cuáles el backend de IA.

## 4. Flujo completo de una simulación

Desde que el usuario crea el escenario hasta que el agente IA explica el resultado. Incluye qué pasa si SUMO falla o tarda demasiado.

## 5. Plan de demo y fallback

- Duración de simulación acotada: [~15 min simulados en < 30 s reales].
- Resultados cacheados para el escenario exacto de la demo (mismas intervenciones → mismo resultado, sin re-simular).
- Engine fake como respaldo si SUMO no funciona a tiempo.
- 2 o 3 escenarios "guionados" que muestren resultados interesantes.

## 6. Plan de implementación por horas

Priorizar así:

1. **Primera hora:** contrato OpenAPI acordado y servidor con el engine fake, para que el frontend y el backend de IA trabajen en paralelo contra mocks.
2. Pipeline SUMO: red y demanda de la zona, baseline funcionando.
3. Intervenciones una por una (empezar por `SPEED_LIMIT` y `LANE_CLOSURE`, que son las más fáciles).
4. Comparación y endpoints para IA.
5. Animación (si aplica) y pulido de la demo.

Después del diseño construiremos: estructura del proyecto, modelos Pydantic, routers FastAPI, el engine SUMO y el fake, persistencia, Dockerfile con SUMO y Docker Compose.

---

# Forma de trabajo

Actúa como compañero senior:

- Explica el porqué de cada decisión.
- Menciona trade-offs y riesgos (especialmente los de SUMO: calidad de la red OSM, demanda realista, tiempos de ejecución).
- Si algo de este prompt te parece mala idea para una hackathon, dilo.
- Evita complejidad innecesaria.

**Primero dame la arquitectura (punto 1) y el modelo de dominio (punto 2).** Luego seguimos.
