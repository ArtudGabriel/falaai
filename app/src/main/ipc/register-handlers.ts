// Registro dos handlers de IPC.
//
// Equivale ao controller do padrão global: recebe, delega, devolve. Zero regra de
// negócio — quem decide é o repositório ou o core.
//
// `ipcMain` e as dependências entram por parâmetro, e não por import. Isso é o
// que permite testar que TODO canal do contrato ganhou handler sem subir
// Electron: o teste passa um dublê e confere o que foi registrado.
//
// A checagem importa porque o modo de falha é silencioso. Um canal do contrato
// sem handler não dá erro em lugar nenhum: o `invoke` do renderer fica pendurado
// para sempre e a tela carrega eternamente. Isso não aparece em type-check nem
// em lint.

import { INVOKE_CHANNELS, SEND_CHANNELS } from '../../shared/ipc-contract'
import { asId, asObject, asRequiredObject, asSetting, asText } from './payload'
import type { AppSettings, MeetingState, SettingKey, SetupStatus, SummaryState } from '../../shared/ipc-contract'
import type { PresetRepository } from '../../data/preset-repository'
import type { Speaker } from '../../data/session-repository'
import type { DictationRepository } from '../../data/dictation-repository'
import type { VocabularyRepository } from '../../data/vocabulary-repository'
import type { SnippetRepository } from '../../data/snippet-repository'
import type { SessionRepository } from '../../data/session-repository'
import type { SettingsRepository } from '../../data/settings-repository'
import type { EngineUsageRepository } from '../../data/engine-usage-repository'
import type { EngineRegistry } from '../../core/engines/engine-registry'

/**
 * Só o que usamos de `ipcMain`, para o teste poder substituir.
 *
 * Os argumentos são `unknown[]`, não `never[]`. O `ipcMain` de verdade declara
 * `...args: any[]`, e `any` NÃO é atribuível a `never` — com `never[]` a
 * interface ficaria incompatível justamente com o objeto que ela existe para
 * descrever, e o erro só apareceria na fiação final.
 */
export interface IpcHost {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void
  on(channel: string, listener: (event: unknown, ...args: unknown[]) => void): void
}

export interface Clipboard {
  writeText(text: string): void
}

export interface EngineCredentials {
  save(engineId: string, field: string, value: string): { ok: true } | { ok: false; reason: string }
  clear(engineId: string): void
  /** Ids com todas as credenciais obrigatórias preenchidas. */
  configured(): Set<string>
}

/** A estruturação por tópicos, vista daqui. */
export interface SummaryControl {
  run(sessionId: number, presetId: number): Promise<void>
  state(): SummaryState
}

/** O controlador da reunião, visto daqui. */
export interface MeetingControl {
  start(): void
  finish(): void
  pause(): void
  resume(): void
  state(): MeetingState
}

/** O serviço de primeira execução, visto daqui. */
export interface SetupControl {
  status(): SetupStatus
  start(): Promise<void>
  cancel(): void
}

export interface ShortcutValidator {
  (spec: string): { ok: boolean; reason?: string }
}

export interface HandlerDeps {
  readonly dictations: DictationRepository
  readonly vocabulary: VocabularyRepository
  readonly snippets: SnippetRepository
  readonly sessions: SessionRepository
  readonly settings: SettingsRepository
  readonly usage: EngineUsageRepository
  readonly engines: EngineRegistry
  readonly credentials: EngineCredentials
  readonly clipboard: Clipboard
  readonly setup: SetupControl
  readonly meeting: MeetingControl
  readonly summaries: SummaryControl
  readonly presets: PresetRepository
  readonly validateShortcut: ShortcutValidator
  /** Chamado quando um ajuste muda, para o main reagir (reiniciar motor etc). */
  readonly onSettingChanged?: (key: SettingKey, value: AppSettings[SettingKey]) => void
}

const DEFAULT_SETTINGS: AppSettings = {
  toggleShortcut: 'ctrl+shift+space',
  pushToTalkShortcut: 'ctrl+alt',
  microphoneId: '',
  language: 'pt',
  theme: 'system',
  launchAtLogin: true,
  engineId: 'local',
  voiceCommandsEnabled: true
}

