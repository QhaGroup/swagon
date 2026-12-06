import { describe, expect, it } from 'vitest'
import type { EdgeImpact } from '../api'
import { distanceToLine, nearChange, serviceOf, socialImpact, type Service } from '../map/social'

const line = [[-70.6, -33.42], [-70.6, -33.419]] // ≈ 111 m de norte a sur
const east = (m: number) => -70.6 + m / 92900
const svc = (name: string, m: number, group: Service['group'] = 'educacion'): Service => ({ name, kind: 'Colegio', group, coordinates: [east(m), -33.4195] })
const impact = (id: string, effect: EdgeImpact['effect'], delta: number): EdgeImpact => ({ edge_id: id, name: `Calle ${id}`, effect, baseline_congestion: 0.4, proposed_congestion: 0.4 + delta, delta_congestion: delta, baseline_speed_kmh: 20, proposed_speed_kmh: 14, delta_speed_kmh: -6, is_intervened: false })

describe('distancia', () => {
  it('mide 0 sobre el trazado y la distancia lateral correcta', () => {
    expect(distanceToLine([-70.6, -33.4195], line)).toBeLessThan(1)
    expect(distanceToLine([east(90), -33.4195], line)).toBeGreaterThan(88)
    expect(distanceToLine([east(90), -33.4195], line)).toBeLessThan(92)
  })
  it('soporta un trazado de un punto (semáforo)', () => { expect(distanceToLine([east(50), -33.42], [[-70.6, -33.42]])).toBeGreaterThan(48) })
})

describe('tipos de servicio', () => {
  it('clasifica salud, educación, seguridad y municipal con nombre en español', () => {
    expect(serviceOf('clinic')).toEqual({ kind: 'Clínica', group: 'salud' })
    expect(serviceOf('kindergarten')?.group).toBe('educacion')
    expect(serviceOf('police')?.kind).toBe('Comisaría')
    expect(serviceOf('fire_station')?.group).toBe('seguridad')
    expect(serviceOf('townhall')?.group).toBe('municipal')
    expect(serviceOf('bank')).toBeUndefined()
  })
})

describe('cerca del cambio', () => {
  it('solo lo que está a menos de 150 m, ordenado por cercanía, sin repetir y con tope de 3', () => {
    const out = nearChange([svc('Lejos', 400), svc('Cerca', 60), svc('Cerca', 60), svc('Medio', 120), svc('A', 20), svc('B', 30)], [line])
    expect(out.map((n) => n.name)).toEqual(['A', 'B', 'Cerca'])
    expect(nearChange([svc('X', 900)], [line])).toEqual([])
  })
})

describe('social afectado', () => {
  const lines = new Map([['a', line], ['b', [[east(500), -33.42], [east(500), -33.419]]]])
  it('separa servicios junto a calles que empeoran de los que mejoran, y ordena por magnitud', () => {
    const out = socialImpact([svc('Colegio Norte', 40), svc('Hospital Sur', 60, 'salud'), svc('Jardín Lejos', 900)], [impact('a', 'worsened', 0.34), impact('b', 'improved', 0.2)], lines)
    expect(out.worse.map((r) => r.service.name)).toEqual(['Colegio Norte', 'Hospital Sur'])
    expect(out.worse[0].worse[0]).toMatchObject({ id: 'a', deltaPts: 34 })
    expect(out.better).toEqual([])
  })
  it('un servicio junto a una calle que mejora queda en "mejoran", no en "empeoran"', () => {
    const out = socialImpact([svc('Colegio Sur', 10)], [impact('a', 'improved', -0.2)], lines)
    expect(out.worse).toHaveLength(0)
    expect(out.better[0].service.name).toBe('Colegio Sur')
  })
  it('si una calle empeora y otra mejora junto al mismo servicio, cuenta como afectado', () => {
    const near = new Map([['a', line], ['c', [[east(30), -33.42], [east(30), -33.419]]]])
    const out = socialImpact([svc('Colegio', 15)], [impact('a', 'worsened', 0.1), impact('c', 'improved', -0.3)], near)
    expect(out.worse[0].worse).toHaveLength(1); expect(out.worse[0].better).toHaveLength(1)
  })
  it('sin calles cercanas no inventa afectación', () => {
    expect(socialImpact([svc('Colegio', 800)], [impact('a', 'worsened', 0.5)], lines)).toEqual({ worse: [], better: [] })
  })
})
