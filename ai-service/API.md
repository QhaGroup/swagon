# Simulation Service — Guía para el backend

El servicio **no guarda nada**: recibe un JSON, simula con SUMO y devuelve un JSON.
Guardar escenarios, resultados e historial es tarea del backend (Mongo).

- URL local: `http://localhost:5002` (en Render: por definir)
- Todo es JSON. Los errores tienen siempre la forma `{ "error": "CODIGO", "message": "texto" }`.

---

## Flujo típico

```
1. GET  /catalog            → opciones para los menús (zona, horarios, tipos de intervención)
2. GET  /network            → mapa (GeoJSON). Cada calle trae su edgeId y laneIds
3. El usuario pincha una calle y elige qué hacer → el backend arma "interventions"
4. POST /simulate  (sin intervenciones)  → resultado BASE
5. POST /simulate  (con intervenciones)  → resultado PROPUESTO
6. POST /compare   { base, proposed }    → diferencias para la tabla y el mapa
7. (opcional) POST /agent  { question }  → respuesta en lenguaje natural
```

> El resultado BASE de cada horario es siempre el mismo, así que se puede guardar y reutilizar.
> Además, el servicio tiene caché: repetir un escenario responde al instante (`"cached": true`).

---

## ¿De dónde salen los IDs?

Nadie los inventa: vienen del propio servicio.

| Campo | Qué es | De dónde se saca |
|---|---|---|
| `edgeId` | Tramo de calle entre dos cruces, en un sentido | `GET /network` → `features[].properties.edgeId` (la línea que pinchó el usuario), o `GET /network/streets` |
| `laneId` | Una pista del tramo (`<edgeId>_<n>`, 0 = derecha) | `GET /network` → `features[].properties.laneIds` |
| `tlsId` | Semáforo | `GET /catalog` → `zones[].trafficLights[].tlsId` |
| `demandProfile` | Horario | `GET /catalog` → `zones[].demandProfiles[].id` |

Un ID inexistente devuelve `400 UNKNOWN_ID`.

---

## `GET /catalog`

Opciones válidas para armar escenarios.

**Respuesta**
```json
{
  "defaultZone": "providencia",
  "zones": [
    {
      "id": "providencia",
      "label": "Providencia con Los Leones",
      "center": { "lat": -33.419875, "lon": -70.606011 },
      "bbox": [-70.6114, -33.4244, -70.6006, -33.4154],
      "viewBbox": [-70.6088, -33.4224, -70.6032, -33.418],
      "calibrated": true,
      "networks": [{ "id": "base", "label": "Red actual" }],
      "demandProfiles": [
        { "id": "punta_manana", "label": "Punta mañana (7:30–8:30)" },
        { "id": "valle", "label": "Valle (11:00–12:00)" },
        { "id": "punta_tarde", "label": "Punta tarde (18:00–19:00)" }
      ],
      "trafficLights": [
        { "uoctId": "J001311", "tlsId": "GS_cluster_1547127122_334697380_334697401", "label": "Providencia con Los Leones" }
      ]
    }
  ],
  "interventionTypes": ["CLOSE_EDGE", "CLOSE_LANE", "SPEED_LIMIT", "TLS_OFF"]
}
```
`viewBbox` es el encuadre recomendado para el mapa.

---

## `GET /network?zone=providencia`

GeoJSON con las 252 calles de la zona, listo para Leaflet o Mapbox.

**Respuesta**
```json
{
  "type": "FeatureCollection",
  "features": [
    {
      "type": "Feature",
      "geometry": { "type": "LineString", "coordinates": [[-70.6069, -33.4191], [-70.6075, -33.4196]] },
      "properties": {
        "edgeId": "23350525#0",
        "name": "Avenida Providencia",
        "lanes": 3,
        "laneIds": ["23350525#0_0", "23350525#0_1", "23350525#0_2"],
        "speedKmh": 50
      }
    }
  ]
}
```
Una calle de doble sentido son **dos** features (un `edgeId` por sentido).

---

## `GET /network/streets?q=providencia&cross=holanda`

Busca tramos por nombre. `cross` (opcional) deja solo los que tocan esa calle.

