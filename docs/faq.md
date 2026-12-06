# Swagon: FAQ interno

> **Fuente de verdad del equipo** para entender el producto y defenderlo frente al jurado.
> Si algo de aquí contradice al [product brief](product-brief.md) o a la [arquitectura](architecture.md), **manda este documento**: el brief se escribió antes de calibrar con SECTRA y tiene datos desactualizados.
> Regla: si cambias algo que afecte una respuesta (datos, score, flujo, demo), actualiza la respuesta en el mismo PR.

Última revisión: 2026-12-06.

---

## 1. El producto en 30 segundos

**¿Qué es Swagon?**
Una herramienta para que un equipo municipal pruebe una intervención vial **antes de implementarla**: elige una calle o un semáforo en una zona real de Santiago, aplica una medida y ve qué mejora, qué empeora y dónde se desplaza la congestión.

**¿Para quién?**
Ingenieros de tránsito municipales (persona: Carolina) y, como clientes, municipalidades, UOCT/MTT, concesionarias e inmobiliarias que deben evaluar impacto vial.

**¿Qué problema resuelve?**
Evaluar una alternativa hoy toma semanas (modelar, simular, informar), así que se prueban pocas. Y una mejora en un punto puede **trasladar** la congestión a otra calle. Swagon permite comparar varias alternativas en minutos y hace visibles esos efectos secundarios.

**Pitch en una frase:**
*"Antes de cerrar una pista o cambiar un semáforo, Swagon te muestra si el problema se resuelve o solo se mueve a la calle de al lado."*

**¿Qué NO es?**
- No es un pronóstico del tráfico real ni un modelo alimentado en tiempo real.
- No es una IA que decide ni que controla semáforos. **La IA explica; la persona decide.**
- No es toda la ciudad a la vez: se simula **por zonas de ~1–4 km²** recortadas de la red de Santiago urbano (ver §4).

**¿Cuál es la historia de la demo?**
"El sistema te evita meter la pata": las malas ideas y sus efectos secundarios se ven con claridad y fuera del ruido (cerrar una pista en Lota: +31 s por viaje). Ninguno de los ajustes "buenos" del guion mejora la zona de forma distinguible, y el sistema lo dice así en vez de inflar un +1 s.

---

## 2. Qué funciona hoy y qué no

| Pieza | Estado | Cómo comprobarlo |
|---|---|---|
| Zona real `providencia-oriente` con SUMO | ✅ Real | Logs: `Zona providencia-oriente -> engine sumo` |
| Demanda calibrada con SECTRA | ✅ Real (con límites, ver §4) | `simulation-api/scripts/calibrate_zone.py` |
| 12 réplicas por simulación + IC 95% | ✅ Real | Logs: `seed=42` … `53`; campo `method` en la comparación |
| Ventana: 15 min calentamiento + 30 min medidos + 15 min margen | ✅ Real | `APP_SIM_WARMUP_S`, `APP_SIM_DURATION_S`, `APP_SIM_COOLDOWN_S` |
| 4 escenarios precargados | ✅ Se simulan al arrancar | `GET /scenarios?zone_id=providencia-oriente` |
| Comparación + Impact Score + efectos por calle | ✅ | `GET /scenarios/{id}/comparison` |
| Polígono de la zona (`polygon`) | ✅ Backend (contrato 0.8.0) | `GET /zones`, `GET /zones/{id}/map` |
| Dibujar un polígono propio y simularlo | ❌ No existe | Las zonas son preconstruidas: **no prometerlo** |
| Análisis viaje a viaje (`trip_analysis`) | ✅ Backend | Campo en la comparación |
| Informe PDF/HTML | ✅ Backend (diseño provisorio) | `GET /scenarios/{id}/report` |
| Puente con la IA (`POST /assistant/ask`) | ✅ Backend, con fallback | Campo `source`: `llm` o `fallback` |
| Front conectado a la API real | ✅ Si `VITE_USE_MOCK=false` | DevTools → Network → `localhost:8000` |
| **Servicio de IA (César)** | ❌ No existe aún | `ai-service/` solo tiene README |
| Front usando el asistente | ❌ Usa reglas fijas (`frontend/src/ask.ts`) | La tarjeta dice "Sugerencia por reglas" |
| Botón de informe en el front | ❌ Pendiente | — |
| Red de Santiago urbano + zonas recortadas | ✅ Pipeline (`scripts/build_city.py`, `app/zonebuild`) | `simulation-api/sim-data/city/` (no se versiona) |
| 4 zonas prioritarias nuevas (`centro-alameda`, `plaza-italia`, `las-condes-el-golf`, `maipu-centro`) | ✅ Versionadas, con escenarios verificados con SUMO | `GET /zones` |
| Animación de vehículos (trayectorias) | ❌ Endpoint responde 501 | No basar la demo en esto |

