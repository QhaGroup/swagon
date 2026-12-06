/// <reference types="node" />
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { describe, expect, it, vi } from 'vitest'
import { PbfReader } from 'pbf'

vi.mock('maplibre-gl', () => ({ addProtocol: vi.fn() }))
const { routeTiles } = await import('../map/tiles')

const DIR = path.resolve(import.meta.dirname, '../../public/tiles')

describe('desvío de teselas', () => {
  it('manda las teselas del servidor público al cargador propio', () => {
    const url = 'https://tiles.openfreemap.org/planet/20261122_124456_pt/14/4978/9807.pbf'
    expect(routeTiles(url, 'Tile')).toEqual({ url: `swagon://${url}` })
  })
  it('no toca estilos, fuentes de texto ni otras URL', () => {
    for (const [u, t] of [['https://tiles.openfreemap.org/styles/positron', 'Style'], ['https://tiles.openfreemap.org/planet', 'Source'], ['https://tiles.openfreemap.org/fonts/Noto%20Sans%20Regular/0-255.pbf', 'Glyphs'], ['https://otro.cl/1/2/3.pbf', 'Tile']] as const)
      expect(routeTiles(u, t)).toEqual({ url: u })
  })
})

describe.skipIf(!fs.existsSync(path.join(DIR, 'manifest.json')))('teselas propias (npm run tiles)', () => {
  const mf = JSON.parse(fs.readFileSync(path.join(DIR, 'manifest.json'), 'utf8')) as { tiles: number; bbox: number[]; minzoom: number; maxzoom: number }
  const files = (fs.readdirSync(DIR, { recursive: true }) as string[]).filter((f) => f.endsWith('.pbf.gz'))
  const layersOf = (file: string) => {
    const names: string[] = []
    new PbfReader(zlib.gunzipSync(fs.readFileSync(path.join(DIR, file)))).readFields((tag, _o, p) => {
      if (tag !== 3) return
      new PbfReader(p.readBytes()).readFields((t, _x, q) => { if (t === 1) names.push(q.readString()) }, null)
    }, null)
    return names
  }
  it('el manifiesto coincide con los archivos', () => { expect(files.length).toBe(mf.tiles) })
  it('cada tesela descomprime y trae las capas que dibuja el mapa', () => {
    for (const f of files) { const names = layersOf(f); expect(names, f).toContain('transportation'); expect(names, f).toContain('water') }
  })
  it('no lleva capas que ningún estilo dibuja', () => {
    for (const f of files.slice(0, 6)) expect(layersOf(f), f).not.toContain('housenumber')
  })
  it('cada tesela pesa bastante menos que el original (~400 KB)', () => {
    for (const f of files.filter((x) => x.startsWith('14'))) expect(fs.statSync(path.join(DIR, f)).size, f).toBeLessThan(200 * 1024)
  })
})
