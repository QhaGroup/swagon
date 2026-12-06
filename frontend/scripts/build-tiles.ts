/**
 * Genera las teselas del mapa base para la zona: las mismas del servidor público (OpenFreeMap / OpenMapTiles),
 * pero guardadas en el propio sitio, comprimidas y SIN lo que el estilo nunca dibuja.
 *
 * El criterio es exacto, no una aproximación: cada objeto se evalúa contra los filtros de las capas reales
 * (estilo base + tema + capas de «Entorno»). Si ninguna capa lo puede dibujar en ningún zoom de esa tesela,
 * se descarta, y lo mismo con los atributos que ninguna capa lee. Lo que queda dibuja igual, pixel a pixel.
 *
 * Uso:  npm run tiles            (zona por defecto: Providencia Oriente)
 *       npm run tiles -- --bbox=-70.64,-33.45,-70.56,-33.39
 */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { PbfReader, PbfWriter } from 'pbf'
import { featureFilter } from '@maplibre/maplibre-gl-style-spec'
import { applyTheme } from '../src/map/theme'
import { addContext } from '../src/map/context'

const STYLE = 'https://tiles.openfreemap.org/styles/positron'
const TILEJSON = 'https://tiles.openfreemap.org/planet'
const OUT = path.resolve(import.meta.dirname, '../public/tiles')
const MINZ = 12, MAXZ = 14
// Mismos límites que usa el mapa (zona + 2,5 km): ver zoneBounds() en src/map/TrafficMap.tsx.
const DEFAULT_BBOX = [-70.6418, -33.4502, -70.5667, -33.3911]
const arg = process.argv.find((a) => a.startsWith('--bbox='))
const bbox = arg ? arg.slice(7).split(',').map(Number) : DEFAULT_BBOX

type Json = any // eslint-disable-line @typescript-eslint/no-explicit-any

/* ───────── Capas reales: estilo base + tema + Entorno, aplicados sobre un mapa de mentira ───────── */
class FakeMap {
  layers: Json[]; sources: Record<string, Json> = { openmaptiles: {} }
  constructor(layers: Json[]) { this.layers = layers }
  getStyle() { return { layers: this.layers } }
  removeLayer(id: string) { this.layers = this.layers.filter((l) => l.id !== id) }
  setPaintProperty() {} setLayoutProperty() {} on() {} off() {} once() {} getZoom() { return 15 } isStyleLoaded() { return true }
  querySourceFeatures() { return [] } queryRenderedFeatures() { return [] }
  getSource(id: string) { return this.sources[id] }
  addSource(id: string, s: Json) { this.sources[id] = s }
  getLayer(id: string) { return this.layers.find((l) => l.id === id) }
  addLayer(l: Json, before?: string) { const i = before ? this.layers.findIndex((x) => x.id === before) : -1; if (i < 0) this.layers.push(l); else this.layers.splice(i, 0, l) }
}

const style = await (await fetch(STYLE)).json() as Json
const fake = new FakeMap(structuredClone(style.layers))
applyTheme(fake as never); addContext(fake as never)

const literals = (v: unknown) => {
  const txt = JSON.stringify(v ?? null), out = new Set<string>()
  for (const m of txt.matchAll(/"((?:[^"\\]|\\.)*)"/g)) { out.add(m[1]); for (const t of m[1].matchAll(/\{([^}]+)\}/g)) out.add(t[1]) }
  return out
}
type Rule = { min: number; max: number; test: ((zoom: number, f: Json, tile: Json) => boolean); keys: Set<string> }
const rules = new Map<string, Rule[]>()
for (const [i, l] of fake.layers.entries()) {
  if (l.source !== 'openmaptiles' || !l['source-layer']) continue
  const f = l.filter ? featureFilter(l.filter, `layers[${i}].filter`) : null
  const rule: Rule = { min: l.minzoom ?? 0, max: l.maxzoom ?? 24, keys: literals([l.filter, l.layout, l.paint]), test: (zoom, feat, canonical) => !f || (f as Json).filter({ zoom }, feat, canonical) }
  rules.set(l['source-layer'], [...(rules.get(l['source-layer']) ?? []), rule])
}

