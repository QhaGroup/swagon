import { httpApi } from './http'
import { mockApi } from './mock'
import type { Run } from './types'
export const isMock = import.meta.env.VITE_USE_MOCK !== 'false'
export const api = isMock ? mockApi : httpApi
export async function waitRun(id: string, onProgress: (p: number) => void): Promise<Run> {
  // Con 12 réplicas una simulación tarda varios minutos en un equipo de pocos núcleos. Se espera mientras el backend siga
  // avanzando (él corta a los APP_SIM_TIMEOUT_S): el tope solo evita esperar para siempre si el progreso se detiene.
  const started = Date.now()
  let best = -1, lastMove = started
  for (;;) {
    const run = await api.getRun(id)
    onProgress(run.progress)
    if (run.status === 'DONE') return run
    if (run.status === 'FAILED') throw new Error(run.error?.message ?? 'La simulación falló')
    if (run.progress > best) { best = run.progress; lastMove = Date.now() }
    if (Date.now() - lastMove > 120_000 || Date.now() - started > 900_000) throw new Error('La simulación superó el tiempo de espera')
    await new Promise((r) => setTimeout(r, 1000))
  }
}
export * from './types'