**Regla para la demo:** si algo no está conectado, no se presenta como si lo estuviera. Si la respuesta viene del fallback, se llama "resumen automático", no "IA".

---

## 3. Arquitectura y flujo

| Servicio | Responsabilidad | No hace |
|---|---|---|
| **frontend** (React + mapa 3D) | Mapa, selección de calle/medida, resultados | No calcula nada |
| **simulation-api** (FastAPI + SUMO + PostgreSQL/PostGIS; SQLite para tests) | Zonas, escenarios, simulación, comparación, **Impact Score**, informe, puente con la IA | No genera texto con LLM |
| **ai-service** (César) | Lenguaje natural → intervención; explicar resultados; sugerir alternativas | No simula, no recalcula ni contradice el score |

```
Front ──POST /assistant/ask──▶ simulation-api ──POST /ask──▶ ai-service ──▶ LLM
  │                                │    ▲                       │
  │  mapa, escenarios, runs,       │    └── GET /comparison, ───┘
  │  comparación, informe          │        /map (la IA usa la API como herramientas)
  ▼                                ▼
 una sola URL (localhost:8000)   PostgreSQL (runs, zonas, cola, calles) + SUMO
```

**¿Por qué el front no llama directo a la IA?** Una sola URL; si la IA cae o tarda más que `APP_AI_TIMEOUT_S` (200 s en Docker, para cubrir una simulación nueva), el backend responde con un resumen determinista (`source: "fallback"`) y la demo no se cuelga; las respuestas quedan en caché; y los **supuestos los pone siempre el backend**, para que la IA no invente procedencia de datos.

**Trabajos y zonas (backend):** los runs y la construcción de zonas son trabajos de una cola en la base. Por defecto la API los ejecuta con hilos propios (`APP_WORKER_MODE=embedded`, un solo contenedor); con `external` la API solo encola y `python -m app.worker` (otro contenedor, misma base) los ejecuta. Las zonas prioritarias se registran al arrancar; las exploradas (`POST /zones/explore`) nacen `BUILDING`, pasan a `READY` al terminar su construcción y su baseline corre como un run normal. Si la ventana del motor crece (p. ej. de 15 min a 1 h), al arrancar la API las zonas exploradas cuya demanda ya no la cubre (`demand_window_s` en su `zone.json`) vuelven a `BUILDING` y se reconstruyen solas. Sin la red de la ciudad construida (`APP_CITY_DIR`), explorar responde 503 `CITY_NOT_AVAILABLE`: hoy solo hay zonas prioritarias reales.

**Contrato:** [`contracts/simulation-api.yaml`](../contracts/simulation-api.yaml) es la fuente de verdad de la API.

---

## 4. Datos

**¿La red es real?**
Sí. Calles, pistas, sentidos y semáforos vienen de **OpenStreetMap**, para un recorte de ~1,1 × 1,0 km en Providencia (entorno Los Leones / Providencia / Andrés Bello / Nueva Providencia / Suecia / Lota).

**¿Qué es el polígono de la zona?**
El área exacta que cubre la simulación (`polygon` en `GET /zones` y en el mapa, GeoJSON). El Impact Score, los intervalos de confianza y el análisis viaje a viaje se calculan sobre **todo** lo que está dentro: el front lo dibuja tal cual y no recorta calles por su cuenta, porque un recorte en pantalla no cambiaría los números. En todas las zonas (prioritarias y exploradas) es el rectángulo del bbox, porque la red se recorta así; una forma libre exigiría reconstruir la red y recalibrar, y cambiarían todas las cifras de este FAQ. No se puede dibujar un polígono nuevo y simularlo en vivo: generar y calibrar una zona toma minutos y necesita revisión.

**¿Tenemos el mapa de todo Santiago?**
Sí, la **red**; no la simulamos entera. `scripts/build_city.py` construye (una vez, ~3 min tras bajar el extracto) la red de autos del Gran Santiago (bbox `-70.85,-33.65,-70.45,-33.30`: ~43 comunas tocadas, ~308 mil edges) desde el extracto de Chile de **Geofabrik** (OpenStreetMap, ODbL) con `osmium` + `netconvert`, con las mismas opciones que las zonas a mano. Se eligió Geofabrik y no Overpass porque Overpass respondió «at capacity» en las pruebas y los límites comunales necesitan relaciones completas. Además genera el índice de calles (`streets.jsonl`, comuna por punto en polígono), las comunas (OSM `admin_level=8`) y baja la capa SECTRA completa. Todo vive en `sim-data/city/` y **no se versiona**.

**¿Cómo se arma una zona?**
`app/zonebuild` recorta la red ciudad al bbox (`netconvert --keep-edges.in-geo-boundary`, mismos `edge_id` en todas las zonas), empareja los flujos SECTRA con las calles, muestrea rutas con `routeSampler`, agrega buses y exporta `zone.json`/`map.json`/`traffic_lights.json`. Tarda ~30–70 s para 1,5–2 km de lado (ver `docs/santiago.md`, Benchmarks). SUMO simula cada vehículo, así que una ciudad entera pasaría de segundos a horas por corrida: por eso zonas.

