import type { Comparison } from './api'
import { shortName } from './ask'
import { isNoise } from './significance'

const list = (names: string[]) => names.length > 1 ? `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}` : names[0]

/** Resume en una frase qué calles mejoran y cuáles empeoran, solo con datos de la comparación. */
export function conclusion(impacts: Comparison['edge_impacts']) {
  const names = (effect: string) => [...new Set(impacts.filter((e) => e.effect === effect && e.name).map((e) => shortName(e.name!)))].slice(0, 2)
  const up = names('improved'), down = names('worsened').filter((n) => !up.includes(n))
  if (up.length && down.length) return `Mejora ${list(up)}, pero empeora ${list(down)}.`
  if (up.length) return `Mejora ${list(up)} sin empeorar otras calles de forma relevante.`
  if (down.length) return `Empeora ${list(down)} sin mejoras relevantes en otras calles.`
  return 'Ninguna calle cambia de forma significativa por sí sola.'
}

/**
 * Avisos para no leer mal un promedio (sesgo de composición, el mismo problema de la paradoja de Simpson).
 * El motor promedia solo los viajes terminados, y el total de la zona puede ocultar lo que pasa calle a calle.
 */
export function caveats(metrics: Comparison['metrics'], impacts: Comparison['edge_impacts']) {
  const notes: string[] = []
  const by = (key: string) => metrics.find((m) => m.key === key)
  const done = by('throughput')
  if (done && done.delta !== 0) notes.push(`Los promedios cuentan solo viajes terminados y aquí no son los mismos: ${done.baseline.toLocaleString('es-CL')} antes, ${done.proposed.toLocaleString('es-CL')} después.${done.delta < 0 ? ' Los que no alcanzaron a llegar quedan fuera del promedio.' : ''}`)
  const travel = by('avg_travel_time')
  const up = impacts.filter((e) => e.effect === 'improved').length, down = impacts.length - up
  // Si el backend dice que el cambio del promedio es ruido, no hay "mejora" ni "empeora" que contrastar.
  if (travel && travel.delta !== 0 && !isNoise(travel.significant)) {
    if (travel.improved && down) notes.push(`El promedio de la zona mejora, pero hay calles que empeoran (${down}).`)
    if (!travel.improved && up) notes.push(`El promedio de la zona empeora, pero hay calles que mejoran (${up}).`)
  }
  return notes
}
