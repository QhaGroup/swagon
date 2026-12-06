/**
 * Precarga de teselas vecinas al barrio de la zona. El navegador las guarda en su caché HTTP
 * (el servidor las marca válidas por 10 años), así que al alejar el zoom o desplazarse ya están en disco.
 * No usa localStorage: una tesela pesa ~400 KB en binario y ese almacén tiene tope de ~5 MB y es de texto.
 */
const TILEJSON = 'https://tiles.openfreemap.org/planet'

const tileOf = (lng: number, lat: number, z: number) => {
  const n = 2 ** z, r = (lat * Math.PI) / 180
  return [Math.floor(((lng + 180) / 360) * n), Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n)] as const
}

export async function warmTiles([lng, lat]: [number, number], signal: AbortSignal) {
  const saver = (navigator as unknown as { connection?: { saveData?: boolean } }).connection?.saveData
  if (saver) return
  const json = await (await fetch(TILEJSON, { signal })).json() as { tiles: string[]; maxzoom?: number }
  const top = json.maxzoom ?? 14
  // Primero lo más cercano a la vista (z14, 3×3) y luego el contexto de zoom bajo.
  const plan: [number, number][] = [[top, 1], [top - 1, 1], [top - 2, 0]]
  const urls = plan.flatMap(([z, r]) => {
    const [cx, cy] = tileOf(lng, lat, z)
    return Array.from({ length: (2 * r + 1) ** 2 }, (_, i) => json.tiles[0].replace('{z}', String(z)).replace('{x}', String(cx - r + (i % (2 * r + 1)))).replace('{y}', String(cy - r + Math.floor(i / (2 * r + 1)))))
  })
  const queue = [...urls]
  const worker = async () => { for (let u = queue.shift(); u && !signal.aborted; u = queue.shift()) await fetch(u, { signal, priority: 'low' } as RequestInit).then((r) => r.arrayBuffer()).catch(() => undefined) }
  await Promise.all([worker(), worker(), worker()])
}