**Respuesta**
```json
{
  "zone": "providencia",
  "network": "base",
  "query": "providencia",
  "cross": "holanda",
  "streets": [
    {
      "edgeId": "23350525#0",
      "name": "Avenida Providencia",
      "lanes": 3,
      "laneIds": ["23350525#0_0", "23350525#0_1", "23350525#0_2"],
      "speedKmh": 50,
      "fromStreets": ["Avenida Los Leones", "Avenida Nueva Providencia", "Avenida Vitacura"],
      "toStreets": ["Avenida Holanda"]
    }
  ]
}
```
Se puede mostrar como *"Providencia: de Los Leones a Holanda"*.

---

## `POST /simulate`

**Enviar**
```json
{
  "scenarioId": "cierre-providencia",
  "zone": "providencia",
  "network": "base",
  "demandProfile": "punta_manana",
  "durationSec": 3600,
  "interventions": [
    { "type": "CLOSE_EDGE",  "edgeId": "23350525#0" }
  ]
}
```

| Campo | Obligatorio | Por defecto | Notas |
|---|---|---|---|
| `scenarioId` | no | `"sin-id"` | El ID del backend; se devuelve tal cual |
| `zone` | no | `providencia` | |
| `network` | no | `base` | |
| `demandProfile` | no | `punta_manana` | `punta_manana`, `valle`, `punta_tarde` |
| `durationSec` | no | `3600` | Entre 300 y 3600 en Providencia |
| `interventions` | no | `[]` | Lista vacía = escenario base |
| `explain` | no | `true` | `false` = sin explicación de la IA (responde en ~2 s en vez de ~5 s) |

**Tipos de intervención**
```json
{ "type": "CLOSE_EDGE",  "edgeId": "23350525#0" }
{ "type": "CLOSE_LANE",  "laneId": "23350525#0_2" }
{ "type": "SPEED_LIMIT", "edgeId": "23350525#0", "speedKmh": 30 }
{ "type": "TLS_OFF",     "tlsId": "GS_cluster_1547127122_334697380_334697401" }
```
- `speedKmh` debe estar entre 5 y 130.
- No se permiten dos intervenciones sobre la misma calle.

**Respuesta** (tarda ~4–7 s con la explicación de la IA; ~2 s con `"explain": false`)
```json
{
  "scenarioId": "cierre-providencia",
  "runtimeSec": 2.1,
  "metrics": {
    "averageDelay": 95.8,
    "averageSpeed": 24.1,
    "maxQueue": 21,
    "completedTrips": 3010,
    "pendingTrips": 172,
    "teleports": 0,
    "truncatedTrips": 0
  },
  "edges": [
    { "edgeId": "23350525#0", "name": "Avenida Providencia", "flow": 0, "speedKmh": null, "maxQueue": 0, "level": "CLOSED" },
    { "edgeId": "985597180#0", "name": "Avenida Holanda", "flow": 640, "speedKmh": 18.2, "maxQueue": 9, "level": "MEDIUM" }
  ],
  "explanation": "El cierre total de Avenida Providencia entre Los Leones y Holanda prácticamente no cambia la demora promedio (sube 0,5 %, ruido de la simulación). El flujo se reparte hacia Avenida Suecia, Avenida Holanda y Avenida Los Leones."
}
```

**`explanation`**: el resultado en palabras, escrito por la IA (OpenAI) solo con los números de la simulación.
- Sin intervenciones, describe cómo está el tránsito.
- Con intervenciones, compara contra el escenario actual (lo simula también, queda en caché) y dice hacia dónde se va el tránsito.
- Es `null` si se pidió `"explain": false`, si falta `OPENAI_API_KEY` o si OpenAI falla: la simulación nunca falla por la explicación.

| Métrica | Significado |
|---|---|
| `averageDelay` | Segundos promedio que pierde cada auto respecto a ir sin tráfico |
| `averageSpeed` | Velocidad promedio (km/h) |
| `maxQueue` | Peor cola (autos) |
| `completedTrips` | Autos que llegaron a destino |
| `pendingTrips` | Autos que seguían en la red al terminar |
| `teleports` | Autos que SUMO sacó por quedar trabados (señal de colapso) |
| `truncatedTrips` | Autos cuyo origen o destino era la calle cerrada |

**`edges[]`** (una por calle con tráfico): `flow` (autos/hora), `speedKmh`, `maxQueue` y `level`.
`level` sirve para pintar el mapa: `LOW` verde, `MEDIUM` amarillo, `HIGH` rojo, `CLOSED` gris o negro.

---

## `POST /compare`

**Enviar**: los dos resultados de `/simulate`, tal cual llegaron.
```json
{ "base": { "...resultado base..." }, "proposed": { "...resultado propuesto..." }, "limit": 20 }
```
`limit`: cuántas calles devolver (por defecto 20; con 0 devuelve todas).

