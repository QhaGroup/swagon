/** Escala de congestión (0 a 1) compartida por mapa, lista y leyenda. */
export const levels = [
  { from: 0, label: 'Fluido', color: '#0f9f74' },
  { from: 0.25, label: 'Moderado', color: '#eab308' },
  { from: 0.5, label: 'Alto', color: '#f97316' },
  { from: 0.75, label: 'Crítico', color: '#d93a55' },
]
export const levelOf = (v: number) => [...levels].reverse().find((l) => v >= l.from) ?? levels[0]