**¿Qué límites tienen las zonas recortadas?**
1) **Borde de zona:** solo se simula dentro del bbox; el tráfico que se desvía hacia afuera no se ve. 2) **SECTRA por capacidad:** los flujos son estimaciones, y fuera de Providencia la calidad del emparejamiento por nombre es menor (nombres antiguos, calles sin tramo). La escala sobre SECTRA parte en 0,4 y **se baja (0,33; 0,25; 0,2) si la red de la zona no absorbe la demanda** (menos de 92 % de autos logra entrar o más de 3 % de teleports); la escala usada queda en los supuestos de la zona. 3) **Semáforos generados:** los crea SUMO a partir de OSM (fases fijas), no son los programas reales de la UOCT. 4) Las zonas céntricas siguen saturadas: los números sirven para comparar escenarios, no para dimensionar. 5) **Comunas sin SECTRA:** la capa no trae flujos en **La Florida, Puente Alto, Peñalolén, El Bosque, San Bernardo y La Cisterna** (flujo 0 en todos sus tramos). Ahí la zona se arma con **demanda sintética** (viajes al azar, ajustados a lo que la red absorbe) y sus supuestos lo dicen en mayúsculas: sirve para explorar, no para presentar cifras.

**¿De dónde sale la demanda (cuántos autos y por dónde)?**
De la capa *"Flujo Vehicular en el Área Metropolitana de Santiago"* (fuente original **SECTRA**, publicada por el **Observatorio de Ciudades UC**). Con esos flujos por calle, la herramienta `routeSampler` de SUMO arma rutas que reproducen los flujos objetivo.

**¿Esos flujos son conteos reales?**
**No.** Son **estimaciones por capacidad/categoría de la vía** (valores que son casi múltiplos de ~1.111 veh/h por pista). Sirven para repartir la demanda entre ejes principales y secundarios, no para afirmar cuántos autos pasan un martes.

**¿Qué es la "escala 0,4"?**
Con los flujos SECTRA al 100% la red colapsa. Antes usábamos 60% por criterio, pero al simular una hora completa se vio que con 60% (y también con 45%) la red **no da abasto**: la fila de autos esperando entrar crece sin parar y cada vez menos viajes terminan. La ventana de 15 min lo escondía. Con **40%** la red está cargada (demora promedio ~2 min por viaje) pero estable: termina el 92–99% de los viajes medidos y el tiempo de viaje se mantiene. Es la demanda más alta que la red sostiene; sigue siendo un ajuste nuestro, no una medición.

**¿Y los buses?**
`buses.rou.xml` repite cada 15 min un patrón de 16 buses (~64 por hora). Son pocos para medir el beneficio de una pista bus (ver §10).

**¿Orígenes y destinos?**
Estimados (rutas aleatorias ajustadas a los flujos). No usamos la Encuesta Origen-Destino; sería el siguiente paso.

**Licencia:** la capa SECTRA/Observatorio UC es **CC BY-NC 4.0 (no comercial)**. Para una hackathon está bien; para un producto comercial habría que conseguir datos con otra licencia (aforos municipales, UOCT).

**Respuesta corta para el jurado:**
*"La red es real. La demanda está calibrada con flujos de SECTRA, que son estimaciones de capacidad, no conteos. Por eso no decimos 'esto va a pasar', sino 'bajo la misma demanda, esta alternativa es mejor o peor que la situación actual'. El siguiente paso es calibrar con aforos municipales."*

---

## 5. Simulación (SUMO)

**¿Qué es SUMO?**
Simulador de tráfico **microscópico** y open source (Eclipse): cada vehículo tiene su ruta, acelera, frena, cambia de pista y espera en los semáforos. Es distinto de los modelos **agregados** (asignación de tráfico tipo BPR/Wardrop, como usa YOLKA), que calculan flujos promedio por tramo.

**¿Qué se simula exactamente?**
Una hora de punta mañana con demanda constante. Las intervenciones se aplican en t=0 y los vehículos **se re-rutean** cada 60 s si su camino empeora: así aparecen los efectos secundarios (el tráfico se va por otras calles).
- **15 min de calentamiento, sin medir:** la simulación parte con las calles vacías, y eso no es una hora punta.
- **30 min de medición:** se miden los viajes cuya **salida programada** cae en esta ventana. Son los mismos vehículos en todos los escenarios.
- **15 min de margen**, con demanda: para que esos viajes alcancen a terminar. Los que igual no terminan cuentan como "viajes pendientes".

El tiempo de viaje se cuenta **desde la salida programada**, incluida la espera para entrar a la red. Si una medida bloquea los accesos, ese costo no desaparece del promedio.