**Respuesta**
```json
{
  "baseId": "base-manana",
  "proposedId": "cierre-providencia",
  "metrics": {
    "averageDelay": { "base": 94.6, "proposed": 95.8, "delta": 1.2, "deltaPct": 1.3 },
    "pendingTrips": { "base": 162, "proposed": 172, "delta": 10, "deltaPct": 6.2 }
  },
  "summary": { "edgesWorse": 7, "edgesBetter": 2, "edgesChanged": 41 },
  "edges": [
    {
      "edgeId": "985597180#0",
      "name": "Avenida Holanda",
      "flowBase": 420, "flowProposed": 640, "flowDelta": 220,
      "speedBaseKmh": 26.0, "speedProposedKmh": 18.2, "speedDeltaKmh": -7.8,
      "maxQueueBase": 4, "maxQueueProposed": 9, "maxQueueDelta": 5,
      "levelBase": "LOW", "levelProposed": "MEDIUM",
      "impact": 32.0
    }
  ]
}
```
- Las calles vienen ordenadas de más a menos afectada.
- **Importante:** una diferencia menor a ~2 % en `averageDelay` es ruido de la simulación, no un efecto real.

---

## `POST /agent`

**Enviar**
```json
{
  "question": "¿Qué pasa si cierro Providencia entre Los Leones y Holanda en la mañana?",
  "zone": "providencia",
  "context": {
    "currentScenario": { "...escenario que el usuario está viendo..." },
    "baseResult": { "...su resultado de /simulate..." }
  }
}
```
`zone` y `context` son opcionales. Con `context`, el agente no vuelve a simular lo que ya existe.

**Respuesta** (tarda ~10–20 s)
```json
{
  "zone": "providencia",
  "answer": "Al cerrar Providencia entre Los Leones y Holanda, el tráfico se desvía por ...",
  "recommendation": {
    "text": "Cerrar solo una pista mantiene ...",
    "scenario": { "...escenario listo para mandar a /simulate..." }
  },
  "affectedEdges": ["23350525#0", "985597180#0"],
  "assumptions": ["El volumen está calibrado con Google; los trayectos son estimados"],
  "scenariosRun": [
    { "scenario": { "..." : "..." }, "result": { "...igual que /simulate..." } }
  ],
  "trace": [{ "tool": "find_street", "args": { "name": "Providencia" }, "ms": 2 }]
}
```
- `answer`: texto para mostrar.
- `recommendation`: puede ser `null`.
- `affectedEdges`: calles para destacar en el mapa.
- `scenariosRun`: simulaciones que hizo el agente (para guardarlas en Mongo).
- `trace`: para depurar, no se muestra.

---

## `GET /health`

```json
{ "status": "ok", "mock": false, "uptimeSec": 300, "defaultZone": "providencia", "agent": { "configured": true, "model": "gpt-4.1" }, "cache": { "results": 2 } }
```

---

## Errores

| HTTP | `error` | Cuándo |
|---|---|---|
| 400 | `INVALID_SCENARIO` | Falta o sobra algo, duración fuera de rango, intervención repetida |
| 400 | `UNKNOWN_ID` | `edgeId`, `laneId`, `tlsId`, zona o perfil inexistente |
| 400 | `INVALID_COMPARISON` | `/compare` sin `base` o `proposed` válidos |
| 400 | `INVALID_QUESTION` | `/agent` sin pregunta o con más de 1000 caracteres |
| 400 | `INVALID_JSON` | El body no es JSON |
| 500 | `EMPTY_SIMULATION` | La simulación no tuvo autos |
| 502 / 504 | `AGENT_UPSTREAM_ERROR` / `AGENT_TIMEOUT` | Falla de OpenAI |
| 503 | `AGENT_NOT_CONFIGURED` | Falta la clave de OpenAI en el servicio |

---

## Limitaciones conocidas

- **Semáforos:** hoy solo se expone uno (Providencia con Los Leones, en `/catalog`). El mapa todavía no trae los demás.
- **Datos:** la red de calles es real (OSM) y el volumen de autos está calibrado con Google para un martes típico. Los orígenes y destinos de los viajes son estimados.
- **Modo de prueba:** con `MOCK=1` el servicio responde ejemplos fijos sin SUMO. Sirve para que el frontend avance sin el simulador.
