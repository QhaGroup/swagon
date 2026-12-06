import { useEffect, useRef, useState } from 'react'
import { Map as MlMap, Marker, NavigationControl, Popup, setWorkerUrl, type GeoJSONSource } from 'maplibre-gl'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'
import 'maplibre-gl/dist/maplibre-gl.css'
import type { EdgeMetrics, MapResponse } from '../api'
import { buses } from '../data/buses'
import { levelOf, levels } from '../levels'
import { LIGHT, lineOf } from './geometry'
import { cityLife } from './cityLife'
import { paintFor, speedRatio, type Layer } from '../layers'
import { addContext, setContext, queryServices } from './context'
import type { Service } from './social'
import { addSignals, type Signal } from './junction'
import { applyTheme, FOCUS } from './theme'
import { stopMarker } from '../components/icons'
import { warmTiles } from './warm'
import { localTiles, routeTiles } from './tiles'

const ACTION = '#1668ff'
const EFFECT = { improved: '#22d39a', worsened: '#ff4d6a' }
setWorkerUrl(workerUrl)

export type MapMode = 'traffic' | 'bus'
type Props = { data: MapResponse; edges: EdgeMetrics[]; selected: string | null; onSelect: (id: string) => void; intervened: string[]; intro: boolean; labels: string[] | null; before: EdgeMetrics[]; mode: MapMode; layer: Layer; context: string[]; onServices?: (s: Service[]) => void; busFlow: Record<string, number>; effects: Record<string, 'improved' | 'worsened'> | null; focus: string[] | null; aside: boolean; mentioned: string[]; onUserMove?: () => void; onReady?: () => void }

const toGeo = ({ data, edges, selected, intervened, mentioned, busFlow, effects }: Omit<Props, 'onUserMove' | 'onReady' | 'onSelect' | 'mode' | 'layer' | 'context' | 'onNearby' | 'before' | 'intro' | 'labels' | 'focus' | 'aside'>) => ({
  type: 'FeatureCollection' as const,
  features: data.features.map((f) => ({
    ...f,
    geometry: f.properties.kind === 'edge' ? { type: 'LineString' as const, coordinates: lineOf(f) } : f.geometry,
    properties: { ...f.properties, congestion: edges.find((e) => e.edge_id === f.properties.id)?.congestion ?? -1, selected: f.properties.id === selected, intervened: intervened.includes(f.properties.id), mentioned: mentioned.includes(f.properties.id), buses: busFlow[f.properties.id] ?? 0, ratio: f.properties.kind === 'edge' ? speedRatio(edges.find((e) => e.edge_id === f.properties.id)?.mean_speed_kmh, Number(f.properties.speed_kmh)) : -1, effect: effects?.[f.properties.id] ?? 'same' },
  })),
}) as never

/** Centra en el semáforo de la demo si está en la zona; si no, en el centro que informe el backend. */
const zoneCenter = (data: MapResponse): [number, number] => {
  const [lon, lat] = data.zone.center
  return Math.hypot(lon - LIGHT[0], lat - LIGHT[1]) < 0.002 ? LIGHT : [lon, lat]
}

/** Centro geográfico de un conjunto de puntos (para centrar la cámara sin sumar el padding dos veces). */
const midpoint = (lons: number[], lats: number[]): [number, number] => [(Math.min(...lons) + Math.max(...lons)) / 2, (Math.min(...lats) + Math.max(...lats)) / 2]

/** Punto a `meters` del extremo de la línea más cercano al semáforo. */
function along(line: number[][], meters: number): [number, number] {
  const dist = (a: number[], b: number[]) => Math.hypot((a[0] - b[0]) * 92900, (a[1] - b[1]) * 111000)
  const l = dist(line[0], LIGHT) <= dist(line[line.length - 1], LIGHT) ? line : [...line].reverse()
  let left = meters
  for (let i = 1; i < l.length; i++) {
    const d = dist(l[i - 1], l[i])
    if (d >= left) return [l[i - 1][0] + (l[i][0] - l[i - 1][0]) * (left / d), l[i - 1][1] + (l[i][1] - l[i - 1][1]) * (left / d)]
    left -= d
  }
  return l[l.length - 1] as [number, number]
}