function readSettings(store: SettingsRepository): AppSettings {
  return {
    toggleShortcut: store.getString('toggleShortcut', DEFAULT_SETTINGS.toggleShortcut),
    pushToTalkShortcut: store.getString('pushToTalkShortcut', DEFAULT_SETTINGS.pushToTalkShortcut),
    microphoneId: store.getString('microphoneId', DEFAULT_SETTINGS.microphoneId),
    language: store.getString('language', DEFAULT_SETTINGS.language) as AppSettings['language'],
    theme: store.getString('theme', DEFAULT_SETTINGS.theme) as AppSettings['theme'],
    launchAtLogin: store.getBoolean('launchAtLogin', DEFAULT_SETTINGS.launchAtLogin),
    engineId: store.getString('engineId', DEFAULT_SETTINGS.engineId),
    voiceCommandsEnabled: store.getBoolean('voiceCommandsEnabled', DEFAULT_SETTINGS.voiceCommandsEnabled)
  }
}

export function registerHandlers(ipc: IpcHost, deps: HandlerDeps): void {
  const C = INVOKE_CHANNELS

  // --- histórico ---
  ipc.handle(C['history.list'], (_e, query) => deps.dictations.list(asObject(query, 'consulta')))
  ipc.handle(C['history.stats'], () => deps.dictations.stats())
  ipc.handle(C['history.remove'], (_e, id) => deps.dictations.remove(asId(id)))
  ipc.handle(C['history.clear'], () => deps.dictations.removeAll())
  ipc.handle(C['history.copy'], (_e, text) => {
    deps.clipboard.writeText(asText(text))
  })

  // --- vocabulário ---
  ipc.handle(C['vocabulary.list'], (_e, query) => deps.vocabulary.list(asObject(query, 'consulta')))
  ipc.handle(C['vocabulary.create'], (_e, entry) => deps.vocabulary.create(asRequiredObject(entry, 'termo')))
  ipc.handle(C['vocabulary.update'], (_e, id, patch) => deps.vocabulary.update(asId(id), asObject(patch, 'alteração')))
  ipc.handle(C['vocabulary.remove'], (_e, id) => deps.vocabulary.remove(asId(id)))

  // --- atalhos de texto ---
  ipc.handle(C['snippets.list'], (_e, query) => deps.snippets.list(asObject(query, 'consulta')))
  ipc.handle(C['snippets.create'], (_e, entry) => deps.snippets.create(asRequiredObject(entry, 'atalho')))
  ipc.handle(C['snippets.update'], (_e, id, patch) => deps.snippets.update(asId(id), asObject(patch, 'alteração')))
  ipc.handle(C['snippets.remove'], (_e, id) => deps.snippets.remove(asId(id)))

  // --- sessões longas ---
  ipc.handle(C['sessions.list'], (_e, query) => deps.sessions.list(asObject(query, 'consulta')))
  ipc.handle(C['sessions.fullText'], (_e, id) => deps.sessions.fullText(asId(id)))
  ipc.handle(C['sessions.rename'], (_e, id, title) => deps.sessions.rename(asId(id), asText(title, 'título')))
  ipc.handle(C['sessions.remove'], (_e, id) => deps.sessions.remove(asId(id)))
  ipc.handle(C['sessions.recoverable'], () => deps.sessions.openSessions())
  // Os quatro comandos da reunião devolvem `undefined` de propósito: quem conta
  // o que aconteceu é o canal de estado, que a tela já escuta. Devolver o estado
  // aqui daria à tela duas fontes para a mesma coisa, que divergem.
  ipc.handle(C['sessions.startMeeting'], () => { deps.meeting.start() })
  ipc.handle(C['sessions.finishMeeting'], () => { deps.meeting.finish() })
  ipc.handle(C['sessions.pauseMeeting'], () => { deps.meeting.pause() })
  ipc.handle(C['sessions.resumeMeeting'], () => { deps.meeting.resume() })
  ipc.handle(C['sessions.meetingState'], () => deps.meeting.state())

  // `summarize` NÃO é aguardado: a chamada ao modelo leva segundos e o `invoke`
  // do renderer ficaria pendurado. Quem conta o andamento é o canal de estado.
  ipc.handle(C['sessions.summarize'], (_e, sessionId, presetId) => {
    void deps.summaries.run(asId(sessionId), asId(presetId))
  })
  ipc.handle(C['sessions.summaryFor'], (_e, sessionId) => deps.presets.summaryFor(asId(sessionId)))
  ipc.handle(C['sessions.removeSummary'], (_e, sessionId) => deps.presets.removeSummary(asId(sessionId)))
  ipc.handle(C['sessions.summaryState'], () => deps.summaries.state())

  // ── presets ────────────────────────────────────────────────────────────────
  ipc.handle(C['presets.list'], () => deps.presets.list())
  ipc.handle(C['presets.create'], (_e, input) => deps.presets.create(asRequiredObject(input, 'preset')))
  ipc.handle(C['presets.update'], (_e, id, input) =>
    deps.presets.update(asId(id), asRequiredObject(input, 'preset')))
  ipc.handle(C['presets.remove'], (_e, id) => deps.presets.remove(asId(id)))

  // --- motores ---
  ipc.handle(C['engines.list'], () => deps.engines.toDisplayList(deps.credentials.configured()))
  ipc.handle(C['engines.select'], (_e, engineId) => {
    // `get` explode se o id não existir: melhor recusar aqui do que gravar um
    // motor inexistente e falhar no próximo ditado.
    deps.engines.get(String(engineId))
    deps.settings.set('engineId', String(engineId))
  })
  ipc.handle(C['engines.saveCredential'], (_e, engineId, field, value) =>
    deps.credentials.save(String(engineId), String(field), String(value))
  )
  ipc.handle(C['engines.clearCredential'], (_e, engineId) => {
    deps.credentials.clear(String(engineId))
  })
  ipc.handle(C['engines.quota'], (_e, engineId) => {
    const engine = deps.engines.get(String(engineId))
    if (engine.quota === undefined) return null
    return deps.usage.state(engine.id, engine.quota)
  })

  // --- ajustes ---
  ipc.handle(C['settings.all'], () => readSettings(deps.settings))
  ipc.handle(C['settings.set'], (_e, key, value) => {
    deps.settings.set(asText(key, 'chave'), asSetting(value))
    deps.onSettingChanged?.(key as SettingKey, value as AppSettings[SettingKey])
  })
  ipc.handle(C['settings.validateShortcut'], (_e, spec) => deps.validateShortcut(String(spec)))

  // ── primeira execução ──────────────────────────────────────────────────────
  ipc.handle(C['setup.status'], () => deps.setup.status())
  // `start` NÃO é aguardado aqui: o download leva minutos e o `invoke` do
  // renderer ficaria pendurado o tempo todo. Quem conta o que está acontecendo é
  // o canal de progresso.
  ipc.handle(C['setup.start'], () => { void deps.setup.start() })
  ipc.handle(C['setup.cancel'], () => { deps.setup.cancel() })
}

