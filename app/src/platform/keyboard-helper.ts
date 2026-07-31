// Ponte entre o helper de teclado e a máquina de sessão.
//
// O helper é um processo separado porque o hook global de teclado do Windows
// precisa de um callback que responda em MENOS DE ~300ms (LowLevelHooksTimeout).
// Estourar isso faz o Windows desregistrar o hook em silêncio — o app continua
// aberto e os atalhos simplesmente param. Um processo dedicado que só escreve
// JSON no stdout mantém esse caminho curto.
//
// O CONTRATO É UMA LINHA JSON POR EVENTO. Este arquivo traduz essas linhas em
// eventos da máquina de sessão e nada mais: manter a vida do processo é do
// supervisor.

import type { SessionEvent, SessionMode } from '../core/session'
import { superviseProcess, type ChildLike, type Supervisor } from './process-supervisor'

/** O que o helper pode dizer. Qualquer outra coisa é linha desconhecida. */
export type HelperSignal =
  | 'ready'
  | 'toggle'
  | 'ptt_down'
  | 'ptt_up'
  | 'ptt_abort'
  | 'escape'
  | 'no_permission'

const SIGNAL_TO_SESSION: Readonly<Partial<Record<HelperSignal, SessionEvent['type']>>> = {
  toggle: 'toggle',
  ptt_down: 'pttDown',
  ptt_up: 'pttUp',
  ptt_abort: 'pttAbort',
  escape: 'escape'
}

export interface HelperLine {
  readonly event?: string
}

/**
 * Traduz uma linha do helper.
 *
 * Devolve `null` para linha inválida ou sinal desconhecido — o chamador decide
 * se registra. Linha malformada NÃO pode derrubar nada: o helper roda o tempo
 * todo e uma linha estranha não vale perder os atalhos.
 */
export function parseHelperLine(line: string): HelperSignal | null {
  let parsed: HelperLine
  try {
    parsed = JSON.parse(line) as HelperLine
  } catch {
    return null
  }
  const event = parsed.event
  if (typeof event !== 'string') return null

  const known: readonly HelperSignal[] = [
    'ready', 'toggle', 'ptt_down', 'ptt_up', 'ptt_abort', 'escape', 'no_permission'
  ]
  return known.includes(event as HelperSignal) ? (event as HelperSignal) : null
}

export interface KeyboardHelperOptions {
  /** Sobe o processo do helper. Precisa de `windowsHide`. */
  readonly spawn: () => ChildLike
  /** Modo com que uma sessão iniciada pelo atalho nasce. */
  readonly mode?: () => SessionMode
  /** Evento pronto para a máquina de sessão. */
  onSessionEvent(event: SessionEvent): void
  /** O sistema recusou instalar o atalho global. */
  onNoPermission?(): void
  /** O helper subiu (ou voltou). */
  onReady?(attempt: number): void
  /**
   * O helper caiu e NÃO volta mais. A partir daqui nenhum atalho funciona, e o
   * app continua aberto parecendo saudável — por isso isto existe.
   */
  onGaveUp?(reason: string): void
  onUnknownLine?(line: string): void
  /** Injetável para teste. */
  readonly supervise?: typeof superviseProcess
}

export interface KeyboardHelper {
  /** Avisa o helper que há gravação em curso (ele muda o que intercepta). */
  setRecording(on: boolean): void
  alive(): boolean
  stop(): void
}

export function startKeyboardHelper(options: KeyboardHelperOptions): KeyboardHelper {
  const supervise = options.supervise ?? superviseProcess
  const mode = options.mode ?? ((): SessionMode => 'dictation')
  let recording = false

  // `superviseProcess` chama `onUp` de forma SÍNCRONA durante a construção, então
  // dentro dele o `supervisor` ainda não existe. A referência tardia evita a zona
  // morta temporal: hoje o boot não explode só porque `recording` nasce falso, e
  // depender disso é frágil.
  let supervisor: Supervisor | null = null
  const write = (data: string): void => supervisor?.write(data)

  supervisor = supervise({
    spawn: options.spawn,

    onLine: (line) => {
      const signal = parseHelperLine(line)
      if (signal === null) {
        options.onUnknownLine?.(line)
        return
      }
      if (signal === 'ready') return
      if (signal === 'no_permission') {
        options.onNoPermission?.()
        return
      }

      const type = SIGNAL_TO_SESSION[signal]
      if (type === undefined) return

      // Só quem INICIA sessão carrega o modo; os demais não têm esse campo.
      if (type === 'toggle' || type === 'pttDown') {
        options.onSessionEvent({ type, mode: mode() })
        return
      }
      options.onSessionEvent({ type } as SessionEvent)
    },

    onUp: (attempt) => {
      // O helper novo nasce sem saber que havia um ditado em curso.
      if (recording) write('state on\n')
      options.onReady?.(attempt)
    },

    onGaveUp: (reason) => options.onGaveUp?.(reason)
  })

  return {
    setRecording: (on) => {
      recording = on
      write(`state ${on ? 'on' : 'off'}\n`)
    },
    alive: () => supervisor?.alive() ?? false,
    stop: () => supervisor?.stop()
  }
}
