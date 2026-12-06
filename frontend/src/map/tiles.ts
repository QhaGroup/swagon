import { addProtocol, type RequestParameters } from 'maplibre-gl'

/**
 * Teselas del mapa base servidas desde el propio sitio (`npm run tiles`): más livianas, comprimidas y sin el servidor
 * público de por medio. Si una tesela no está (otra zona, otro zoom) o no hay teselas generadas, se pide al servidor
 * público de siempre: el mapa nunca queda en blanco.
 */
const REMOTE = /^https:\/\/tiles\.openfreemap\.org\/planet\/[^/]+\/(\d+)\/(\d+)\/(\d+)\.pbf$/
const BASE = import.meta.env.BASE_URL
type Manifest = { version: string; bbox: number[]; minzoom: number; maxzoom: number }

let manifest: Promise<Manifest | null> | null = null
export const localTiles = () => manifest ??= fetch(`${BASE}tiles/manifest.json`).then((r) => r.ok ? r.json() as Promise<Manifest> : null).catch(() => null)

const gunzip = (buf: ArrayBuffer) => new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()

async function load(params: RequestParameters, abort: AbortController) {
  const original = params.url.slice('swagon://'.length)
  const m = REMOTE.exec(original)
  if (m && await localTiles()) {
    try {
      const r = await fetch(`${BASE}tiles/${m[1]}/${m[2]}/${m[3]}.pbf.gz`, { signal: abort.signal })
      // Un servidor con respaldo a index.html responde 200 aunque la tesela no exista: se valida que sea binario.
      if (r.ok && !(r.headers.get('content-type') ?? '').includes('text/html')) return { data: await gunzip(await r.arrayBuffer()) }
    } catch (e) { if (abort.signal.aborted) throw e }
  }
  const r = await fetch(original, { signal: abort.signal })
  if (!r.ok) throw new Error(`Tesela ${r.status}`)
  return { data: await r.arrayBuffer() }
}

try { addProtocol('swagon', load) } catch { /* ya registrado (recarga en caliente) */ }

/** Desvía las teselas del servidor público hacia el cargador local (que a su vez puede volver al público). */
export const routeTiles = (url: string, type?: string) => type === 'Tile' && REMOTE.test(url) ? { url: `swagon://${url}` } : { url }
