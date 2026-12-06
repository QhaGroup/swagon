# Swagon: Product Brief

> **"¿Qué pasaría si hacemos este cambio?"**, respondido antes de invertir tiempo y recursos en implementarlo físicamente.

## Visión del producto

Una plataforma de **Digital Twin aplicada a movilidad urbana** para evaluar cambios viales antes de implementarlos en el mundo real.

La propuesta de valor no es reemplazar al ingeniero de transporte, sino **aumentar su capacidad de análisis**:

- Explorar múltiples alternativas.
- Simular escenarios hipotéticos.
- Medir impacto, incluidos los efectos secundarios.
- Tomar decisiones basadas en evidencia.

## Problema que resolvemos

Hoy, una decisión de infraestructura vial requiere:

1. Recopilar información del sistema actual.
2. Construir modelos.
3. Ejecutar simulaciones.
4. Analizar resultados.
5. Preparar informes para la toma de decisiones.

Este proceso puede tomar **semanas** y limita la cantidad de alternativas que un equipo alcanza a evaluar.

Además, **una mejora en un punto puede generar problemas en otro**: un cambio puede descongestionar una intersección y trasladar la congestión a una calle secundaria. El desafío no es solo reducir la congestión, sino **entender el impacto global del sistema**.

## Usuarios y clientes

### Usuario directo: ingenieros de movilidad y transporte

Personas responsables de analizar la congestión, diseñar mejoras, evaluar infraestructura y justificar decisiones técnicas.

Preguntas que necesitan responder:

- ¿Qué pasa si modificamos un semáforo?
- ¿Qué pasa si cerramos o reasignamos una pista?
- ¿La congestión disminuye o solamente se mueve a otro punto?

### Clientes potenciales

| Cliente | Caso de uso típico |
|---|---|
| **Municipalidades** | Reclamos por un punto conflictivo: cambios semafóricos, restricciones de circulación, nuevas configuraciones viales |
| **Organismos públicos** (MTT, UOCT, planificación urbana, gobiernos regionales) | Nuevos accesos, modificaciones urbanas, planificación de infraestructura |
| **Concesionarias de autopistas** | Cambios operacionales, impacto de obras, optimización de flujo |
| **Empresas privadas** (centros comerciales, inmobiliarias, parques industriales) | "¿Qué impacto tendrá este proyecto en la movilidad del sector?" |

## Persona principal: Carolina, ingeniera de movilidad municipal

Carolina analiza problemas de tráfico y propone mejoras.

**Dolores**

- Recibe reclamos ciudadanos.
- Tiene presión para justificar sus decisiones.
- Necesita evaluar varias alternativas y tiene poco tiempo para probarlas.
- Necesita anticipar efectos secundarios.

**Lo que necesita responder**

- ¿Dónde y cuándo se produce la congestión?
- ¿Qué alternativas existen?
- ¿Cuál genera mayor beneficio?
- ¿Qué efectos secundarios tendrá?

## Customer journey

### 1. Detectar el problema

Carolina recibe un reclamo: *"El acceso a la zona presenta congestión todas las mañanas"*. Necesita entender dónde ocurre, cuándo y qué alternativas existen.

### 2. Abrir el análisis

Carolina entra a la plataforma y elige la zona (por ejemplo, un acceso con congestión matinal). El sistema carga el Digital Twin del área en el perfil **punta mañana (08:00-09:00)**:

- Calles, intersecciones y semáforos (desde OpenStreetMap).
- Situación actual simulada, con un **mapa de congestión por calle** que muestra *dónde* está el problema.

### 3. Formular hipótesis

Carolina propone alternativas haciendo clic en el mapa o preguntándole al asistente en lenguaje natural:

| Alternativa | Ejemplo | Complejidad |
|---|---|---|
| **A. Ciclo semafórico** | Verde del acceso principal de 42 s a 60 s | Baja |
| **B. Prioridad al transporte público** | Pista exclusiva bus en el eje principal | Media |
| **C. Cierre o reasignación de pista** | Cerrar una pista por obras | Media |
| **D. Velocidad máxima** | Bajar a 30 km/h en un tramo | Baja |

### 4. Simular

El sistema ejecuta cada escenario en segundos y obtiene:

- Tiempo de viaje promedio y velocidad promedio.
- Demora promedio (tiempo detenido).
- Largo de fila promedio y máximo.
- Vehículos que completan su viaje y viajes pendientes al final.
- Emisiones de CO₂.
- Congestión y velocidad **por calle**.

### 5. Comparar

La plataforma muestra cada alternativa contra la situación actual:

| Métrica | Actual | Alternativa A |
|---|---|---|
| Demora promedio | 4,5 min | 3,1 min (−31%) |
| Fila máxima | 320 m | 190 m (−41%) |
| Viajes pendientes | 140 | 110 (−21%) |

Y **hace visibles los efectos secundarios**:

> *"La congestión bajó 15 puntos en el acceso principal, pero subió 8 puntos en la calle transversal."*

Cada alternativa recibe un **Impact Score** (ver más abajo) para comparar opciones de un vistazo.

### 6. Decidir

