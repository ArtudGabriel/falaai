// Uma reunião, do "começar" até o texto no histórico.
//
// POR QUE NÃO É O `dictation-controller`
//
// Os dois gravam voz, e aí a semelhança acaba. O ditado curto tem um áudio, uma
// transcrição e uma colagem no campo do usuário. A reunião tem N trechos, nada
// é colado em lugar nenhum, e o que ela produz é uma linha no banco que cresce.
// A regra mais importante é oposta nos dois: no ditado, falhar significa perder
// tudo e avisar; aqui, um trecho que falhou não pode derrubar a reunião.
//
// Enfiar isso no mesmo controlador significaria um `if (modo === 'longform')` em
// quase toda linha.

import type { SessionSnapshot } from '../core/session'
import type { TranscriptionOutcome } from '../core/engines/transcription-service'
import { CHUNK_INTERVAL_MS, type MeetingState } from '../shared/ipc-contract'
import type { Speaker } from '../data/session-repository'

export interface MeetingPorts {
  /** Abre a linha no banco e devolve o id. */
  openSession(): { id: number }
  /** Grava um trecho já transcrito. */
  appendChunk(sessionId: number, text: string, speaker: Speaker): void
  closeSession(sessionId: number, durationMs: number): void
  /** Descarta a sessão inteira — usado quando ela termina sem nenhum trecho. */
  discardSession(sessionId: number): void

  transcribe(input: { audio: Uint8Array; durationMs: number }): Promise<TranscriptionOutcome>
  /** Empurra o estado para a janela de Preferências. */
  emit(state: MeetingState): void
  /** Manda o evento para a máquina de sessão. */
  dispatch(event: { type: 'start'; mode: 'longform'; trigger: 'menu' } | { type: 'finish' } | { type: 'pause' } | { type: 'resume' }): void
}

export interface MeetingController {
  /** Chamado pela bandeja ou pela tela. */
  start(): void
  finish(): void
  pause(): void
  resume(): void
  /** Ligado ao `onStart` da máquina, no modo longo. */
  onStart(snapshot: SessionSnapshot): void
  onPause(snapshot: SessionSnapshot): void
  onResume(snapshot: SessionSnapshot): void
  /** Ligado ao `onFinish` da máquina, no modo longo. */
  onFinish(snapshot: SessionSnapshot): void
  /** Um trecho de áudio chegou do renderer. */
  submitChunk(audio: Uint8Array, speaker: Speaker): void
  /** O renderer informou se o áudio do sistema abriu. */
  reportCapture(hearingOthers: boolean): void
  state(): MeetingState
  /** Há reunião em curso? O ditado curto precisa saber para não atropelar. */
  isRunning(): boolean
}

export function createMeetingController(ports: MeetingPorts): MeetingController {
  let sessionId: number | null = null
  let pausada = false
  let trechos = 0
  let ultimoTexto = ''
  let duracaoMs = 0
  // Vira `true` no primeiro trecho que chega do áudio do sistema. Não dá para
  // saber antes: quem abre o loopback é o renderer, e ele pode falhar.
  let ouvindoOutros = false

  function instantaneo(): MeetingState {
    if (sessionId === null) return { phase: 'off' }
    const meeting = {
      sessionId,
      durationMs: duracaoMs,
      chunks: trechos,
      lastText: ultimoTexto,
      hearingOthers: ouvindoOutros
    }
    return pausada ? { phase: 'paused', meeting } : { phase: 'recording', meeting }
  }

  function publicar(): void {
    ports.emit(instantaneo())
  }

  return {
    start: () => {
      // Já em curso: o segundo clique não abre uma segunda reunião. Duas linhas
      // abertas no banco disputariam os trechos que chegam.
      if (sessionId !== null) return
      ports.dispatch({ type: 'start', mode: 'longform', trigger: 'menu' })
    },
    finish: () => { if (sessionId !== null) ports.dispatch({ type: 'finish' }) },
    pause: () => { if (sessionId !== null && !pausada) ports.dispatch({ type: 'pause' }) },
    resume: () => { if (sessionId !== null && pausada) ports.dispatch({ type: 'resume' }) },

    onStart: () => {
      // A linha no banco nasce AGORA, vazia. Se o app cair no meio da reunião,
      // é ela que permite recuperar os trechos já transcritos — criar só no fim
      // significaria perder tudo numa queda.
      sessionId = ports.openSession().id
      pausada = false
      trechos = 0
      ultimoTexto = ''
      duracaoMs = 0
      ouvindoOutros = false
      publicar()
    },

    onPause: (snapshot) => {
      pausada = true
      duracaoMs = snapshot.durationMs
      publicar()
    },

    onResume: (snapshot) => {
      pausada = false
      duracaoMs = snapshot.durationMs
      publicar()
    },

    onFinish: (snapshot) => {
      const id = sessionId
      if (id === null) return
      duracaoMs = snapshot.durationMs

      // Reunião sem nenhum trecho é uma linha vazia no histórico. Acontece quando
      // a pessoa começa e encerra sem falar, ou quando todos os trechos falharam.
      if (trechos === 0) ports.discardSession(id)
      else ports.closeSession(id, snapshot.durationMs)

      sessionId = null
      pausada = false
      publicar()
    },

    submitChunk: (audio, speaker) => {
      const id = sessionId
      // Fora de reunião: descartar em silêncio.
      //
      // PAUSADA NÃO ENTRA NESTA GUARDA, e a primeira versão errava aqui. A pausa
      // SOLTA o microfone — nada é capturado enquanto ela dura. Então um trecho
      // que chega com a reunião pausada é necessariamente áudio de ANTES, o
      // recorte parcial que o renderer manda justamente ao pausar. Descartá-lo
      // jogaria fora até vinte segundos de fala de verdade.
      if (id === null) return

      void (async () => {
        let resultado: TranscriptionOutcome
        try {
          resultado = await ports.transcribe({ audio, durationMs: CHUNK_INTERVAL_MS })
        } catch {
          // UM TRECHO QUE FALHA NÃO DERRUBA A REUNIÃO. É a diferença mais
          // importante em relação ao ditado curto: ali a falha é o resultado
          // inteiro; aqui é vinte segundos de quarenta minutos, e interromper a
          // gravação por causa disso perderia tudo o que viria depois.
          return
        }

        // A sessão pode ter sido encerrada enquanto este trecho era transcrito.
        // Gravar agora reabriria uma linha já fechada.
        if (sessionId !== id) return
        if (!resultado.ok) return
        // Silêncio não vira trecho: uma reunião com pausas longas encheria o
        // histórico de linhas vazias.
        if (resultado.text.trim() === '') return

        ports.appendChunk(id, resultado.text, speaker)
        trechos += 1
        ultimoTexto = resultado.text
        publicar()
      })()
    },

    reportCapture: (ouvindo) => {
      // Só vale durante uma reunião: fora dela não há estado para atualizar, e
      // publicar aqui empurraria um `off` com dado dentro.
      if (sessionId === null) return
      ouvindoOutros = ouvindo
      publicar()
    },

    state: instantaneo,
    isRunning: () => sessionId !== null
  }
}
