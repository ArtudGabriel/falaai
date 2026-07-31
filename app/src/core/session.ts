// Máquina de estado de uma sessão de ditado.
//
// DOIS MODOS, E POR QUE ELES NÃO PODEM COMPARTILHAR AS MESMAS REGRAS
//
//   'dictation' — fala curta, segundos. Cancelar é barato: o usuário repete.
//   'longform'  — reunião, dezenas de minutos. Cancelar é CARO e irreversível.
//
// A consequência prática está no Esc. Em 'dictation' ele descarta, que é o que
// se espera. Em 'longform' ele PAUSA — porque a mesma tecla que salva você de um
// ditado errado destruiria 40 minutos de reunião, e quem apertou não teria como
// saber disso antes. Descartar uma sessão longa exige um caminho explícito
// (`discard`), não uma tecla que o dedo já tem memorizada de outro contexto.
//
// A máquina não conhece áudio, janela nem transcrição: ela só decide o que pode
// acontecer a seguir e avisa quem está ouvindo. É isso que permite testá-la
// inteira sem Electron, sem microfone e sem esperar tempo real passar.

/** Toque acidental no push-to-talk. Abaixo disso não houve fala, houve encosto. */
export const MIN_PTT_MS = 300

export type SessionState = 'idle' | 'recording' | 'paused' | 'processing'
export type SessionMode = 'dictation' | 'longform'
export type SessionTrigger = 'toggle' | 'ptt' | 'menu'
export type CancelReason = 'tooShort' | 'abort' | 'escape' | 'discarded'

export type SessionEvent =
  | { readonly type: 'start'; readonly mode?: SessionMode; readonly trigger?: SessionTrigger }
  | { readonly type: 'toggle'; readonly mode?: SessionMode }
  | { readonly type: 'pttDown'; readonly mode?: SessionMode }
  | { readonly type: 'pttUp' }
  | { readonly type: 'pttAbort' }
  | { readonly type: 'escape' }
  | { readonly type: 'pause' }
  | { readonly type: 'resume' }
  | { readonly type: 'finish' }
  | { readonly type: 'discard' }
  | { readonly type: 'chunk'; readonly text: string }
  | { readonly type: 'result' }
  | { readonly type: 'failure' }

export type SessionEventType = SessionEvent['type']

export interface SessionSnapshot {
  readonly state: SessionState
  readonly mode: SessionMode
  readonly trigger: SessionTrigger | null
  /** Duração do que foi FALADO — pausa não conta. */
  readonly durationMs: number
  readonly chunks: string[]
}

export interface IgnoredEvent {
  readonly type: SessionEventType
  readonly state: SessionState
  readonly mode: SessionMode
  readonly note?: string
}

export interface SessionListeners {
  onStart?(snapshot: SessionSnapshot): void
  /** A fala acabou: hora de transcrever. */
  onFinish?(snapshot: SessionSnapshot): void
  onCancel?(snapshot: SessionSnapshot, reason: CancelReason): void
  onPause?(snapshot: SessionSnapshot): void
  onResume?(snapshot: SessionSnapshot): void
  /** Modo longo: um trecho ficou pronto enquanto a sessão continua. */
  onChunk?(snapshot: SessionSnapshot, text: string): void
  /** Evento fora de hora. Diagnóstico, não erro. */
  onIgnored?(event: IgnoredEvent): void
  now?(): number
}

export interface Session {
  handle(event: SessionEvent): boolean
  state(): SessionState
  mode(): SessionMode
  trigger(): SessionTrigger | null
  durationMs(): number
  chunks(): string[]
  accumulatedText(): string
  allowedEvents(): SessionEventType[]
}

// Tabela explícita em vez de if/else aninhado: quando aparecer um evento novo, o
// lugar onde ele entra fica óbvio, e um evento chegando em estado errado vira
// registro em vez de mutação silenciosa.
const ALLOWED: Readonly<Record<SessionState, readonly SessionEventType[]>> = {
  idle: ['toggle', 'pttDown', 'start'],
  recording: ['toggle', 'pttUp', 'pttAbort', 'escape', 'pause', 'finish', 'discard', 'chunk'],
  paused: ['resume', 'finish', 'discard', 'escape'],
  processing: ['result', 'failure', 'discard']
}

