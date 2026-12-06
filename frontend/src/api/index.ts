import { httpApi } from './http'
import { mockApi } from './mock'
import type { Run } from './types'
export const isMock = import.meta.env.VITE_USE_MOCK !== 'false'
export const api = isMock ? mockApi : httpApi
export async function waitRun(id: string, onProgress: (p: number) => void): Promise<Run> {
  const limit = Date.now() + 120_000
  while (Date.now() < limit) {
    const run = await api.getRun(id)
    onProgress(run.progress)
    if (run.status === 'DONE') return run
    if (run.status === 'FAILED') throw new Error(run.error?.message ?? 'La simulación falló')
    await new Promise((r) => setTimeout(r, 1000))
  }
  throw new Error('La simulación superó el tiempo de espera')
}
export * from './types'
