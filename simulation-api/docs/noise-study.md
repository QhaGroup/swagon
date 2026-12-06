# Estudio de ruido: providencia-oriente

Generado por `scripts/measure_noise.py`. No editar a mano: volver a correr si cambia la red, la demanda o la ventana.

- Ventana: 15 min de calentamiento + 30 min medidos + 15 min de margen.
- 12 semillas por escenario; ~43.2 s por simulación.
- Casos nulos: +1 s a la primera fase de 3 semáforos grandes (sin efecto real esperable).

## 1. Réplicas

Desviación estándar de la diferencia pareada por semilla (casos nulos): `avg_travel_time` 9.71, `avg_waiting_time` 8.46, `max_queue_length` 0.05, `throughput` 37.49, `pending_trips` 37.49, `co2_total` 69.1.

| Réplicas | Semiancho IC 95% tiempo de viaje (s) | Demora (s) | Viajes terminados (veh) |
|---|---|---|---|
| 3 | ±24.11 | ±21.01 | ±93.14 |
| 5 | ±12.05 | ±10.5 | ±46.55 |
| 8 | ±8.12 | ±7.07 | ±31.35 |
| 10 | ±6.94 | ±6.05 | ±26.82 |
| 12 | ±6.17 | ±5.37 | ±23.82 |
| 15 | ±5.38 | ±4.68 | ±20.76 |
| 20 | ±4.54 | ±3.96 | ±17.55 |

Objetivo de referencia: semiancho IC 95% del tiempo de viaje ≤ 1% del baseline (2.4 s) → no se alcanza ni con 20 réplicas. En producción se usan **12** (`APP_SIM_REPLICATIONS`), por costo de cómputo: cambios menores que el semiancho de esa fila no se distinguen del ruido y la API los marca así. Baseline: tiempo de viaje 238.9 s.

## 2. Falsos positivos

Con 12 réplicas, fracción de métricas de los casos nulos que salen "significativas": **0%** (lo esperable con IC 95% es ~5%; son pocas pruebas y `throughput` y `pending_trips` son complementarias, así que no son independientes). Un +1 s en un cruce grande puede tener además un efecto real pequeño.

## 3. Ruido por calle

|Δ congestión| en casos nulos (679 calle-casos con ≥30 vehículos, ~226 por caso): p95 = 0.06, p99,5 = 0.11, máx = 0.22.

Umbrales sugeridos: efecto por calle ≥ 0.11 y efecto secundario ≥ 0.15 (p99,5 del ruido; umbrales en uso: 0.12 y 0.15). La tabla de abajo cuenta calles con los umbrales en uso.

## 4. Detalle por escenario

| Escenario | Δ tiempo de viaje (IC 95%) | ¿Distinguible? | Calles ≥ umbral | Calles que empeoran ≥ secundario |
|---|---|---|---|---|
| null:Avenida Apoquindo / Avenida Tobalaba | +0.5 s [-4.5, 5.5] | no | 1 | 1 |
| null:San Pío X / Avenida Holanda | +4.0 s [-2.1, 10.2] | no | 2 | 1 |
| null:Avenida Andrés Bello / Nueva Los Leones | -6.2 s [-13.4, 0.9] | no | 0 | 0 |
| contrast:Cerrar una pista en Lota | +31.4 s [23.7, 39.2] | sí | 18 | 15 |