export function createSession(listeners: SessionListeners = {}): Session {
  const now = listeners.now ?? (() => Date.now())

  let state: SessionState = 'idle'
  let mode: SessionMode = 'dictation'
  let trigger: SessionTrigger | null = null
  let startedAt = 0
  let pausedTotalMs = 0
  let pauseOpenedAt = 0
  let chunks: string[] = []

  /**
   * Duração do que foi FALADO, não do relógio de parede: uma reunião pausada 10
   * minutos não deve reportar 10 minutos de fala. É esse número que alimenta a
   * métrica de palavras por minuto — com o tempo de parede ela ficaria errada
   * exatamente nas sessões longas, que são as que importam.
   */
  function spokenDurationMs(): number {
    if (startedAt === 0) return 0
    const end = state === 'paused' && pauseOpenedAt !== 0 ? pauseOpenedAt : now()
    return Math.max(0, end - startedAt - pausedTotalMs)
  }

  function snapshot(overrides: Partial<SessionSnapshot> = {}): SessionSnapshot {
    return {
      state,
      mode,
      trigger,
      durationMs: spokenDurationMs(),
      chunks: [...chunks],
      ...overrides
    }
  }

  function reset(): void {
    state = 'idle'
    trigger = null
    startedAt = 0
    pausedTotalMs = 0
    pauseOpenedAt = 0
    chunks = []
  }

  function begin(nextTrigger: SessionTrigger, nextMode: SessionMode): void {
    state = 'recording'
    trigger = nextTrigger
    mode = nextMode
    startedAt = now()
    pausedTotalMs = 0
    pauseOpenedAt = 0
    chunks = []
    listeners.onStart?.(snapshot())
  }

  function finish(): void {
    if (state === 'paused' && pauseOpenedAt !== 0) {
      pausedTotalMs += now() - pauseOpenedAt
      pauseOpenedAt = 0
    }
    const taken = snapshot({ state: 'processing' })
    state = 'processing'
    listeners.onFinish?.(taken)
  }

  function cancel(reason: CancelReason): void {
    const taken = snapshot()
    reset()
    listeners.onCancel?.(taken, reason)
  }

  function pause(): void {
    if (state !== 'recording') return
    pauseOpenedAt = now()
    state = 'paused'
    listeners.onPause?.(snapshot())
  }

  function ignore(type: SessionEventType, note?: string): false {
    // Não é erro: o helper de teclado entrega pttUp depois de um Esc, e o usuário
    // aperta o atalho enquanto ainda processa. Registrar em vez de ignorar em
    // silêncio é o que torna um relato de bug investigável.
    listeners.onIgnored?.(note === undefined ? { type, state, mode } : { type, state, mode, note })
    return false
  }

  function handle(event: SessionEvent): boolean {
    if (!ALLOWED[state].includes(event.type)) return ignore(event.type)

    switch (event.type) {
      case 'start':
        begin(event.trigger ?? 'menu', event.mode ?? 'dictation')
        return true

      case 'toggle':
        if (state === 'idle') begin('toggle', event.mode ?? 'dictation')
        else finish()
        return true

      case 'pttDown':
        begin('ptt', event.mode ?? 'dictation')
        return true

      case 'pttUp':
        // Só o PTT termina no soltar. Se a sessão começou pelo toggle, soltar a
        // tecla de PTT não pode encerrá-la.
        if (trigger !== 'ptt') return ignore('pttUp', 'sessão não é de PTT')
        if (spokenDurationMs() < MIN_PTT_MS) cancel('tooShort')
        else finish()
        return true

      case 'pttAbort':
        if (trigger !== 'ptt') return ignore('pttAbort', 'sessão não é de PTT')
        cancel('abort')
        return true

      case 'escape':
        // A divergência de comportamento entre os modos mora aqui.
        if (mode === 'longform') {
          if (state === 'recording') pause()
          // Já pausado: Esc de novo NÃO descarta. Só `discard` descarta.
          return true
        }
        cancel('escape')
        return true

      case 'pause':
        pause()
        return true

      case 'resume':
        pausedTotalMs += now() - pauseOpenedAt
        pauseOpenedAt = 0
        state = 'recording'
        listeners.onResume?.(snapshot())
        return true

      case 'finish':
        finish()
        return true

      case 'discard':
        cancel('discarded')
        return true

      case 'chunk': {
        // Guardar aqui e não no chamador é o que permite finalizar juntando tudo
        // mesmo se a transcrição do último trecho falhar.
        const text = (event.text ?? '').trim()
        if (text !== '') {
          chunks.push(text)
          listeners.onChunk?.(snapshot(), text)
        }
        return true
      }

      case 'result':
      case 'failure':
        reset()
        return true
    }
  }

  return {
    handle,
    state: () => state,
    mode: () => mode,
    trigger: () => trigger,
    durationMs: spokenDurationMs,
    chunks: () => [...chunks],
    // Junta com espaço porque cada trecho é uma fatia de fala contínua, não um
    // parágrafo — quebrar linha entre eles inventaria estrutura não ditada.
    accumulatedText: () => chunks.join(' ').replace(/\s+/g, ' ').trim(),
    allowedEvents: () => [...ALLOWED[state]]
  }
}
