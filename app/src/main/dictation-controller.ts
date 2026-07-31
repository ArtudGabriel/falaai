// O fluxo de um ditado, do atalho até o texto colado.
//
// Mora aqui e não no `index.ts` porque é LÓGICA, não fiação: a ordem das coisas
// tem consequência, e várias das decisões abaixo só aparecem quando algo dá
// errado. Com as dependências entrando por porta, dá para exercitar o caminho
// inteiro sem Electron, sem microfone e sem transcrição real.

import type { SessionEvent, SessionSnapshot, CancelReason } from '../core/session'
import type { TranscriptionOutcome } from '../core/engines/transcription-service'
import type { SignalCommand } from '../shared/ipc-contract'

export interface DictationPorts {
  /** Envia comando para a janela do sinal. */
  signal(command: SignalCommand): void
  showSignal(): void
  hideSignal(): void
  /** O estado "não pôde colar" precisa de mais altura. */
  resizeSignal(tall: boolean): void
  /** Avisa o helper que há gravação em curso. */
  setHelperRecording(on: boolean): void
  /** Aplicativo em foco AGORA. */
  frontApp(): Promise<string>
  transcribe(input: { audio: Uint8Array; durationMs: number; targetApp?: string }): Promise<TranscriptionOutcome>
  /** `false` quando o sistema recusou colar (janela elevada, campo hostil). */
  paste(text: string): Promise<boolean>
  copy(text: string): void
  /** Motor selecionado e se ele consome áudio durante a fala. */
  engineInfo(): { id: string; streaming: boolean }
  schedule(fn: () => void, ms: number): void
}

/** Quanto os estados finais ficam na tela antes de sumirem sozinhos. */
export const RESULT_LINGER_MS = 1200
export const CANCEL_LINGER_MS = 2500

export interface DictationController {
  /** Ligado aos callbacks da máquina de sessão. */
  onStart(snapshot: SessionSnapshot): void
  onFinish(snapshot: SessionSnapshot): Promise<void>
  onCancel(snapshot: SessionSnapshot, reason: CancelReason): void
  /** Áudio completo vindo do renderer. */
  submitAudio(audio: Uint8Array): void
  /** Último texto entregue, para o botão desfazer. */
  lastText(): string | null
}

export interface ControllerDeps extends DictationPorts {
  /** Devolve o evento à máquina — ela decide se ele vale agora. */
  dispatch(event: SessionEvent): void
}

export function createDictationController(ports: ControllerDeps): DictationController {
  let pendingAudio: Uint8Array | null = null
  let awaitingAudio = false
  let lastDuration = 0
  let lastDelivered: string | null = null

  // Esconder a janela NÃO desmonta o React: o componente continua vivo, e com ele
  // o `MediaStream`. Sem avisar o renderer, o microfone fica aberto entre um
  // ditado e outro — e o Windows mostra o indicador de microfone em uso o tempo
  // todo, o que para quem está usando parece o app escutando de fininho.
  function hide(): void {
    ports.signal({ type: 'close' })
    ports.hideSignal()
  }

  function onStart(): void {
    const engine = ports.engineInfo()
    pendingAudio = null
    awaitingAudio = false
    ports.resizeSignal(false)
    ports.showSignal()
    ports.signal({ type: 'start', engineId: engine.id, streaming: engine.streaming, mode: 'dictation' })
    // O helper muda o que intercepta durante a gravação — Esc passa a cancelar.
    ports.setHelperRecording(true)
  }

  async function finish(audio: Uint8Array, durationMs: number): Promise<void> {
    ports.signal({ type: 'processing' })

    // O app em foco é lido ANTES de transcrever. Depois da transcrição a pessoa
    // pode ter trocado de janela, e o histórico registraria o destino errado.
    const targetApp = await ports.frontApp().catch(() => '')

    const outcome = await ports.transcribe({
      audio,
      durationMs,
      ...(targetApp === '' ? {} : { targetApp })
    })

    if (!outcome.ok) {
      ports.signal({ type: 'failed', reason: outcome.attempts[0]?.reason ?? outcome.reason })
      ports.dispatch({ type: 'failure' })
      return
    }

    // Silêncio: some sem dizer nada. A pessoa apertou o atalho e não falou —
    // avisar isso seria informar o óbvio com uma janela na cara dela.
    if (outcome.text === '') {
      hide()
      ports.dispatch({ type: 'result' })
      return
    }

    lastDelivered = outcome.text
    const pasted = await ports.paste(outcome.text).catch(() => false)

    if (pasted) {
      // O texto apareceu no campo. Essa É a confirmação — a janela some.
      ports.signal({ type: 'result', text: outcome.text, pasted: true })
      ports.schedule(() => hide(), RESULT_LINGER_MS)
    } else {
      // Não coube colar: o texto PRECISA ficar visível, senão o ditado se perde.
      // Copiar para a área de transferência é a rede de segurança.
      ports.copy(outcome.text)
      ports.resizeSignal(true)
      ports.signal({ type: 'result', text: outcome.text, pasted: false })
    }

    ports.dispatch({ type: 'result' })
  }

  async function onFinish(snapshot: SessionSnapshot): Promise<void> {
    // PRIMEIRA COISA. Pelo atalho, o renderer não tem como saber que o ditado
    // acabou — quem soube foi o helper de teclado, que fala com o main. Sem este
    // comando o gravador continua ligado para sempre e o áudio nunca chega, então
    // `awaitingAudio` fica true e o ditado desaparece sem erro nenhum.
    //
    // Pelo botão ✓ da janela o renderer já parou sozinho e o áudio já chegou;
    // repetir aqui não custa nada, e é isso que deixa os dois caminhos iguais.
    ports.signal({ type: 'stop' })

    ports.setHelperRecording(false)
    lastDuration = snapshot.durationMs

    if (pendingAudio !== null) {
      const audio = pendingAudio
      pendingAudio = null
      await finish(audio, lastDuration)
      return
    }
    // O renderer ainda está fechando o gravador. `submitAudio` continua daqui.
    awaitingAudio = true
  }

  function onCancel(_snapshot: SessionSnapshot, reason: CancelReason): void {
    ports.setHelperRecording(false)
    pendingAudio = null
    awaitingAudio = false

    // Toque acidental no push-to-talk some calado: mostrar "cancelado" para quem
    // só encostou na tecla é ruído puro.
    if (reason === 'tooShort') {
      hide()
      return
    }

    ports.signal({ type: 'cancel' })
    ports.schedule(() => hide(), CANCEL_LINGER_MS)
  }

  function submitAudio(audio: Uint8Array): void {
    if (!awaitingAudio) {
      // Chegou antes de a sessão terminar: guarda e espera o `onFinish`.
      pendingAudio = audio
      return
    }
    awaitingAudio = false
    void finish(audio, lastDuration)
  }

  return { onStart, onFinish, onCancel, submitAudio, lastText: () => lastDelivered }
}