/**
 * Handlers de mão única do sinal de gravação.
 *
 * Separado de `registerHandlers` porque as dependências são outras — sessão de
 * gravação em andamento, não repositórios — e porque a janela do sinal pode ser
 * criada e destruída várias vezes por sessão do app.
 */
export interface SignalDeps {
  readonly finish: () => void
  readonly cancel: () => void
  readonly dismiss: () => void
  readonly undo: () => void
  /** Um trecho de reunião: WAV 16 kHz mono. */
  readonly audioChunk: (wav: ArrayBuffer, speaker: Speaker) => void
  /** O renderer diz se conseguiu abrir o áudio do sistema. */
  readonly reportCapture: (hearingOthers: boolean) => void
  readonly audio: (webm: ArrayBuffer) => void
}

export function registerSignalHandlers(ipc: IpcHost, deps: SignalDeps): void {
  const S = SEND_CHANNELS
  ipc.on(S['signal.finish'], () => deps.finish())
  ipc.on(S['signal.cancel'], () => deps.cancel())
  ipc.on(S['signal.dismiss'], () => deps.dismiss())
  ipc.on(S['signal.undo'], () => deps.undo())
  ipc.on(S['signal.sendAudioChunk'], (_e, chunk, speaker) =>
    // O falante vem do renderer e é validado AQUI: qualquer coisa que não seja
    // `others` vira `self`. Um valor inesperado atravessando até o banco seria
    // um rótulo que a tela não sabe desenhar.
    deps.audioChunk(chunk as ArrayBuffer, speaker === 'others' ? 'others' : 'self'))
  ipc.on(S['signal.reportCapture'], (_e, ouvindo) => deps.reportCapture(ouvindo === true))
  ipc.on(S['signal.sendAudio'], (_e, audio) => deps.audio(audio as ArrayBuffer))
}

export { DEFAULT_SETTINGS }