**¿Por qué cambió esto (antes eran 15 min)?**
Con 15 min desde la red vacía se medían calles que todavía se estaban llenando, y ~29% de los autos seguía en la red al final, fuera del promedio: justo los viajes más largos. Además escondía que la demanda superaba la capacidad (ver §4, escala 0,4).

**¿Cuántas réplicas y por qué?**
**12.** Con la red cargada SUMO es caótico: un +1 s en un semáforo (sin efecto real) mueve el tiempo de viaje en ±10 s de una semilla a otra. Se mide así ([estudio de ruido](../simulation-api/docs/noise-study.md), `scripts/measure_noise.py`):

| Réplicas | Margen de error (IC 95%) del cambio en tiempo de viaje |
|---|---|
| 3 (lo que usábamos) | ±24 s |
| 8 | ±8 s |
| **12 (actual)** | **±6 s** |
| 20 | ±4,6 s |

Cambios menores que ese margen **no se distinguen del ruido**, y la API los marca así (`significant: false`). Más réplicas achican el margen, pero cada escenario tarda más. Baseline y propuesta usan **las mismas semillas** (42 a 53), así que se comparan por pares.

**¿Cómo se calcula el intervalo de confianza?**
Para cada semilla se calcula la diferencia propuesta − actual, y con esas 12 diferencias el IC 95% (t de Student). La unidad de réplica es la **semilla, no el viaje**: los ~6.000 viajes de una corrida comparten el mismo caos. Un IC sobre viajes daría márgenes falsamente chicos. Se aplica a cada métrica, al cambio medio por viaje y a cada grupo ("Salen de X").

**Entonces, ¿"empeora 3,5 s por viaje" es real?**
Con 12 réplicas, 3,5 s está dentro del margen de ±6 s: la respuesta honesta es "no se distingue del ruido", y así se muestra. Con 3 réplicas el margen era de ±24 s, así que esas cifras chicas no tenían respaldo.

**¿Cuánto tarda?**
~12–20 s por réplica de 1 hora sin otra carga, en paralelo (12 réplicas en 8 núcleos ≈ 30–60 s por escenario en providencia-oriente). En las zonas prioritarias de 1,8 km de lado sube a ~50 s (Las Condes) y ~2 min (Centro/Alameda, la más densa); ver `docs/santiago.md`, Benchmarks. Los escenarios precargados se calculan al arrancar la API (unos minutos) y quedan en caché.

**¿Qué son los "teleports" de los logs?**
Si un vehículo queda atascado más de 120 s, SUMO lo "teletransporta" para no bloquear la red. Hay ~370 por réplica de 1 hora (~2% de los vehículos). Es una limitación conocida de la simulación en red cargada.

**¿Qué pasa si se recalibra la demanda?**
Cada run guarda un "fingerprint" (hash de red + demanda). Si cambia, los resultados viejos se invalidan y se vuelve a simular.

---

## 6. Impact Score

**¿Qué es?**
Un resumen de 0 a 100 para comparar alternativas de un vistazo. **50 = neutro**, >50 mejora, <50 empeora. Lo calcula el backend de forma **determinista**: la IA lo explica, no lo inventa.

**¿Cómo se calcula?**
Promedio ponderado de la mejora % de cada métrica, cada una acotada a ±20%:

| Métrica | Peso |
|---|---|
| Tiempo de viaje promedio | 25% |
| Demora (tiempo detenido) | 20% |
| Largo de fila máximo | 15% |
| Vehículos que completan su viaje | 15% |
| Emisiones CO₂ | 15% |
| Viajes pendientes al final | 10% |

Score = 50 + (promedio ponderado) × 2,5. Un ±20% en todas las métricas da 0 o 100.

**Las métricas cuyo cambio no se distingue del ruido (IC 95% incluye el 0) aportan 0.** Un azar de la simulación no sube ni baja el score. Si ninguna métrica sale del ruido, el score es 50 y la explicación lo dice.

*Limitación conocida:* el largo de fila máximo casi no varía (se topa con el largo del tramo más largo de la zona), así que en la práctica ese 15% casi nunca mueve el score.

**Estrellas:** <35 → ★ · 35–44 → ★★ · 45–54 → ★★★ · 55–69 → ★★★★ · ≥70 → ★★★★★

**Complejidad:** según el tipo de medida (catálogo): semáforo y velocidad = baja; pista bus y cierre = media.

**Riesgo (efectos secundarios):** cuenta calles **no intervenidas** que empeoran su congestión en ≥15 puntos. 0–2 → bajo · 3–5 → medio · >5 → alto. Si los viajes pendientes suben más de 15% (y el cambio sale del ruido), el riesgo es alto. En el estudio de ruido, un +1 s en un semáforo empeora 0–1 calles en ≥15 pts; cerrar una pista en Lota, 15.

