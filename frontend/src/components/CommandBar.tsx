import { useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Icon } from './Icon'
import { Assistant, type AssistantState } from './Assistant'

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
  assistant: AssistantState | null
  minimized: boolean
  onMinimize: () => void
  onOpenAssistant: () => void
  onCloseAssistant: () => void
  canTry: (scenarioId: string) => boolean
  onTry: (scenarioId: string) => void
  nameOf: (edgeId: string) => string
  onPickEdge: (edgeId: string) => void
}

/** Entrada en lenguaje natural sobre el mapa: una orden, una respuesta, sin historial de conversación. */
export function CommandBar({ examples, busy, error, understood, conclusion, onAsk, onReport, onSuggest, onType, onClose, assistant, minimized, onMinimize, onOpenAssistant, onCloseAssistant, canTry, onTry, nameOf, onPickEdge }: Props) {
  const [text, setText] = useState('')
  return <section className="command" aria-label="Escribe qué quieres probar">
    <Assistant state={assistant} minimized={minimized} onMinimize={onMinimize} onOpen={onOpenAssistant} onClose={onCloseAssistant} canTry={canTry} onTry={onTry} nameOf={nameOf} onPickEdge={onPickEdge} />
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
