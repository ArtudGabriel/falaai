// Monta a API que o renderer enxerga.
//
// Separado do `index.ts` do preload porque aquele importa `electron` e este não:
// aqui o transporte entra por parâmetro. É o que permite testar a construção da
// ponte sem subir Electron.
//
// DUAS COISAS TORNAM A DERIVA IMPOSSÍVEL:
//
//   1. O nome do canal vem SEMPRE de `INVOKE_CHANNELS`/`SEND_CHANNELS`, o mesmo
//      objeto que o main usa para registrar. Não há string literal digitada duas
//      vezes.
//   2. O retorno é tipado como `FalaApi`. Esquecer um método é erro de
//      compilação, não uma função ausente descoberta em produção.

import {
  INVOKE_CHANNELS,
  SEND_CHANNELS,
  MEETING_STATE_CHANNEL,
  SETUP_STATUS_CHANNEL,
  SUMMARY_STATE_CHANNEL,
  SIGNAL_COMMAND_CHANNEL,
  type FalaApi,
  type MeetingState,
  type SummaryState,
  type SetupStatus,
  type SignalCommand,
  type Unsubscribe
} from '../shared/ipc-contract'

export interface Transport {
  invoke(channel: string, ...args: readonly unknown[]): Promise<unknown>
  send(channel: string, ...args: readonly unknown[]): void
  subscribe(channel: string, handler: (payload: unknown) => void): Unsubscribe
}

export function buildApi(transport: Transport): FalaApi {
  const C = INVOKE_CHANNELS
  const S = SEND_CHANNELS

  // O `as` existe porque o transporte é intencionalmente sem tipo — ele não
  // conhece nenhum domínio. O contrato é quem carrega os tipos, e é contra ele
  // que o retorno desta função é verificado.
  const ask = <T,>(channel: string, ...args: readonly unknown[]): Promise<T> =>
    transport.invoke(channel, ...args) as Promise<T>

  return {
    history: {
      list: (query) => ask(C['history.list'], query),
      stats: () => ask(C['history.stats']),
      remove: (id) => ask(C['history.remove'], id),
      clear: () => ask(C['history.clear']),
      copy: (text) => ask(C['history.copy'], text)
    },

    vocabulary: {
      list: (query) => ask(C['vocabulary.list'], query),
      create: (entry) => ask(C['vocabulary.create'], entry),
      update: (id, patch) => ask(C['vocabulary.update'], id, patch),
      remove: (id) => ask(C['vocabulary.remove'], id)
    },

    snippets: {
      list: (query) => ask(C['snippets.list'], query),
      create: (entry) => ask(C['snippets.create'], entry),
      update: (id, patch) => ask(C['snippets.update'], id, patch),
      remove: (id) => ask(C['snippets.remove'], id)
    },

    sessions: {
      list: (query) => ask(C['sessions.list'], query),
      fullText: (id) => ask(C['sessions.fullText'], id),
      rename: (id, title) => ask(C['sessions.rename'], id, title),
      remove: (id) => ask(C['sessions.remove'], id),
      recoverable: () => ask(C['sessions.recoverable']),
      startMeeting: () => ask(C['sessions.startMeeting']),
      finishMeeting: () => ask(C['sessions.finishMeeting']),
      pauseMeeting: () => ask(C['sessions.pauseMeeting']),
      resumeMeeting: () => ask(C['sessions.resumeMeeting']),
      meetingState: () => ask(C['sessions.meetingState']),
      onMeetingState: (handler: (state: MeetingState) => void): Unsubscribe =>
        transport.subscribe(MEETING_STATE_CHANNEL, (payload) => handler(payload as MeetingState)),
      summarize: (sessionId, presetId) => ask(C['sessions.summarize'], sessionId, presetId),
      summaryFor: (sessionId) => ask(C['sessions.summaryFor'], sessionId),
      removeSummary: (sessionId) => ask(C['sessions.removeSummary'], sessionId),
      summaryState: () => ask(C['sessions.summaryState']),
      onSummaryState: (handler: (state: SummaryState) => void): Unsubscribe =>
        transport.subscribe(SUMMARY_STATE_CHANNEL, (payload) => handler(payload as SummaryState))
    },

    presets: {
      list: () => ask(C['presets.list']),
      create: (input) => ask(C['presets.create'], input),
      update: (id, input) => ask(C['presets.update'], id, input),
      remove: (id) => ask(C['presets.remove'], id)
    },

    engines: {
      list: () => ask(C['engines.list']),
      select: (engineId) => ask(C['engines.select'], engineId),
      saveCredential: (engineId, field, value) =>
        ask(C['engines.saveCredential'], engineId, field, value),
      clearCredential: (engineId) => ask(C['engines.clearCredential'], engineId),
      quota: (engineId) => ask(C['engines.quota'], engineId)
    },

    settings: {
      all: () => ask(C['settings.all']),
      set: (key, value) => ask(C['settings.set'], key, value),
      validateShortcut: (spec) => ask(C['settings.validateShortcut'], spec)
    },

    signal: {
      onCommand: (handler: (command: SignalCommand) => void): Unsubscribe =>
        transport.subscribe(SIGNAL_COMMAND_CHANNEL, (payload) => handler(payload as SignalCommand)),
      finish: () => transport.send(S['signal.finish']),
      cancel: () => transport.send(S['signal.cancel']),
      dismiss: () => transport.send(S['signal.dismiss']),
      undo: () => transport.send(S['signal.undo']),
      sendAudioChunk: (wav, speaker) => transport.send(S['signal.sendAudioChunk'], wav, speaker),
      reportCapture: (hearingOthers) => transport.send(S['signal.reportCapture'], hearingOthers),
      sendAudio: (webm) => transport.send(S['signal.sendAudio'], webm)
    },

    setup: {
      status: () => ask(C['setup.status']),
      start: () => ask(C['setup.start']),
      cancel: () => ask(C['setup.cancel']),
      onStatus: (handler: (status: SetupStatus) => void): Unsubscribe =>
        transport.subscribe(SETUP_STATUS_CHANNEL, (payload) => handler(payload as SetupStatus))
    }
  }
}
