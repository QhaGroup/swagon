import { useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Icon } from './Icon'
import type { AssistantAnswer } from '../api'

type Props = {
  examples: { chip: string; text: string }[]
  busy: boolean
  error: string
  /** Orden interpretada: se muestra antes del resultado para detectar errores de lectura. */
  understood: string | null
  conclusion: string | null
  onAsk: (text: string) => void
  onReport: () => void
  onSuggest: (() => void) | null
  onType: () => void
  onClose: () => void
  assistant: { loading: boolean; answer?: AssistantAnswer; error?: string } | null
  onCloseAssistant: () => void
  canTry: (scenarioId: string) => boolean
  onTry: (scenarioId: string) => void
  nameOf: (edgeId: string) => string
  onPickEdge: (edgeId: string) => void
}

/** Entrada en lenguaje natural sobre el mapa: una orden, una respuesta, sin historial de conversación. */
export function CommandBar({ examples, busy, error, understood, conclusion, onAsk, onReport, onSuggest, onType, onClose, assistant, onCloseAssistant, canTry, onTry, nameOf, onPickEdge }: Props) {
  const [text, setText] = useState('')
  return <section className="command" aria-label="Escribe qué quieres probar">
    <AnimatePresence>{assistant && <motion.div className="answer ai" role="status" aria-live="polite" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 12 }}>
      <button className="close" aria-label="Cerrar respuesta" onClick={onCloseAssistant}><Icon name="close" size={14} /></button>
      <small>Asistente{assistant.answer && <b className={`src ${assistant.answer.source}`}>{assistant.answer.source === 'llm' ? 'IA' : 'Resumen por reglas'}</b>}{assistant.answer?.cached && <em> · en caché</em>}</small>
      {assistant.loading ? <p className="wait">Pensando… puede tardar unos segundos</p> : assistant.error ? <p className="error">{assistant.error}</p> : assistant.answer && <>
        <p>{assistant.answer.answer}</p>
        {assistant.answer.recommendation && <div className="rec"><span>{assistant.answer.recommendation.text}</span>
          {assistant.answer.recommendation.scenario_id && canTry(assistant.answer.recommendation.scenario_id) && <button onClick={() => onTry(assistant.answer!.recommendation!.scenario_id!)}>Probar esa alternativa</button>}</div>}
        {(assistant.answer.affected_edges?.length ?? 0) > 0 && <div className="edges"><small>Calles afectadas</small>{[...new Set(assistant.answer.affected_edges!.map(nameOf))].slice(0, 5).map((n, i) => <button key={n + i} onClick={() => onPickEdge(assistant.answer!.affected_edges!.find((e) => nameOf(e) === n)!)}>{n}</button>)}</div>}
      </>}
    </motion.div>}</AnimatePresence>
    <AnimatePresence>{(understood || error) && <motion.div className="answer" role="status" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 12 }}>
      {!busy && <button className="close" aria-label="Cerrar respuesta" onClick={onClose}><Icon name="close" size={14} /></button>}
      {error ? <p className="error">{error}</p> : <>
        <small>Entendí</small>
        <p>{understood}</p>
        {busy ? <p className="wait">Simulando…</p> : conclusion && <>
          <p className="lead">{conclusion}</p>
          <div><button onClick={onReport}>Ver informe</button>{onSuggest && <button onClick={onSuggest}>Probar otra alternativa</button>}</div>
        </>}
      </>}
    </motion.div>}</AnimatePresence>
    {!text && !understood && examples.length > 0 && <div className="hints">{examples.map((x) => <button key={x.chip} disabled={busy} onClick={() => onAsk(x.text)}>{x.chip}</button>)}</div>}
    <form onSubmit={(e) => { e.preventDefault(); onAsk(text); setText('') }}>
      <input aria-label="¿Qué quieres probar?" placeholder="Prueba un cambio o haz una pregunta" value={text} onChange={(e) => { setText(e.target.value); onType() }} />
      <button aria-label="Simular" disabled={busy || !text.trim()}><Icon name="arrow" /></button>
    </form>
  </section>
}
