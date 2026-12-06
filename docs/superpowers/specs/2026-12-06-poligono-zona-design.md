# Polígono de la zona — diseño corto

**Fecha:** 2026-12-06 · **Tamaño:** cambio chico (aditivo, contrato 0.7.0)

## Intención
En la demo el flujo parte eligiendo el área en un mapa de Santiago. El front quiere dibujar un polígono y
necesita que el backend garantice que el puntaje, los IC y el análisis viaje a viaje corresponden a esa área,
sin recortar nada por su cuenta. Se muestran dos escenarios: calle cortada y semáforo.

## Decisiones (del usuario)
- Polígono = la zona misma, preconstruida antes de la demo (no se dibuja ni simula en vivo).
- Solo `providencia-oriente`.

## Enfoques considerados
1. **Polígono = zona preconstruida** (elegido): cero riesgo en vivo; las métricas ya son del área completa.
2. Sub-polígono dentro de una zona: exige guardar rutas por viaje y recalcular IC sobre subconjuntos. Descartado: más trabajo, no agrega a la demo.
3. Polígono libre que genera zona en vivo: minutos por zona y calibración sin revisar. Descartado por riesgo.

## Diseño
- **Contrato 0.7.0 (aditivo):** `ZoneInfo.polygon` y `MapResponse.zone.polygon`, geometría GeoJSON `Polygon`
  (`[lon, lat]`, anillo cerrado). Descripción: "Área exacta que cubre la simulación; todas las métricas, IC y
  `trip_analysis` corresponden a esta área." `bbox` se mantiene.
- **Datos:** `zone.json` acepta `polygon`. Si falta, el backend lo deriva del `bbox` (rectángulo), porque la red
  SUMO se recortó por ese `bbox`: el polígono es el borde real de lo simulado. `build_zone.py` lo escribe en zonas nuevas.
- **Escenarios de demo:** los presets existentes "cierre de pista en Lota" (mala idea, +31 s, significativo) y
  "semáforo Andrés Bello / Nueva de Lyon". Ojo: el semáforo hoy queda dentro del ruido; se muestra como tal.
- **FAQ:** fila nueva en la tabla de estado y pregunta "¿Qué es el polígono de la zona?".
- **Tests:** zona con y sin `polygon` en `zone.json`; `/zones` y `/map` lo devuelven.

## No-objetivos
- Polígono con forma libre (no rectangular): requiere reconstruir la red, recalibrar y recalcular todas las
  cifras del FAQ. Queda como paso siguiente si se pide.
- Filtrar resultados por sub-área. Más zonas. Generación en vivo.

## Anti-objetivo
Que el front muestre un polígono distinto al área simulada (se vería como precisión que no existe).