**¿Qué cuenta como "efecto por calle"?**
Calles con cambio de congestión **≥12 puntos** y al menos 30 vehículos. Los 12 puntos son el percentil 99,5 del ruido medido: con el umbral anterior (5 pts), un +1 s en un semáforo "afectaba" 13–19 calles. Ahora un caso sin efecto real muestra ~1. Se muestran las 20 más afectadas.

**¿Es un número validado?**
No. Es un **indicador comparativo bajo estos supuestos**. Los pesos son de criterio. Por eso siempre se muestra junto con las métricas originales y los efectos por calle.

**¿Un 54 contra un 48 es una diferencia real?**
Mirar las métricas: si sus cambios salen "dentro del ruido", ya aportan 0 al score. Lo que queda son cambios que sí se distinguen, pero los pesos del score son de criterio: el número en sí no está validado.

---

## 7. Análisis viaje a viaje y paradoja de Simpson

**¿Qué problema corrige?**
El promedio de la zona solo cuenta los viajes que **terminan**. Si una medida deja autos atascados, esos viajes largos salen del promedio y el promedio puede **mejorar justo porque la medida empeoró las cosas**. Es un sesgo de composición, primo de la paradoja de Simpson.

**¿Cómo lo corregimos?**
Comparamos **los mismos vehículos** (mismo id y misma semilla) en la situación actual y en la propuesta:
- **Viajes comparados:** terminan en ambos escenarios.
- **Viajes perdidos / nuevos:** terminaban antes y ahora no, o al revés.
- **Cambio medio por viaje**, y qué fracción empeora o mejora más de 15 s y 10%.
- **Grupos:** autos, buses y "salen de <calle>".
- **Advertencias automáticas**, por ejemplo: "695 viajes que terminaban en la situación actual ya no alcanzan a terminar."

**¿Por qué no usamos la mediana?**
Con datos reales la mediana por viaje es 0: la mayoría de los viajes no cambia. Lo informativo es el cambio medio y el balance entre los que empeoran y los que mejoran.

**¿Por qué "perdidos" es neto?**
Incluso un cambio casi neutro "pierde" ~4% de viajes y "gana" otros tantos por el caos de una red saturada. La advertencia se activa si el **neto** (perdidos − nuevos) supera el 5%.

**¿Sigue pasando con la ventana nueva?**
Mucho menos, y es intencional. Ahora se mide un conjunto fijo de viajes (los programados en la ventana), con margen para que terminen, y el tiempo cuenta desde la salida programada. Con eso los promedios de la zona dejaron de "mejorar" en las malas ideas. El ejemplo que usábamos (con 15 min, cerrar una pista en Lota "bajaba" el CO₂ 4,5%) ya no se da: con la ventana nueva el CO₂ **sube** 7,2%. El análisis viaje a viaje queda como **segunda verificación** y sigue avisando cuando se pierden viajes.

**Ejemplo real de viajes perdidos (12 réplicas):**
Darle casi todo el verde a una fase en Holanda / Nueva Providencia deja **~450 viajes por réplica sin terminar** (pendientes 212 → 666). La advertencia automática salta: "5.448 viajes que terminaban en la situación actual ya no alcanzan a terminar" (suma de las 12 réplicas).

### Mensaje para la presentación: "los promedios mienten"

**Rol en el pitch:** argumento de **credibilidad**, no eje principal. El eje sigue siendo *"el problema no se resuelve, se mueve"*. Esto responde la pregunta implícita *"¿por qué confiar en sus números?"* y nos diferencia: ninguno de los referentes del benchmark (§12) compara los mismos vehículos; todos muestran promedios antes/después.

**Frase:** *"Los promedios mienten; nosotros seguimos a cada vehículo."* Nombrar "paradoja de Simpson" una sola vez, como respaldo técnico, no como titular.

**Texto para la demo (20–30 s, justo después de la mala idea):**
> "Fíjense en dos cosas. Primero, cada número trae su margen de error: cerrar una pista en Lota suma 31 segundos por viaje, ± 8, en 12 simulaciones distintas. No es ruido. Segundo, seguimos a cada vehículo: los que salen de Los Leones pierden dos minutos. Y cuando una medida no cambia nada, Swagon lo dice: 'sin diferencia distinguible', en vez de venderte un segundo."

**Lo que NO hay que decir:**
- ❌ "Detectamos la paradoja de Simpson en Providencia". Con la ventana nueva ningún preset invierte el promedio. Lo que sí hay son viajes perdidos (Holanda) y grupos que divergen del total (Los Leones).
- ❌ Explicar la estadística en detalle frente a un jurado no técnico. Basta "margen de error" y "dentro del ruido".