/* ───────── Lectura y escritura de teselas (formato MVT, a nivel de bytes: la geometría no se toca) ───────── */
type Feat = { id?: number; tags: number[]; type: number; geom: Uint8Array }
type Lay = { name: string; version: number; extent: number; keys: string[]; values: Uint8Array[]; features: Feat[] }

const readFeature = (buf: Uint8Array): Feat => {
  const f: Feat = { tags: [], type: 0, geom: new Uint8Array() }
  new PbfReader(buf).readFields((tag, _o, p) => {
    if (tag === 1) f.id = p.readVarint(); else if (tag === 2) p.readPackedVarint(f.tags); else if (tag === 3) f.type = p.readVarint(); else if (tag === 4) f.geom = p.readBytes()
  }, null)
  return f
}
const readLayer = (buf: Uint8Array): Lay => {
  const L: Lay = { name: '', version: 2, extent: 4096, keys: [], values: [], features: [] }
  new PbfReader(buf).readFields((tag, _o, p) => {
    if (tag === 1) L.name = p.readString(); else if (tag === 15) L.version = p.readVarint(); else if (tag === 5) L.extent = p.readVarint()
    else if (tag === 3) L.keys.push(p.readString()); else if (tag === 4) L.values.push(p.readBytes()); else if (tag === 2) L.features.push(readFeature(p.readBytes()))
  }, null)
  return L
}
const decodeValue = (buf: Uint8Array): unknown => {
  let v: unknown = null
  new PbfReader(buf).readFields((tag, _o, p) => {
    v = tag === 1 ? p.readString() : tag === 2 ? p.readFloat() : tag === 3 ? p.readDouble() : tag === 4 ? p.readVarint(true) : tag === 5 ? p.readVarint() : tag === 6 ? p.readSVarint() : tag === 7 ? p.readBoolean() : v
  }, null)
  return v
}
const writeFeature = (f: Feat, p: PbfWriter) => {
  if (f.id != null) p.writeVarintField(1, f.id)
  p.writePackedVarint(2, f.tags); p.writeVarintField(3, f.type); p.writeBytesField(4, f.geom)
}
const writeLayer = (L: Lay, p: PbfWriter) => {
  p.writeStringField(1, L.name)
  for (const f of L.features) p.writeMessage(2, writeFeature, f)
  for (const k of L.keys) p.writeStringField(3, k)
  for (const v of L.values) p.writeBytesField(4, v)
  p.writeVarintField(5, L.extent); p.writeVarintField(15, L.version)
}

/** Zooms del mapa que usan una tesela de nivel z (la última se sobre-amplía hasta el zoom 22). */
const zoomsOf = (z: number) => z >= MAXZ ? [14, 15, 16, 17, 18, 19, 20, 21, 22] : [z, z + 0.5, z + 0.99]

