import { ReportUnavailable, type Api, type Scenario } from './types'
const BASE = import.meta.env.VITE_API_URL ?? 'http://localhost:8000/api/v1'
async function req<T>(path: string, body?: unknown): Promise<T> {
  const r = await fetch(BASE + path, body === undefined ? undefined : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  const data = await r.json().catch(() => null)
  if (!r.ok) throw new Error(data?.error?.message ?? `Error ${r.status}`)
  return data as T
}
const id = encodeURIComponent
export const httpApi: Api = {
  listZones: () => req('/zones'),
  getMap: (z) => req(`/zones/${id(z)}/map`),
  getCatalog: () => req('/interventions/catalog'),
  listPresets: (z) => req<Scenario[]>(`/scenarios?zone_id=${id(z)}`).then((all) => all.filter((s) => s.is_preset)),
  getTrafficLight: (z, t) => req(`/zones/${id(z)}/traffic-lights/${id(t)}`),
  createScenario: (b) => req('/scenarios', b),
  startRun: (s) => req(`/scenarios/${id(s)}/runs`, {}),
  getRun: (r) => req(`/runs/${id(r)}`),
  getEdges: (r) => req(`/runs/${id(r)}/edges`),
  getComparison: (s) => req(`/scenarios/${id(s)}/comparison`),
  askAssistant: (body) => req('/assistant/ask', body),
  async getReport(s, format) {
    const r = await fetch(`${BASE}/scenarios/${id(s)}/report?format=${format}`)
    if (!r.ok) {
      const data = await r.json().catch(() => null)
      const message = data?.error?.message ?? `Error ${r.status}`
      if (r.status === 501) throw new ReportUnavailable(message)
      throw new Error(message)
    }
    const name = /filename="([^"]+)"/.exec(r.headers.get('content-disposition') ?? '')?.[1]
    return { blob: await r.blob(), filename: name ?? `swagon-informe.${format}` }
  },
}