**Si un jurado técnico pregunta:** *"Simpson es cuando el total muestra una tendencia y los grupos la contraria, porque cambia la composición. En tráfico pasa porque el promedio solo cuenta los viajes que terminan: si una medida atasca autos, salen del promedio. Lo corregimos emparejando cada vehículo consigo mismo (misma semilla, mismo id) y separando por tipo de vehículo y calle de origen."*

**5.º preset (`preset-providencia-oriente-promedio-engana-holanda`):** casi todo el verde a una fase del semáforo Holanda / Nueva Providencia (8 s vs 90 s) + cierre de una pista en Andrés Bello.
- **Antes** (15 min, 3 réplicas): el promedio de la zona "mejoraba" 1,6% y el score daba 50. Era el ejemplo de promedio engañoso.
- **Ahora** (ventana nueva, 12 réplicas): **score 15 ★**. Tiempo de viaje +70 s (+29%, IC 61 a 79), pendientes 212 → 666, buses +170 s por viaje. Ya no engaña a nadie: la medición corregida lo muestra como lo peor del guion.
- Guion posible: *"Con la medición de antes, esto parecía neutro. Al medir bien (calentamiento, ventana completa, margen de error), resulta ser lo peor."* Es el mismo mensaje de credibilidad, ahora con un caso real de cómo cambió nuestro propio número.

---

## 8. La IA

**¿Qué hace?**
Traduce una pregunta ("¿qué pasa si cierro esta calle?") a una intervención concreta, explica los resultados en palabras y sugiere alternativas. Usa nuestra API como herramientas.

**¿Qué no hace?**
No simula, no calcula métricas, no recalcula ni contradice el Impact Score, no decide.

**¿Qué pasa si la IA falla?**
El backend responde con un resumen determinista armado desde la comparación y lo marca `source: "fallback"`. Si responde la IA: `source: "llm"`.

**¿Puede la IA inventar datos?**
Las cifras deben salir de `GET /comparison`. Los **supuestos los reemplaza siempre el backend** por la lista oficial de la zona. El ejemplo inicial de César decía "calibrado con Google": es cierto para **su** simulador, pero falso para el nuestro (SECTRA), y el backend lo pisa.

**Contrato acordado con César:**
`POST /ask` recibe `{question, zone_id, selected_edge_id?, scenario_id?}` y responde `{answer, scenario_id, recommendation{text, scenario_id}, affected_edges[], assumptions[]}`.

**Estado (2026-12-06):** conectado. El servicio de César vive en `ai-service/` (Express + OpenAI gpt-4.1) y expone `POST /ask`, que **lee los números de simulation-api** (comparación, Impact Score, viaje a viaje) y solo redacta. Sin `scenario_id`, traduce la pregunta a una intervención del catálogo (cierre de pista, pista bus, velocidad), la crea y la simula **en simulation-api** (~40–90 s con la medición actual). La recomendación se valida: solo un preset con mejor score. Fuera del catálogo (p. ej. semáforos) responde 422 y simulation-api muestra el motivo. Su SUMO propio (red y demanda calibrada con Google Routes) sigue en el repo pero **no se usa** en `/ask`. Sin `OPENAI_API_KEY` o con la IA caída, simulation-api responde con su resumen determinista (`source: fallback`). Costo: cada pregunta nueva son 1–2 llamadas a gpt-4.1 (centavos); las repetidas salen de caché.

---

## 9. Informe PDF

**¿Qué es?**
`GET /api/v1/scenarios/{id}/report` genera un informe de 5 páginas para llevar a una reunión técnica: resumen con Impact Score, mapa de impacto, métricas, efectos por calle, análisis viaje a viaje, explicación con recomendación, y supuestos con un recuadro "Qué NO dice este informe".

**¿Por qué importa?**
Convierte el prototipo en una herramienta de trabajo: el resultado se puede discutir, cuestionar y archivar. El formato se inspira en un Informe de Mitigación de Impacto Vial (IMIV) — *pendiente confirmar con el mentor si a eso se refería con "informes viales"*.

**Detalles técnicos:** HTML con plantilla Jinja → PDF con WeasyPrint (solo en Docker; en Mac usar `?format=html`). El diseño vive en `simulation-api/app/reports/templates/` y se puede reemplazar sin tocar la lógica.

---

## 10. Escenarios de la demo (números reales, SUMO, 12 réplicas, IC 95%)

15 min de calentamiento + 30 min medidos + 15 min de margen; demanda SECTRA × 0,4. Baseline: tiempo de viaje 238,9 s, demora 130,6 s, 5.668 viajes medidos terminan y 212 quedan pendientes (por réplica). Recalculado el 2026-12-06.

