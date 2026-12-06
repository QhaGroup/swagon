import { useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Icon } from './Icon'
import type { AssistantAnswer } from '../api'

export type AssistantState = { loading: boolean; answer?: AssistantAnswer; error?: string }

type Props = {
  state: AssistantState | null
  minimized: boolean
  onMinimize: () => void
  onOpen: () => void
  onClose: () => void
  canTry: (scenarioId: string) => boolean
  onTry: (scenarioId: string) => void
  nameOf: (edgeId: string) => string
  onPickEdge: (edgeId: string) => void
}

/** Una sola respuesta del asistente (sin historial): resumen, recomendación y calles marcadas en el mapa. Se puede minimizar a una píldora. */
export function Assistant({ state, minimized, onMinimize, onOpen, onClose, canTry, onTry, nameOf, onPickEdge }: Props) {
  const [more, setMore] = useState(false)
  const loading = !!state?.loading
  const visible = !!state && !minimized
  // Esc aparta la tarjeta; mientras carga no se oculta, para no parecer que no pasó nada.
  useEffect(() => {
    if (!visible || loading) return
    const on = (e: KeyboardEvent) => { if (e.key === 'Escape') onMinimize() }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [visible, loading, onMinimize])

  const a = state?.answer
  const edges = [...new Set((a?.affected_edges ?? []).map((id) => [nameOf(id), id] as const).map(([n]) => n))]
  const firstOf = (n: string) => a!.affected_edges!.find((id) => nameOf(id) === n)!
  const rec = a?.recommendation

  return <>
    <AnimatePresence>{state && minimized && <motion.button key="pill" type="button" className="assistant-pill" onClick={onOpen} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 8 }} aria-label="Ver la respuesta del asistente">
      <Icon name="light" size={14} /> Asistente · ver respuesta{edges.length > 0 && <i className="dot" title={`${edges.length} calles marcadas en el mapa`} />}
    </motion.button>}</AnimatePresence>
    <AnimatePresence>{visible && <motion.div key="card" className={more ? 'answer ai open' : 'answer ai'} role="status" aria-live="polite" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 12 }}>
      <div className="head">
        <small>Asistente{a && <b className={`src ${a.source}`}>{a.source === 'llm' ? 'IA' : 'Resumen por reglas'}</b>}{a?.cached && <em> · en caché</em>}</small>
        {!loading && <button className="mini" aria-label="Minimizar (Esc)" title="Minimizar (Esc)" onClick={onMinimize}><i className="bar" /></button>}
        <button className="mini" aria-label="Cerrar respuesta" title="Cerrar" onClick={onClose}><Icon name="close" size={14} /></button>
      </div>
      {loading ? <p className="wait">Pensando… puede tardar unos segundos</p> : state.error ? <p className="error">{state.error}</p> : a && <>
        <p className={more ? 'text' : 'text clamp'}>{a.answer}</p>
        {rec && <div className="rec"><span>{rec.text}</span>{rec.scenario_id && canTry(rec.scenario_id) && <button onClick={() => onTry(rec.scenario_id!)}>Probar esa alternativa</button>}</div>}
        <div className="a-foot">
          {edges.length > 0 && <span className="marked"><i className="dot" />{edges.length === 1 ? '1 calle marcada' : `${edges.length} calles marcadas`} en el mapa</span>}
          <button className="more" aria-expanded={more} onClick={() => setMore((v) => !v)}>{more ? 'Ver menos' : 'Ver más'}</button>
        </div>
        {more && edges.length > 0 && <div className="edges">{edges.slice(0, 6).map((n) => <button key={n} onClick={() => onPickEdge(firstOf(n))}>{n}</button>)}</div>}
      </>}
    </motion.div>}</AnimatePresence>
  </>
}
