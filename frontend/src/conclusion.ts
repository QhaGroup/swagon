import type { Comparison } from './api'
import { shortName } from './ask'

const list = (names: string[]) => names.length > 1 ? `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}` : names[0]

/** Resume en una frase qué calles mejoran y cuáles empeoran, solo con datos de la comparación. */
export function conclusion(impacts: Comparison['edge_impacts']) {
  const names = (effect: string) => [...new Set(impacts.filter((e) => e.effect === effect && e.name).map((e) => shortName(e.name!)))].slice(0, 2)
  const up = names('improved'), down = names('worsened').filter((n) => !up.includes(n))
  if (up.length && down.length) return `Mejora ${list(up)}, pero empeora ${list(down)}.`
  if (up.length) return `Mejora ${list(up)} sin empeorar otras calles de forma relevante.`
  if (down.length) return `Empeora ${list(down)} sin mejoras relevantes en otras calles.`
  return 'La congestión de cada calle casi no cambia.'
}