| Escenario | Score | Lo que hay que saber |
|---|---|---|
| **Cerrar una pista en Lota** ("mala idea") | **23** ★ · riesgo alto | Tiempo de viaje **+31,5 s (+13%, IC +24 a +39)**, demora +20%, pendientes 212 → 347, CO₂ +7%. Todo fuera del ruido. Calles no intervenidas que empeoran claramente: Adelaida La Fetra +77 pts, Josué Smith Solar +73, Suecia +52, Los Leones +40. **Los que salen de Los Leones: +121 s por viaje.** |
| **Más verde para Andrés Bello en Nueva de Lyon** ("alternativa") | **50** ★★★ | **Ningún indicador sale del ruido** (tiempo de viaje −0,7 s, IC −6,5 a +5,1). Ninguna calle cambia sobre el umbral. Es "no hace daño", **no "mejora"**. Antes se mostraba como mejora de −1,3 s: era ruido. |
| **Prioridad a Lota en el cruce con Los Leones** ("trade-off") | **50** ★★★ · riesgo alto | El total de la zona queda dentro del ruido, pero viaje a viaje **sí empeora: +11,5 s (IC +0,8 a +22)**, y los que salen de Los Leones pierden **+31 s (IC +23 a +39)**. Los Leones +33 pts y Suecia +21 empeoran; Lota se alivia (−17 pts). Sirve para mostrar que el promedio de la zona no basta: el costo cae en una calle. |
| **Pista exclusiva bus en Andrés Bello** | **50** ★★★ | Todo dentro del ruido. Buses −20 s por viaje, pero el IC (−50 a +10) incluye el 0: con ~29 buses por réplica no se puede afirmar beneficio. Explicarlo como límite de los datos. |
| **Casi todo el verde a una fase en Holanda** (5.º) | **15** ★ · riesgo alto | Tiempo de viaje +70 s (+29%), pendientes 212 → 666, buses +170 s. Ver §7. |

**Consecuencia para el guion:** la "alternativa" ya no se puede presentar como mejora. Opciones: (a) presentarla como "la opción que no hace daño" frente a la mala idea; (b) correr `scripts/explore_presets.py` con la medición nueva para buscar un ajuste con mejora fuera del ruido, si existe (~20–40 min de cómputo).

---

## 11. Preguntas difíciles del jurado

**"¿Esto no es solo un mock?"**
La simulación es SUMO real sobre red OSM, con 12 réplicas y margen de error en cada número; se puede mostrar en los logs y en Swagger.

**"¿Cómo saben que una diferencia no es azar?"**
Cada escenario se simula 12 veces con semillas distintas, siempre las mismas para la situación actual y la propuesta. Con las 12 diferencias se calcula un intervalo de confianza 95%. Si incluye el 0, mostramos "sin diferencia distinguible" y el cambio no cuenta para el score. El tamaño del ruido lo medimos con intervenciones casi nulas ([estudio de ruido](../simulation-api/docs/noise-study.md)).

**"¿Por qué confiar en los números si la demanda no es real?"**
No pedimos confiar en el número absoluto. Comparamos alternativas **bajo la misma demanda**: si cerrar una pista empeora 15 calles con esta demanda, es una alerta razonable para estudiarla antes de ejecutarla. El siguiente paso es calibrar con aforos.

**"¿Qué diferencia hay con Waze o Google Maps?"**
Ellos describen el tráfico de hoy y rutean a cada conductor. Swagon simula un **cambio que todavía no existe** y su efecto en toda la red.

**"¿Por qué no usar PTV Vissim o Aimsun?"**
Son las herramientas profesionales, caras y de semanas de modelación experta. Swagon apunta a la primera conversación: comparar varias alternativas en minutos y llegar a la reunión con evidencia, no a reemplazar un estudio formal.

**"¿El Impact Score no es arbitrario?"**
Sus pesos son de criterio, sí. Por eso es determinista, explicable (cada score trae su "por qué") y siempre va con las métricas originales. Es una ayuda para navegar alternativas, no un veredicto.

**"Las mejoras son muy chicas."**
Sí, y es honesto: en una zona saturada no hay soluciones mágicas. El valor principal es **detectar malas ideas** y sus costos ocultos antes de gastar en ellas.

**"¿Qué hace la IA que no haga una regla?"**
Entiende preguntas abiertas, conecta la medida con la calle del mapa y redacta la explicación para una persona no técnica. Pero no toca los números: eso es deliberado para que no "alucine" resultados.

**"¿Escala a toda la ciudad?"**
No con microsimulación en tiempo de demo, y no es el objetivo: el caso de uso es un corredor o una zona de pocas manzanas, que es donde se toman estas decisiones. Más zonas sí: hoy se generan solas desde la red ciudad (30–70 s), pero su demanda sigue siendo SECTRA por capacidad: calibrarla bien requiere aforos.

**"¿Quién paga por esto?"**
Municipalidades (reclamos por puntos conflictivos), y quienes deben presentar estudios de impacto vial (inmobiliarias, centros comerciales). Un piloto realista: una zona, un objetivo, 2–4 escenarios, datos acordados con el municipio.

