import { describe, expect, it } from 'vitest'
import { distanceToLine, groups, nearbyFrom } from '../map/context'

const line = [[-70.6, -33.42], [-70.6, -33.419]] // ≈ 111 m de norte a sur
const east = (m: number) => -70.6 + m / 92900

describe('entorno', () => {
  it('mide cerca de 0 m un punto sobre el trazado y la distancia lateral correcta', () => {
    expect(distanceToLine([-70.6, -33.4195], line)).toBeLessThan(1)
    expect(distanceToLine([east(90), -33.4195], line)).toBeGreaterThan(88)
    expect(distanceToLine([east(90), -33.4195], line)).toBeLessThan(92)
  })
  it('mide hasta el extremo cuando el punto queda más allá del trazado', () => {
    const d = distanceToLine([-70.6, -33.418], line)
    expect(d).toBeGreaterThan(105); expect(d).toBeLessThan(115)
  })
  it('soporta un trazado de un solo punto (semáforo)', () => {
    expect(distanceToLine([east(50), -33.42], [[-70.6, -33.42]])).toBeGreaterThan(48)
  })
  it('solo avisa lo que está a menos de 150 m, ordenado por cercanía y con tipo en español', () => {
    const out = nearbyFrom([
      { name: 'Colegio Lejos', subclass: 'school', coordinates: [east(400), -33.4195] },
      { name: 'Hospital Cerca', subclass: 'hospital', coordinates: [east(60), -33.4195] },
      { name: 'Jardín Medio', subclass: 'kindergarten', coordinates: [east(120), -33.4195] },
    ], [line])
    expect(out.map((n) => n.name)).toEqual(['Hospital Cerca', 'Jardín Medio'])
    expect(out[1].kind).toBe('Jardín infantil')
  })
  it('no repite el mismo lugar y limita a 3 resultados', () => {
    const same = { name: 'Colegio A', subclass: 'school', coordinates: [east(30), -33.4195] }
    const many = Array.from({ length: 6 }, (_, i) => ({ name: `Colegio ${i}`, subclass: 'school', coordinates: [east(20 + i * 10), -33.4195] }))
    expect(nearbyFrom([same, same], [line])).toHaveLength(1)
    expect(nearbyFrom(many, [line])).toHaveLength(3)
  })
  it('un punto sin nombre igual se informa por su tipo, sin inventar nombre', () => {
    const out = nearbyFrom([{ subclass: 'school', coordinates: [east(40), -33.4195] }], [line])
    expect(out[0].name).toBe('Colegio')
  })
  it('si no hay nada cerca devuelve vacío', () => {
    expect(nearbyFrom([{ name: 'X', subclass: 'school', coordinates: [east(900), -33.4195] }], [line])).toEqual([])
  })
  it('cada grupo tiene color y nombre corto para la leyenda', () => {
    for (const g of groups) { expect(g.color).toMatch(/^#/); expect(g.short.length).toBeGreaterThan(2) }
  })
})
