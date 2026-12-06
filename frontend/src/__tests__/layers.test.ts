import { describe, expect, it } from 'vitest'
import { laneColors, layerOptions, legendOf, paintFor, speedBands, speedRatio } from '../layers'

describe('layers', () => {
  it('calcula la velocidad medida sobre el límite', () => {
    expect(speedRatio(25, 50)).toBe(0.5)
    expect(speedRatio(60, 50)).toBe(1.2)
  })
  it('devuelve -1 si falta la velocidad o el límite', () => {
    expect(speedRatio(undefined, 50)).toBe(-1)
    expect(speedRatio(30, 0)).toBe(-1)
    expect(speedRatio(NaN, 50)).toBe(-1)
  })
  it('la congestión usa el estilo de siempre y las otras capas traen color y grosor', () => {
    expect(paintFor('congestion')).toBeNull()
    for (const layer of ['lanes', 'speed', 'busable'] as const) {
      const p = paintFor(layer)
      expect(p?.color).toBeTruthy(); expect(p?.width).toBeTruthy()
    }
  })
  it('las bandas de velocidad parten en 0 y crecen', () => {
    expect(speedBands[0].from).toBe(0)
    expect(speedBands.map((b) => b.from)).toEqual([...speedBands.map((b) => b.from)].sort((a, b) => a - b))
  })
  it('la leyenda de pistas tiene un color por cantidad de pistas', () => {
    expect(legendOf('lanes')).toHaveLength(laneColors.length)
    expect(legendOf('congestion')).toBeNull()
    expect(layerOptions.map(([id]) => id)).toEqual(['congestion', 'lanes', 'speed', 'busable'])
  })
})
