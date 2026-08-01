import { useEffect, useState } from 'react'
import { Waveform } from './waveform'
import './signal.css'

// POR QUE OS BOTÕES USAM onMouseUp E NUNCA onClick
//
// A janela deste componente nasce com `focusable: false` — ela não pode roubar o
// foco, senão o aplicativo onde a pessoa está ditando perde o cursor no meio da
// frase. No Windows isso vira o estilo estendido WS_EX_NOACTIVATE, e clicar numa
// janela não-ativável faz o sistema mandar WM_MOUSEACTIVATE. Para essas janelas
// o Chromium responde MA_NOACTIVATEANDEAT — e o "EAT" é literal: a mensagem de
// mouse-down é DESCARTADA antes de virar evento de DOM.
//
// Um `click` do DOM exige down E up no mesmo elemento. Sem o down, o evento
// nunca se forma e onClick nunca dispara. `mouseup`, `mouseenter` e `mousemove`
// chegam normalmente — por isso o hover funciona e o clique só é confiável no
// soltar.
//
// Isso não é preferência de estilo. Trocar por onClick deixa os botões inertes.

export type SignalPhase =
  | 'idle'
  | 'recording'
  /** Reunião pausada. Só existe no modo longo — no ditado curto o Esc descarta. */
  | 'paused'
  | 'processing'
  | 'done'
  | 'error'
  | 'cancelled'

export interface SignalActions {
  cancel?(): void
  finish?(): void
  /** Só no modo reunião. */
  resume?(): void
  copy?(text: string): void
  dismiss?(): void
  undo?(): void
}

export interface SignalProps {
  readonly phase: SignalPhase
  readonly analyser: AnalyserNode | null
  /** Muda a cada gravação; re-arma a onda. */
  readonly session: number
  /** Resultado, quando não pôde ser colado no campo de destino. */
  readonly text?: string
  /** O texto já foi entregue ao campo do usuário. */
  readonly pasted?: boolean
  /** Motivo da falha, vindo do motor. */
  readonly reason?: string
  readonly actions?: SignalActions
}

const CloseIcon = (
  <svg width="10" height="10" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="3" strokeLinecap="round" aria-hidden="true">
    <path d="M6 6l12 12M18 6L6 18" />
  </svg>
)

const CheckIcon = (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M5 12.5l4.2 4.2L19 7" />
  </svg>
)

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(
    () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
  )
  useEffect(() => {
    const query = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    if (!query) return
    const listener = (event: MediaQueryListEvent): void => setReduced(event.matches)
    query.addEventListener('change', listener)
    return () => query.removeEventListener('change', listener)
  }, [])
  return reduced
}

export function Signal({
  phase,
  analyser,
  session,
  text = '',
  pasted = false,
  reason = '',
  actions = {}
}: SignalProps) {
  const reducedMotion = usePrefersReducedMotion()
  const [visible, setVisible] = useState(false)

  // Um quadro de atraso antes de mostrar: sem isso a transição de entrada não
  // tem estado inicial de onde partir e o elemento simplesmente aparece.
  useEffect(() => {
    if (phase === 'idle') {
      setVisible(false)
      return
    }
    const handle = requestAnimationFrame(() => setVisible(true))
    return () => cancelAnimationFrame(handle)
  }, [phase])

  const body = renderBody({ phase, analyser, session, text, pasted, reason, actions, reducedMotion })
  if (body === null) return null

  return (
    <div className="signal" data-visible={visible} role="status" aria-live="polite">
      {body}
    </div>
  )
}

interface BodyProps extends Required<Omit<SignalProps, 'analyser' | 'text' | 'pasted' | 'reason' | 'actions'>> {
  readonly analyser: AnalyserNode | null
  readonly text: string
  readonly pasted: boolean
  readonly reason: string
  readonly actions: SignalActions
  readonly reducedMotion: boolean
}

function renderBody(props: BodyProps): JSX.Element | null {
  const { phase, analyser, session, text, pasted, reason, actions, reducedMotion } = props

  if (phase === 'paused') {
    // A ÚNICA pista de que a reunião parou, para quem não está com as
    // Preferências abertas. Sem ela a janela continuaria mostrando uma onda —
    // que em silêncio é uma linha reta, indistinguível de "ninguém falando
    // agora". A pessoa só descobriria ao ver o texto faltando no fim.
    return (
      <div className="signal-card">
        <div className="signal-text">
          <div className="title">Reunião pausada</div>
        </div>
        <button type="button" className="signal-button" data-primary="true"
          onMouseUp={() => actions.resume?.()}>
          Retomar
        </button>
      </div>
    )
  }

  if (phase === 'recording' || phase === 'processing') {
    // Sem palavra nenhuma. A onda é toda a mensagem.
    return (
      <div className="signal-wave">
        <div className="signal-actions">
          <button type="button" className="signal-btn" aria-label="Cancelar ditado"
            onMouseUp={() => actions.cancel?.()}>
            {CloseIcon}
          </button>
        </div>
        <div className="trace">
          <Waveform analyser={analyser} session={session} phase={phase} reducedMotion={reducedMotion} />
        </div>
        <div className="signal-actions">
          {phase === 'recording' && (
            <button type="button" className="signal-btn" aria-label="Concluir e transcrever"
              onMouseUp={() => actions.finish?.()}>
              {CheckIcon}
            </button>
          )}
        </div>
      </div>
    )
  }

  if (phase === 'done' && pasted) {
    // O texto já apareceu no campo do usuário. Essa É a confirmação — dizer
    // "Colado" em cima seria contar o que a pessoa acabou de ver acontecer.
    return null
  }

  if (phase === 'done') {
    // Não deu para colar (campo não aceitou, janela elevada). Único estado que
    // precisa de espaço: sem o texto na tela, o ditado estaria perdido.
    return (
      <div className="signal-result">
        <div className="body">{text}</div>
        <div className="footer">
          <span className="hint">Clique no campo de destino e cole</span>
          <div className="footer-actions">
            <button type="button" className="signal-button" onMouseUp={() => actions.dismiss?.()}>
              Dispensar
            </button>
            <button type="button" className="signal-button" data-primary="true"
              onMouseUp={() => { actions.copy?.(text); actions.dismiss?.() }}>
              Copiar
            </button>
          </div>
        </div>
      </div>
    )
  }

  if (phase === 'error') {
    return (
      <div className="signal-card" data-tone="danger">
        <div className="signal-text" data-tone="danger">
          <div className="title">Não transcrevi. O áudio foi guardado.</div>
          {reason !== '' && <div className="reason">{reason}</div>}
        </div>
        <button type="button" className="signal-button" onMouseUp={() => actions.dismiss?.()}>
          Fechar
        </button>
      </div>
    )
  }

  if (phase === 'cancelled') {
    return (
      <div className="signal-card">
        <div className="signal-text">
          <div className="title">Ditado descartado</div>
        </div>
        <button type="button" className="signal-button" onMouseUp={() => actions.undo?.()}>
          Desfazer
        </button>
      </div>
    )
  }

  return null
}