**"¿Por qué el CO₂ mejora si la medida es mala?"**
Ver §7: menos vehículos completan su viaje. Es justamente lo que nuestro análisis viaje a viaje detecta.

---

## 12. Competencia y referentes

Detalle en el [benchmark](../reports/Benchmark%20Swagon%20digital%20twins.md) (archivo local del equipo).

| Referente | Qué tomar | Diferencia con Swagon |
|---|---|---|
| **SENDA Lab** | Flujo mapa → intervención → **informe con trazabilidad** | Su informe se declara ilustrativo y sin calibración |
| **YOLKA** (Cracovia) | La demo pública más fácil de recorrer | Modelo **agregado** (BPR/Wardrop), no microsimulación |
| **SIPD-M** | Piloto municipal acotado (3–5 intersecciones, 30–60 días) | Oferta de validación, no herramienta interactiva |
| **Chattanooga (paper IEEE)** | SUMO + corredor real + mostrar consecuencias desfavorables | Estudio académico, no producto |
| **PTV Vissim / Aimsun** | Estándar profesional | Caros y lentos de modelar |

**Nuestro espacio:** entre una demo rápida tipo YOLKA y un estudio técnico pesado: comparar escenarios en una zona, ver efectos secundarios y entregar un resultado auditable, con los límites a la vista.

---

## 13. Glosario

- **Baseline / situación actual:** el escenario sin intervenciones, contra el que se compara todo.
- **Escenario:** conjunto de intervenciones sobre una zona.
- **Run:** una simulación de un escenario (12 réplicas promediadas, con IC 95%).
- **Edge:** tramo de calle en SUMO (una calle tiene varios edges, uno por sentido y cuadra; por eso una calle puede aparecer repetida).
- **Congestión (0–100%):** 1 − velocidad media / velocidad máxima del tramo.
- **Viajes pendientes:** viajes programados en la ventana de medición que no terminaron al final del margen (incluye los que ni alcanzaron a entrar a la red).
- **IC 95% / "dentro del ruido":** rango en que cae el cambio real con 95% de confianza, calculado con la diferencia por réplica. Si incluye el 0, el cambio no se distingue del azar de la simulación.
- **Teleport:** vehículo que SUMO mueve por estar atascado >120 s.
- **Réplica / semilla:** repetición con otra aleatoriedad; promediar reduce el ruido.
- **SECTRA:** Programa de Vialidad y Transporte Urbano del Estado de Chile; estudios y modelos de transporte.
- **UOCT:** Unidad Operativa de Control de Tránsito (opera los semáforos de Santiago).
- **IMIV:** Informe de Mitigación de Impacto Vial (exigido a ciertos proyectos inmobiliarios; lo revisan las municipalidades).
- **OSM:** OpenStreetMap.
- **Valhalla:** motor de ruteo open source sobre OSM (rutas, isócronas). Lo evaluamos y **no** lo usamos: usa velocidades fijas, no la congestión simulada.

---

## 14. Levantar y verificar

```bash
docker compose up --build -d simulation-api        # API + SUMO en :8000
docker compose logs -f simulation-api              # buscar "engine sumo" y "SUMO run ... seed=42 … 53"
cd frontend && cp .env.example .env.local          # VITE_USE_MOCK=false, VITE_API_URL=http://localhost:8000/api/v1
npm install && npm run dev                         # front en :5173
```

- Swagger: http://localhost:8000/docs
- Informe de ejemplo: http://localhost:8000/api/v1/scenarios/preset-providencia-oriente-mala-idea-cierre-lota/report
- Con IA (cuando exista o con la simulada): `AI_SERVICE_URL=http://host.docker.internal:8001 docker compose up -d`
- Colección Postman: `simulation-api/postman/` (local).

---

## 15. Pendientes conocidos

- Servicio de IA de César (contrato acordado, §8).
- Front: usar `POST /assistant/ask`, mostrar `source`, resaltar `affected_edges`, mostrar `trip_analysis.warnings`, botón "Descargar informe".
- Diseño final del informe (prompt para Claude Design listo).
- Pista bus: la demanda tiene muy pocos buses (~29 por réplica en la ventana) para mostrar beneficio fuera del ruido.
- Guion: buscar una "alternativa" con mejora fuera del ruido (`scripts/explore_presets.py` con la medición nueva) o presentarla como "no hace daño".
- Validación externa: comparar la situación actual simulada con datos observados (tiempos de viaje o aforos). Hoy los números son comparativos, no predictivos.
- `max_queue_length` casi no varía (topa con el tramo más largo): revisar si sigue pesando 15% en el score.
- Confirmar con el mentor qué quiso decir con "informes viales" (¿IMIV?) y "PTRouting" (¿ruteo de transporte público?).
- Actualizar el product brief: dice "demanda sintética"; hoy es SECTRA, la red cubre Santiago urbano y hay 5 zonas prioritarias (+ exploradas bajo pedido).