function prune(raw: Uint8Array, z: number, x: number, y: number) {
  const out = new PbfWriter(), canonical = { z, x, y }
  const stat = { layersIn: 0, layersOut: 0, featuresIn: 0, featuresOut: 0 }
  new PbfReader(raw).readFields((tag, _o, p) => {
    if (tag !== 3) return
    const L = readLayer(p.readBytes()); stat.layersIn++; stat.featuresIn += L.features.length
    const zooms = zoomsOf(z)
    const active = (rules.get(L.name) ?? []).filter((r) => zooms.some((zz) => zz >= r.min && zz < r.max))
    if (!active.length) return
    const values = L.values.map(decodeValue)
    const keep = new Set<string>(); active.forEach((r) => r.keys.forEach((k) => keep.add(k)))
    const keyMap = new Map<number, number>(), keys: string[] = []
    L.keys.forEach((k, i) => { if (keep.has(k)) { keyMap.set(i, keys.length); keys.push(k) } })
    const valMap = new Map<number, number>(), vals: Uint8Array[] = [], feats: Feat[] = []
    for (const f of L.features) {
      const props: Record<string, unknown> = {}
      for (let i = 0; i < f.tags.length; i += 2) props[L.keys[f.tags[i]]] = values[f.tags[i + 1]]
      const feature = { type: f.type, properties: props, id: f.id }
      if (!active.some((r) => zooms.some((zz) => zz >= r.min && zz < r.max && r.test(zz, feature, canonical)))) continue
      const tags: number[] = []
      for (let i = 0; i < f.tags.length; i += 2) {
        const k = keyMap.get(f.tags[i]); if (k == null) continue
        let v = valMap.get(f.tags[i + 1]); if (v == null) { v = vals.length; valMap.set(f.tags[i + 1], v); vals.push(L.values[f.tags[i + 1]]) }
        tags.push(k, v)
      }
      feats.push({ ...f, tags })
    }
    if (!feats.length) return
    stat.layersOut++; stat.featuresOut += feats.length
    out.writeMessage(3, writeLayer, { ...L, keys, values: vals, features: feats })
  }, null)
  return { data: out.finish(), stat }
}

/* ───────── Descarga, poda y escritura ───────── */
const tj = await (await fetch(TILEJSON)).json() as { tiles: string[] }
const template = tj.tiles[0]
const version = template.match(/planet\/([^/]+)\//)![1]
const lon2x = (lon: number, z: number) => Math.floor(((lon + 180) / 360) * 2 ** z)
const lat2y = (lat: number, z: number) => { const r = (lat * Math.PI) / 180; return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z) }

fs.rmSync(OUT, { recursive: true, force: true })
const jobs: [number, number, number][] = []
for (let z = MINZ; z <= MAXZ; z++) for (let x = lon2x(bbox[0], z); x <= lon2x(bbox[2], z); x++) for (let y = lat2y(bbox[3], z); y <= lat2y(bbox[1], z); y++) jobs.push([z, x, y])

/** Descarga con reintentos: el servidor público corta conexiones si se piden muchas teselas seguidas. */
async function get(url: string, tries = 5): Promise<Response> {
  for (let i = 1; ; i++) {
    try { return await fetch(url) } catch (e) { if (i >= tries) throw e; await new Promise((r) => setTimeout(r, 400 * i)) }
  }
}

let rawBytes = 0, outBytes = 0, done = 0
const total = { layersIn: 0, layersOut: 0, featuresIn: 0, featuresOut: 0 }
async function work() {
  for (let j = jobs.shift(); j; j = jobs.shift()) {
    const [z, x, y] = j
    const res = await get(template.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y)))
    if (!res.ok) { console.warn(`  sin tesela ${z}/${x}/${y} (${res.status})`); continue }
    const raw = new Uint8Array(await res.arrayBuffer()); rawBytes += raw.length
    const { data, stat } = prune(raw, z, x, y)
    const gz = zlib.gzipSync(data, { level: 9 }); outBytes += gz.length; done++
    for (const k of Object.keys(total) as (keyof typeof total)[]) total[k] += stat[k]
    const file = path.join(OUT, String(z), String(x), `${y}.pbf.gz`)
    fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, gz)
  }
}
await Promise.all([work(), work()])

fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify({ version, bbox, minzoom: MINZ, maxzoom: MAXZ, tiles: done, source: 'OpenFreeMap / OpenMapTiles, datos de OpenStreetMap (ODbL)' }, null, 1) + '\n')
const kb = (n: number) => `${Math.round(n / 1024).toLocaleString('es-CL')} KB`
console.log(`${done} teselas · versión ${version}`)
console.log(`peso: ${kb(rawBytes)} → ${kb(outBytes)} (${Math.round((1 - outBytes / rawBytes) * 100)} % menos; por tesela ${kb(rawBytes / done)} → ${kb(outBytes / done)})`)
console.log(`capas: ${total.layersIn} → ${total.layersOut} · objetos: ${total.featuresIn.toLocaleString('es-CL')} → ${total.featuresOut.toLocaleString('es-CL')}`)