Carolina obtiene evidencia para justificar una intervención, presentar resultados y comparar alternativas.

**La IA no decide. El profesional toma mejores decisiones.**

## Momento mágico de la demo

> **Usuario:** "¿Qué pasa si cierro esta pista?"

El sistema:

1. Traduce la pregunta a una intervención concreta (el agente IA usa la API de simulación como herramienta).
2. Crea el escenario y ejecuta la simulación (menos de ~30 s, o resultado precalculado).
3. Compara contra la situación actual, incluido el impacto calle por calle.
4. Explica las consecuencias y sugiere alternativas, que también puede simular:

> *"Cerrar la pista aumenta la fila máxima un 35% y desvía tráfico hacia Estado y San Antonio. Recomiendo, en cambio, ajustar el ciclo del semáforo Alameda/Estado: reduce la demora un 14%, con baja complejidad de implementación."*

Hay dos caminos para llegar al mismo resultado:

- **Clic en el mapa:** el usuario selecciona la calle o el semáforo y configura la intervención.
- **Pregunta al asistente:** el agente arma la intervención por el usuario.

## Impact Score

Además de las métricas técnicas, entregamos una evaluación orientada a la decisión. Es **determinista y explicable**: la IA lo explica, no lo inventa.

| Dimensión | Cómo se calcula |
|---|---|
| **Impacto** (0-100, ★1-5) | Promedio ponderado de la mejora % de cada métrica clave (tiempo de viaje, demora, fila máxima, throughput, pendientes, CO₂), acotado a ±20%. 50 = neutro |
| **Complejidad** (baja/media/alta) | Según el tipo de intervención: semáforo y velocidad = baja; pista bus y cierre = media |
| **Riesgo** (bajo/medio/alto) | Según los efectos secundarios: cuántas calles *no intervenidas* empeoran, y si los viajes pendientes suben más de 15% |

Ejemplo:

> **Alternativa A, ciclo semafórico:** ★★★★ · Complejidad baja · Riesgo medio
> - Fila máxima mejora 8%
> - Efecto secundario: Estado +8 pts de congestión

Esto transforma el producto de **"un simulador"** en **"una herramienta de planificación y decisión"**.

## Posicionamiento

| ❌ No vender como | ✅ Vender como |
|---|---|
| "Una IA que controla el tráfico" (genera desconfianza: la decisión debe ser humana) | "Una plataforma de decisión para ingenieros urbanos basada en Digital Twins" |

La IA **analiza, explica, compara y recomienda**. El profesional **decide**.

## Alcance de la demo (hackathon)

| Incluido | Fuera de alcance (visión) |
|---|---|
| 3 a 5 zonas reales de OpenStreetMap, elegidas según disponibilidad de datos | Cualquier zona de la ciudad bajo demanda |
| Un perfil de demanda por zona (punta mañana) | Selector de horario, día y estacionalidad |
| 4 intervenciones: semáforo, cierre de pista, pista bus, velocidad | Nuevas calles, pistas adicionales, construcciones, rotondas |
| Métricas globales y por calle, Impact Score | Diagnóstico automático de causas |
| Agente IA que explica y propone | Optimización automática de toda la red |

### Sobre los datos (respuesta preparada para el jurado)

> *"¿De dónde salen los flujos vehiculares?"*

La red vial es real (OpenStreetMap). En el MVP, la demanda es **sintética** (generada con las herramientas de SUMO) y está ajustada para ser plausible en cada zona. Las comparaciones son válidas porque todos los escenarios usan exactamente la misma demanda. El siguiente paso es **calibrar con conteos reales** (UOCT, municipios, datos de GPS). Si en la hackathon conseguimos conteos de alguna zona, los usamos y lo destacamos.

## Guion de demo (~3 minutos)

| # | Tiempo | En pantalla | Mensaje |
|---|---|---|---|
| 1 | 0:00 | Problema + persona | "Carolina recibe reclamos y tarda semanas en evaluar una alternativa" |
| 2 | 0:30 | Elegir zona → mapa con congestión actual | "Este es el Digital Twin del acceso, en punta mañana" |
| 3 | 1:00 | "¿Qué pasa si cierro esta pista?" en el chat | Momento mágico: simulación en vivo |
| 4 | 1:30 | Comparación + mapa de efectos secundarios | "Mejora aquí, pero empeora allá" |
| 5 | 2:00 | El agente propone ajustar el semáforo y lo simula | Impact Score lado a lado: ★ vs ★★★★ |
| 6 | 2:30 | Cierre | "No predecimos el futuro: permitimos experimentar futuros posibles" |

**Plan B:** los escenarios del guion están precalculados (caché), y el motor fake respalda la demo si SUMO falla.

## Norte del proyecto

Cada decisión técnica debe responder: **"¿Esto ayuda al usuario a tomar mejores decisiones urbanas?"**

El objetivo no es construir el simulador más complejo, sino la herramienta que conecta:

```
Pregunta humana → Digital Twin → Simulación → Análisis → Decisión informada
```

## Principio fundamental

> **No estamos prediciendo el futuro.**
> **Estamos permitiendo experimentar futuros posibles antes de tomar decisiones reales.**