/** Límites de la vista: la zona simulada con ~2,5 km alrededor. Más allá no hay datos de la red y solo se descargarían teselas inútiles. */
const zoneBounds = (data: MapResponse): [[number, number], [number, number]] => {
  const [lon, lat] = zoneCenter(data)
  const pts = data.features.flatMap((f) => f.properties.kind === 'edge' ? lineOf(f) : [f.geometry.coordinates as number[]])
  const lons = [lon, ...pts.map((p) => p[0])], lats = [lat, ...pts.map((p) => p[1])]
  const dLon = 2500 / 92900, dLat = 2500 / 111000
  return [[Math.min(...lons) - dLon, Math.min(...lats) - dLat], [Math.max(...lons) + dLon, Math.max(...lats) + dLat]]
}

export function TrafficMap(props: Props) {
  const el = useRef<HTMLDivElement>(null)
  const map = useRef<MlMap | null>(null)
  const latest = useRef(props)
  latest.current = props
  const [ready, setReady] = useState(false)
  // El lienzo se muestra recién cuando ya dibujó el primer cuadro con teselas: sin destello en blanco.
  const [painted, setPainted] = useState(false)
  const signals = useRef<Signal[]>([])

  useEffect(() => {
    const m = new MlMap({ container: el.current!, style: 'https://tiles.openfreemap.org/styles/positron', center: zoneCenter(latest.current.data), zoom: 15.4, pitch: 0, bearing: 0, // Sin antialiasing por hardware (MSAA cuesta ~40 % de los cuadros en GPU integrada) y a 1,5× o más: igual de nítido, mucho más fluido.
    pixelRatio: Math.min(Math.max(window.devicePixelRatio, 1.5), 2), maxTileCacheSize: 120, transformRequest: routeTiles, minZoom: 12, maxBounds: zoneBounds(latest.current.data), canvasContextAttributes: { antialias: false }, attributionControl: false })
    map.current = m
    if (import.meta.env.DEV) Object.assign(window, { __map: m })
    m.addControl(new NavigationControl({ visualizePitch: true }), 'top-right')
    // La brújula de MapLibre solo reinicia a vista cenital. Aquí alterna: cenital ↔ la vista 3D en la que estabas.
    let vista3d = { pitch: 58, bearing: -20 }
    const compass = m.getContainer().querySelector<HTMLButtonElement>('.maplibregl-ctrl-compass')
    const toggle3d = (e: Event) => {
      e.stopImmediatePropagation()
      if (m.getPitch() > 1 || Math.abs(m.getBearing()) > 1) { vista3d = { pitch: m.getPitch() > 1 ? m.getPitch() : vista3d.pitch, bearing: m.getBearing() }; m.easeTo({ pitch: 0, bearing: 0, duration: 700 }) }
      else m.easeTo({ ...vista3d, duration: 900 })
    }
    compass?.addEventListener('click', toggle3d, true)
    if (compass) { compass.title = 'Vista cenital / 3D'; compass.setAttribute('aria-label', 'Alternar vista cenital y 3D') }
    // 'idle' y isSourceLoaded() no sirven con la ciudad animada: la cámara se mueve y siempre queda alguna tesela pendiente.
    // Se revela en cuanto el mapa base tiene sus primeras teselas (medido: ~1,5 s con caché; antes esperaba ~6,5 s).
    let revealed = false
    const reveal = () => { if (revealed) return; revealed = true; performance.mark('mapa-visible'); setPainted(true); latest.current.onReady?.() }
    const onTiles = (e: { sourceId?: string; isSourceLoaded?: boolean }) => { if (e.sourceId === 'openmaptiles' && e.isSourceLoaded) { m.off('sourcedata', onTiles); setTimeout(reveal, 150) } }
    m.on('sourcedata', onTiles)
    const fallback = setTimeout(reveal, 5000)
    // Con el mapa ya visible, se calientan las teselas vecinas sin competir con la carga inicial.
    const warm = new AbortController()
    // Con teselas propias ya generadas no hace falta precalentar el servidor público.
    const warmTimer = window.setTimeout(() => { localTiles().then((local) => { if (!local) return warmTiles(zoneCenter(latest.current.data), warm.signal) }).catch(() => undefined) }, 2500)
    // Solo gestos del usuario (no los vuelos de cámara del propio mapa): la tarjeta del asistente se aparta.
    for (const ev of ['dragstart', 'zoomstart', 'rotatestart', 'pitchstart'] as const) m.on(ev, (e: { originalEvent?: unknown }) => { if (e.originalEvent) latest.current.onUserMove?.() })
    m.on('load', () => {
      applyTheme(m)
      m.addSource('net', { type: 'geojson', data: toGeo(latest.current) })
      // Área exacta que cubre la simulación (polígono del backend, sin recortar nada): borde fino y velo muy suave.
      const area = latest.current.data.zone.polygon as unknown
      if (area) {
        m.addSource('zone-area', { type: 'geojson', data: { type: 'Feature', properties: {}, geometry: area as never } })
        m.addLayer({ id: 'zone-area-fill', type: 'fill', source: 'zone-area', paint: { 'fill-color': '#8ab4ff', 'fill-opacity': 0.05 } })
        m.addLayer({ id: 'zone-area-line', type: 'line', source: 'zone-area', paint: { 'line-color': '#8ab4ff', 'line-width': 1.6, 'line-opacity': 0.75, 'line-dasharray': [3, 2] } })
      }
      const line = ['==', ['get', 'kind'], 'edge'] as never
      const round = { 'line-cap': 'round', 'line-join': 'round' } as const
      m.addLayer({ id: 'edge-aura', type: 'line', source: 'net', filter: line, layout: round, paint: { 'line-color': FOCUS, 'line-width': 54, 'line-blur': 28, 'line-opacity': ['case', ['any', ['get', 'selected'], ['get', 'intervened']], 0.75, 0] } })
      m.addLayer({ id: 'edge-halo', type: 'line', source: 'net', filter: line, layout: round, paint: { 'line-color': FOCUS, 'line-width': 30, 'line-opacity': ['case', ['get', 'selected'], 0.55, 0] } })
      // Calle intervenida: borde del color de acción.
      m.addLayer({ id: 'edge-intervened', type: 'line', source: 'net', filter: ['all', line, ['get', 'intervened']] as never, layout: round, paint: { 'line-color': FOCUS, 'line-width': 18 } })
      // Calles que nombra el asistente: contorno ámbar, distinto del azul de lo intervenido.
      m.addLayer({ id: 'edge-mentioned', type: 'line', source: 'net', filter: ['all', line, ['get', 'mentioned']] as never, layout: round, paint: { 'line-color': '#ffb454', 'line-width': 26, 'line-blur': 1.5, 'line-opacity': 0.9 } })
      m.addLayer({ id: 'edge-glow', type: 'line', source: 'net', filter: line, layout: round, paint: { 'line-color': ['step', ['get', 'congestion'], ACTION, ...levels.flatMap((l) => [l.from, l.color])] as never, 'line-width': 28, 'line-blur': 16, 'line-opacity': 0.35 } })
      m.addLayer({ id: 'edge-casing', type: 'line', source: 'net', filter: line, layout: round, paint: { 'line-color': '#101c3a', 'line-width': 10 } })
      m.addLayer({ id: 'edges', type: 'line', source: 'net', filter: line, layout: round, paint: { 'line-width': 6, 'line-color': ['step', ['get', 'congestion'], '#0b1020', ...levels.flatMap((l) => [l.from, l.color])] as never } })
      m.addSource('stops', { type: 'geojson', data: { type: 'FeatureCollection', features: buses.stops.map((s) => ({ type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: s.coordinates }, properties: { name: s.name } })) } })
      const icon = new Image(44, 44)
      icon.onload = () => {
        if (map.current !== m) return
        m.addImage('stop', icon, { pixelRatio: 2 })
        m.addLayer({ id: 'stops', type: 'symbol', source: 'stops', layout: { visibility: 'none', 'icon-image': 'stop', 'icon-size': ['interpolate', ['linear'], ['zoom'], 15, 0.55, 18, 1], 'icon-allow-overlap': true } })
      }
      icon.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(stopMarker)}`
      const tip = new Popup({ closeButton: false, offset: 8 })
      m.on('mouseenter', 'stops', (e) => { tip.setLngLat(e.lngLat).setText(`Paradero · ${e.features?.[0]?.properties.name}`).addTo(m) })
      m.on('mouseleave', 'stops', () => { tip.remove() })
      signals.current = addSignals(m, latest.current.data, (id) => latest.current.onSelect(id))
      addContext(m)
      for (const layer of ['edges']) {
        m.on('click', layer, (e) => { const id = e.features?.[0]?.properties.id; if (id) latest.current.onSelect(String(id)) })
        m.on('mouseenter', layer, () => { m.getCanvas().style.cursor = 'pointer' })
        m.on('mouseleave', layer, () => { m.getCanvas().style.cursor = '' })
      }
      setReady(true)
    })
    return () => { clearTimeout(fallback); clearTimeout(warmTimer); warm.abort(); m.remove(); map.current = null; setReady(false) }
  }, [])


  // Vista de tráfico (color = congestión) o de buses (grosor = buses por hora).
  const { mode, layer, context, busFlow, edges, before, data, intervened, intro, labels, selected, effects, focus, aside, mentioned } = props

  // Los datos de la red solo se reenvían cuando cambian de verdad: cada reenvío re-tesela las 700 calles y compite con el dibujo.
  const dataKey = [selected, intervened.join(), mentioned.join(), Object.values(busFlow).join(), effects ? Object.entries(effects).join() : ''].join('|')
  useEffect(() => {
    if (ready) (map.current?.getSource('net') as GeoJSONSource | undefined)?.setData(toGeo(latest.current))
  }, [ready, data, edges, dataKey])

  // Cámara: acercamiento a lo que se elige y, tras el análisis, a las calles afectadas.
  useEffect(() => {
    const m = map.current
    if (!ready || !m || intro) return
    const wide = m.getContainer().clientWidth > 980
    const right = wide ? (aside ? 460 : 340) : 0
    const padding = { left: wide ? 370 : 0, top: 110, right, bottom: 60 }
    const points = data.features.filter((x) => focus?.includes(x.properties.id)).flatMap((x) => [along(lineOf(x), 0), along(lineOf(x), 60), along(lineOf(x), 110)])
    if (points.length) {
      const lons = points.map((p) => p[0]), lats = points.map((p) => p[1])
      const camera = m.cameraForBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], { bearing: -12, padding: { left: wide ? 100 : 20, top: 190, right: right + 100, bottom: 110 } })
      // Centro geográfico de las calles, no camera.center: ese ya viene corrido por el padding y flyTo lo aplica
      // otra vez, lo que llevaba la cámara cientos de metros fuera de la zona (más aún con el mapa inclinado).
      if (camera) m.flyTo({ center: midpoint(lons, lats), zoom: Math.max(15.8, Math.min(18.1, camera.zoom ?? 17)), pitch: 52, bearing: -12, padding: { ...padding, left: 0 }, duration: 2200, essential: false })
      return
    }
    const f = data.features.find((x) => x.properties.id === selected)
    const center = !f ? zoneCenter(data) : f.properties.kind === 'edge' ? along(lineOf(f), 70) : f.geometry.coordinates as [number, number]
    // Sin nada elegido, la cámara muestra la zona entera (su polígono) y no un punto: las zonas de Santiago miden varios km².
    let zoom = !f ? 17 : f.properties.kind === 'edge' ? 17.5 : 18
    if (!f) {
      const [w, s0, e, n] = data.zone.bbox, lat = (s0 + n) / 2, box = m.getContainer().getBoundingClientRect()
      const mpp = Math.max(((e - w) * 111320 * Math.cos((lat * Math.PI) / 180)) / Math.max(200, box.width - padding.left - padding.right), ((n - s0) * 110574) / (Math.max(200, box.height - padding.top - padding.bottom) * 0.8))
      zoom = Math.max(14, Math.min(17, Math.log2((78271.5 * Math.cos((lat * Math.PI) / 180)) / mpp)))
    }
    m.flyTo({ center, zoom, pitch: 48, bearing: f ? -16 : -8, padding, duration: 1800, essential: false })
  }, [ready, intro, selected, data, focus?.join(), aside])

  // Si el asistente nombra calles que no se ven, la cámara las encuadra; si ya están a la vista, no se mueve.
  useEffect(() => {
    const m = map.current
    if (!ready || !m || !mentioned.length) return
    const pts = data.features.filter((x) => x.properties.kind === 'edge' && mentioned.includes(x.properties.id)).map((x) => along(lineOf(x), 50) as [number, number])
    if (!pts.length) return
    const b = m.getBounds()
    if (pts.every((p) => b.contains(p))) return
    const lons = pts.map((p) => p[0]), lats = pts.map((p) => p[1])
    const cam = m.cameraForBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], { padding: { left: 100, top: 150, right: 330, bottom: 230 } })
    // Sin alejarse más de lo legible: si no caben todas, se encuadra la zona y las demás quedan marcadas al desplazarse.
    if (cam) m.flyTo({ center: midpoint(lons, lats), zoom: Math.max(15.8, Math.min(17, cam.zoom ?? 16)), duration: 1400, essential: false })
  }, [ready, mentioned.join()])

  // Bienvenida: la ciudad en movimiento detrás de la tarjeta.
  useEffect(() => {
    const m = map.current
    if (!ready || !m || !intro || !m.getSource('openmaptiles')) return
    const wide = m.getContainer().clientWidth > 980
    m.jumpTo({ center: zoneCenter(latest.current.data), zoom: 16.1, pitch: 58, bearing: -20, padding: { left: 0, top: 0, right: wide ? 520 : 0, bottom: 0 } })
    return cityLife(m)
  }, [ready, intro])

  // Latido sobre la calle más congestionada.
  useEffect(() => {
    const m = map.current
    if (!ready || !m || effects || mode === 'bus' || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const focus = labels?.[0] ?? ''
    const dense = data.features.length > 20
    let frame = 0
    const start = performance.now()
    const beat = (t: number) => {
      // Late unos segundos y se detiene, para no redibujar la ciudad sin parar.
      if (t - start > 5000) return
      const wave = (Math.sin(t / 320) + 1) / 2
      m.setPaintProperty('edge-glow', 'line-opacity', ['case', ['==', ['get', 'id'], focus], 0.25 + wave * 0.5, dense ? 0 : 0.25])
      m.setPaintProperty('edge-glow', 'line-width', ['case', ['==', ['get', 'id'], focus], 26 + wave * 18, 26])
      frame = requestAnimationFrame(beat)
    }
    frame = requestAnimationFrame(beat)
    return () => cancelAnimationFrame(frame)
  }, [ready, edges, mode, data, labels?.[0], !effects])
  useEffect(() => {
    const m = map.current
    if (!ready || !m) return
    const byLevel = ['step', ['get', 'congestion'], ACTION, ...levels.flatMap((l) => [l.from, l.color])] as never
    const bus = mode === 'bus'
    const paint = bus || effects ? null : paintFor(layer)
    // Vista de cambios: solo se encienden las calles que mejoran (verde) o empeoran (rojo).
    const changed = ['match', ['get', 'effect'], 'same', false, true]
    const byEffect = ['match', ['get', 'effect'], 'improved', EFFECT.improved, 'worsened', EFFECT.worsened, '#8fa3cf']
    m.setPaintProperty('edges', 'line-color', bus ? ACTION : effects ? byEffect as never : paint ? paint.color as never : byLevel)
    const dense = data.features.length > 20
    m.setPaintProperty('edges', 'line-width', bus ? ['interpolate', ['linear'], ['get', 'buses'], 0, 3, 150, 20] as never : paint ? paint.width as never : dense ? 3.5 : 7)
    m.setPaintProperty('edge-casing', 'line-width', bus ? ['interpolate', ['linear'], ['get', 'buses'], 0, 7, 150, 25] as never : paint ? ['+', paint.width, 4] as never : dense ? 6 : 11)
    m.setPaintProperty('edge-glow', 'line-opacity', bus || dense || paint ? 0 : 0.35)
    m.setPaintProperty('edge-intervened', 'line-opacity', bus || effects ? 0 : 1)
    m.setPaintProperty('edge-aura', 'line-opacity', effects ? 0 : ['case', ['any', ['get', 'selected'], ['get', 'intervened']], 0.75, 0])
    if (effects && !bus) {
      m.setPaintProperty('edges', 'line-width', ['case', changed, dense ? 8 : 10, dense ? 2 : 5] as never)
      m.setPaintProperty('edge-casing', 'line-width', ['case', changed, dense ? 11 : 14, dense ? 3 : 8] as never)
      m.setPaintProperty('edge-glow', 'line-color', byEffect as never)
      m.setPaintProperty('edge-glow', 'line-width', 30)
      m.setPaintProperty('edge-glow', 'line-opacity', ['case', changed, 0.85, 0] as never)
    } else m.setPaintProperty('edge-glow', 'line-color', byLevel)
  }, [ready, mode, layer, data, !effects])

  useEffect(() => { if (ready && map.current) setContext(map.current, context) }, [ready, context.join()])

  // Servicios públicos (salud, educación, seguridad, municipales) de las teselas cargadas: se acumulan al mover el mapa.
  useEffect(() => {
    const m = map.current
    if (!ready || !m || !props.onServices) return
    const seen = new Map<string, Service>()
    const run = () => {
      const before = seen.size
      for (const s of queryServices(m)) seen.set(`${s.name}@${s.coordinates.map((c) => c.toFixed(4))}`, s)
      if (seen.size !== before) props.onServices?.([...seen.values()])
    }
    run()
    m.on('idle', run)
    return () => { m.off('idle', run) }
  }, [ready, data])

  useEffect(() => {
    for (const { id, el } of signals.current) el.classList.toggle('active', selected === id || intervened.includes(id))
  }, [ready, selected, intervened.join()])

  // Globos con el nombre de las calles que no tienen etiqueta de datos.
  useEffect(() => {
    const m = map.current
    if (!ready || !m || intro || mode === 'bus' || !labels || data.features.length > 20) return
    const markers = data.features.filter((f) => f.properties.kind === 'edge' && !labels.includes(f.properties.id)).map((f) => {
      const tag = document.createElement('button')
      tag.className = 'balloon'
      tag.textContent = (f.properties.name ?? f.properties.id).replace('Av. ', '')
      tag.onclick = (e) => { e.stopPropagation(); latest.current.onSelect(f.properties.id) }
      return new Marker({ element: tag, anchor: 'bottom', offset: [0, -12] }).setLngLat(along(lineOf(f), 75)).addTo(m)
    })
    return () => markers.forEach((x) => x.remove())
  }, [ready, mode, data, intro, labels?.join()])

  // Etiqueta con datos sobre cada calle; la poniente va más lejos para no taparse con Nueva Providencia.
  useEffect(() => {
    const m = map.current
    if (!ready || !m) return
    const worst = Math.max(0, ...edges.map((e) => e.congestion))
    const markers = data.features.filter((f) => f.properties.kind === 'edge' && !intro && (mode === 'bus' || !labels || labels.includes(f.properties.id))).flatMap((f) => {
      const id = f.properties.id
      const traffic = edges.find((e) => e.edge_id === id)
      if (mode === 'traffic' ? !traffic : busFlow[id] === undefined) return []
      const chip = document.createElement('button')
      chip.className = `chip${mode === 'traffic' && traffic!.congestion === worst ? ' worst' : ''}${intervened.includes(id) ? ' changed' : ''}`
      const name = document.createElement('span'), value = document.createElement('b'), extra = document.createElement('small')
      name.textContent = (f.properties.name ?? 'Calle sin nombre').replace(/^(Av\.|Avenida) /, '')
      if (mode === 'traffic') {
        chip.style.setProperty('--level', effects?.[id] ? EFFECT[effects[id]] : levelOf(traffic!.congestion).color)
        const old = before.find((e) => e.edge_id === id)
        const now = Math.round(traffic!.mean_speed_kmh)
        const diff = old ? now - Math.round(old.mean_speed_kmh) : 0
        value.textContent = old ? `${Math.round(old.mean_speed_kmh)} → ${now} km/h` : `${now} km/h`
        extra.textContent = old ? (diff === 0 ? 'Sin cambio' : `${diff > 0 ? '▲ +' : '▼ '}${diff} km/h`) : `${levelOf(traffic!.congestion).label} ${Math.round(traffic!.congestion * 100)}%`
        if (diff) extra.className = diff > 0 ? 'up' : 'down'
      } else {
        chip.style.setProperty('--level', ACTION)
        value.textContent = `${busFlow[id]} buses/h`
        extra.textContent = 'Programado'
      }
      chip.append(name, value, extra)
      chip.onclick = (e) => { e.stopPropagation(); latest.current.onSelect(id) }
      return [new Marker({ element: chip, anchor: 'bottom', offset: [0, -10] }).setLngLat(along(lineOf(f), id === 'prov_w' ? 150 : 80)).addTo(m)]
    })
    return () => markers.forEach((x) => x.remove())
  }, [ready, mode, edges, before, busFlow, data, intervened.join(), intro, labels?.join(), effects])

  return <div ref={el} className={painted ? 'map painted' : 'map'} />
}
