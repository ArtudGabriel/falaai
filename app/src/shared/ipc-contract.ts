// Contrato entre o processo main e o renderer.
//
// SUBSTITUI O QUE SERIA A CAMADA REST. Não há HTTP aqui: o renderer chama uma
// função exposta pelo `contextBridge` e o main responde. O que o padrão global
// resolve com controller + DTO + envelope `{data, meta}`, aqui é este arquivo —
// um único lugar onde a forma da fronteira está escrita.
//
// POR QUE OS NOMES DE CANAL SÃO CONSTANTES
//
// O main registra `ipcMain.handle('vocabulary:list', ...)` e o preload chama
// `ipcRenderer.invoke('vocabulary:list')`. Se as duas strings divergirem por uma
// letra, não há erro de compilação nem de runtime: a chamada simplesmente fica
// pendurada para sempre, e a tela mostra carregando eternamente. Declarar uma vez
// e importar dos dois lados torna a divergência impossível.
//
// Este módulo é importado pelos DOIS processos, então não pode ter nada de
// runtime além de dados puros — nem `electron`, nem `node:*`, nem acesso a banco.
// Os tipos de entidade entram como `import type`, que o TypeScript apaga na
// compilação.

import type {
  Dictation,
  HistoryQuery,
  HistoryStats
} from '../data/dictation-repository'
import type {
  NewTerm,
  TermPatch,
  ListQuery as VocabularyQuery,
  SaveResult,
  VocabularyEntry
} from '../data/vocabulary-repository'
import type {
  NewSnippet,
  SnippetEntry,
  SnippetPatch,
  SnippetQuery
} from '../data/snippet-repository'
import type { Session, SessionQuery, Speaker } from '../data/session-repository'
import type { NewPreset, Preset, SaveResult as PresetSaveResult, Summary } from '../data/preset-repository'
import type { Page } from '../data/pagination'
import type { EngineDisplay } from '../core/engines/engine-registry'
import type { QuotaState } from '../core/engines/quota'

// ─────────────────────────────────────────────────────────────────────────────
// Ajustes conhecidos
//
// Enumerados em vez de `Record<string, string>` de propósito: a tela ganha
// autocompletar, e uma chave escrita errado vira erro de compilação em vez de um
// ajuste que nunca é lido.

export type ThemePreference = 'system' | 'light' | 'dark'
export type DictationLanguage = 'pt' | 'en' | 'auto'

export interface AppSettings {
  readonly toggleShortcut: string
  readonly pushToTalkShortcut: string
  readonly microphoneId: string
  readonly language: DictationLanguage
  readonly theme: ThemePreference
  readonly launchAtLogin: boolean
  readonly engineId: string
  readonly voiceCommandsEnabled: boolean
}

export type SettingKey = keyof AppSettings

// ─────────────────────────────────────────────────────────────────────────────
// Sinal de gravação
//
// A janela do sinal não faz requisição: ela RECEBE comandos do main e devolve
// gestos do usuário. Por isso vive numa seção própria, com forma de evento.

export type SignalCommand =
  | {
      readonly type: 'start'
      readonly engineId: string
      readonly streaming: boolean
      /**
       * `longform` faz o renderer recortar o áudio periodicamente em vez de
       * esperar o fim. Sem isto uma reunião de 40 minutos seria um bloco só, e o
       * texto só apareceria quando ela acabasse.
       */
      readonly mode: SessionLength
    }
  | { readonly type: 'stop' }
  | { readonly type: 'cancel' }
  | { readonly type: 'processing' }
  | { readonly type: 'result'; readonly text: string; readonly pasted: boolean }
  | { readonly type: 'failed'; readonly reason: string }
  /** Reunião pausada. A janela fica, mostrando que parou. */
  | { readonly type: 'paused' }
  /** Reunião retomada. Volta a gravar e a recortar. */
  | { readonly type: 'resumed' }
  | { readonly type: 'close' }

// ─────────────────────────────────────────────────────────────────────────────
// Reunião (modo longo)
//
// Duplicado do `SessionMode` do núcleo de propósito: `shared/` é carregado pelos
// dois processos e não pode importar runtime de `core/`. O teste do contrato
// garante que os dois conjuntos não divirjam.

export type SessionLength = 'dictation' | 'longform'

/**
 * De quanto em quanto tempo o renderer recorta um trecho da reunião.
 *
 * Mora no CONTRATO e não no controlador porque os dois lados dependem dela: o
 * renderer para saber quando cortar, o main para dizer ao motor quanto áudio
 * aquele trecho representa. Duas cópias divergiriam sem erro em lugar nenhum —
 * a duração registrada no histórico é que ficaria errada.
 */
export const CHUNK_INTERVAL_MS = 20_000

export interface MeetingSnapshot {
  readonly sessionId: number
  /** Tempo FALADO. Pausa não conta. */
  readonly durationMs: number
  /** Quantos trechos já foram transcritos e salvos. */
  readonly chunks: number
  /** O último trecho, para a tela mostrar que está andando. */
  readonly lastText: string
  /**
   * O áudio do sistema está sendo capturado?
   *
   * `false` significa que só o microfone está entrando — a reunião vai gravar
   * apenas o que VOCÊ disser. A tela precisa avisar enquanto dá tempo de
   * corrigir, não depois de quarenta minutos.
   */
  readonly hearingOthers: boolean
}

/**
 * A estruturação em curso.
 *
 * Uma de cada vez: estruturar leva segundos e a pessoa está olhando. Enfileirar
 * faria o segundo clique parecer travado.
 */
export type SummaryState =
  | { readonly phase: 'idle' }
  | { readonly phase: 'working'; readonly sessionId: number }
  | { readonly phase: 'failed'; readonly sessionId: number; readonly reason: string }

export type MeetingState =
  | { readonly phase: 'off' }
  | { readonly phase: 'recording'; readonly meeting: MeetingSnapshot }
  | { readonly phase: 'paused'; readonly meeting: MeetingSnapshot }

// ─────────────────────────────────────────────────────────────────────────────
// Primeira execução
//
// O motor local depende de um modelo de ~1,6 GB que não cabe no instalador. Sem
// ele o app abre, aceita o atalho e não transcreve nada — por isso a primeira
// execução tem tela própria, e ela precisa mostrar progresso: são minutos de
// espera, e sem número na tela a pessoa conclui que travou.

export interface ModelProgress {
  readonly receivedBytes: number
  /** `null` quando o servidor não mandou `Content-Length`. */
  readonly totalBytes: number | null
  /** 0–100, ou `null` quando o total é desconhecido. */
  readonly percent: number | null
}

export type SetupStatus =
  | { readonly phase: 'ready' }
  /** `sizeBytes` é o tamanho esperado, para a tela dizer quanto vai baixar. */
  | { readonly phase: 'missing'; readonly sizeBytes: number }
  | { readonly phase: 'downloading'; readonly progress: ModelProgress }
  | { readonly phase: 'failed'; readonly reason: string }

/** Devolve a função que cancela a inscrição. */
export type Unsubscribe = () => void

// ─────────────────────────────────────────────────────────────────────────────
// A API exposta ao renderer

export interface HistoryApi {
  list(query?: HistoryQuery): Promise<Page<Dictation>>
  stats(): Promise<HistoryStats>
  remove(id: number): Promise<boolean>
  clear(): Promise<number>
  copy(text: string): Promise<void>
}

export interface VocabularyApi {
  list(query?: VocabularyQuery): Promise<Page<VocabularyEntry>>
  create(entry: NewTerm): Promise<SaveResult>
  update(id: number, patch: TermPatch): Promise<SaveResult>
  remove(id: number): Promise<boolean>
}

export interface SnippetsApi {
  list(query?: SnippetQuery): Promise<Page<SnippetEntry>>
  create(entry: NewSnippet): Promise<SaveResult>
  update(id: number, patch: SnippetPatch): Promise<SaveResult>
  remove(id: number): Promise<boolean>
}

export interface SessionsApi {
  list(query?: SessionQuery): Promise<Page<Session>>
  fullText(id: number): Promise<string>
  rename(id: number, title: string): Promise<boolean>
  remove(id: number): Promise<boolean>
  /** Sessões que ficaram abertas: o caminho de recuperação depois de uma queda. */
  recoverable(): Promise<Session[]>

  /** Começa uma reunião. Não faz nada se já houver uma em curso. */
  startMeeting(): Promise<void>
  /** Encerra e fecha a sessão. O texto completo fica no histórico. */
  finishMeeting(): Promise<void>
  /** Pausa o que está sendo gravado. O mesmo que o Esc faz no modo longo. */
  pauseMeeting(): Promise<void>
  resumeMeeting(): Promise<void>
  /** Estado agora, para a tela decidir o que mostrar ao abrir. */
  meetingState(): Promise<MeetingState>
  onMeetingState(handler: (state: MeetingState) => void): Unsubscribe

  /**
   * Organiza a reunião em tópicos com a IA.
   *
   * O resultado é ARTEFATO DERIVADO: a transcrição crua continua intocada, e é
   * ela que vale se o modelo inventar.
   */
  summarize(sessionId: number, presetId: number): Promise<void>
  summaryFor(sessionId: number): Promise<Summary | null>
  removeSummary(sessionId: number): Promise<boolean>
  summaryState(): Promise<SummaryState>
  onSummaryState(handler: (state: SummaryState) => void): Unsubscribe
}

export interface PresetsApi {
  list(): Promise<Preset[]>
  create(input: NewPreset): Promise<PresetSaveResult>
  update(id: number, input: NewPreset): Promise<PresetSaveResult>
  remove(id: number): Promise<boolean>
}

export interface EnginesApi {
  list(): Promise<EngineDisplay[]>
  select(engineId: string): Promise<void>
  /**
   * Grava uma credencial. O valor NUNCA volta por este contrato — nem aqui nem
   * em `list()`. Reimprimir um segredo na tela só para dizer "está salvo" não
   * paga o risco, e a tela de configurações é justamente a que se abre numa
   * chamada de vídeo compartilhando a tela.
   */
  saveCredential(engineId: string, field: string, value: string): Promise<SaveResult>
  clearCredential(engineId: string): Promise<void>
  quota(engineId: string): Promise<QuotaState | null>
}

export interface SettingsApi {
  all(): Promise<AppSettings>
  set<K extends SettingKey>(key: K, value: AppSettings[K]): Promise<void>
  /** Combinações que o helper de teclado recusa, para a tela explicar antes. */
  validateShortcut(spec: string): Promise<{ ok: boolean; reason?: string }>
}

export interface SignalApi {
  onCommand(handler: (command: SignalCommand) => void): Unsubscribe
  /** Concluir a gravação e transcrever. */
  finish(): void
  /** Descartar. */
  cancel(): void
  /** Fechar a janela sem mexer na sessão (usado nos estados finais). */
  dismiss(): void
  /** Desfazer o último descarte. */
  undo(): void
  /**
   * Um trecho de reunião: WAV 16 kHz mono, recortado a cada poucos segundos.
   *
   * Canal separado do `sendAudio` de propósito. O main precisa distinguir "isto
   * é o ditado inteiro, encerre" de "isto é mais um pedaço, continue gravando" —
   * e decidir isso pelo estado da sessão faria o mesmo canal significar coisas
   * opostas conforme o momento.
   */
  sendAudioChunk(wav: ArrayBuffer, speaker: Speaker): void
  /**
   * Avisa, LOGO NO INÍCIO, se o áudio do sistema foi aberto.
   *
   * Sem isto o main só descobriria no primeiro trecho do outro lado — vinte
   * segundos depois, e nunca, se o loopback tiver falhado. A pessoa gravaria
   * quarenta minutos de meia conversa e descobriria no fim.
   */
  reportCapture(hearingOthers: boolean): void
  /** O ditado curto inteiro, em WAV 16 kHz mono. */
  sendAudio(wav: ArrayBuffer): void
}

export interface SetupApi {
  /** Estado agora. A tela decide se mostra o setup ou o painel normal. */
  status(): Promise<SetupStatus>
  /** Começa o download. Chamar de novo enquanto baixa não faz nada. */
  start(): Promise<void>
  /** Aborta o download em curso. O arquivo parcial é apagado. */
  cancel(): Promise<void>
  onStatus(handler: (status: SetupStatus) => void): Unsubscribe
}

export interface FalaApi {
  readonly history: HistoryApi
  readonly vocabulary: VocabularyApi
  readonly snippets: SnippetsApi
  readonly sessions: SessionsApi
  readonly engines: EnginesApi
  readonly settings: SettingsApi
  readonly signal: SignalApi
  readonly presets: PresetsApi
  readonly setup: SetupApi
}

// ─────────────────────────────────────────────────────────────────────────────
// Canais
//
// Um por método que atravessa a fronteira. `invoke` = pergunta e resposta;
// `send` = mão única do renderer para o main; `emit` = do main para o renderer.

export const INVOKE_CHANNELS = {
  'history.list': 'history:list',
  'history.stats': 'history:stats',
  'history.remove': 'history:remove',
  'history.clear': 'history:clear',
  'history.copy': 'history:copy',

  'vocabulary.list': 'vocabulary:list',
  'vocabulary.create': 'vocabulary:create',
  'vocabulary.update': 'vocabulary:update',
  'vocabulary.remove': 'vocabulary:remove',

  'snippets.list': 'snippets:list',
  'snippets.create': 'snippets:create',
  'snippets.update': 'snippets:update',
  'snippets.remove': 'snippets:remove',

  'sessions.list': 'sessions:list',
  'sessions.fullText': 'sessions:full-text',
  'sessions.rename': 'sessions:rename',
  'sessions.remove': 'sessions:remove',
  'sessions.recoverable': 'sessions:recoverable',
  'sessions.startMeeting': 'sessions:start-meeting',
  'sessions.finishMeeting': 'sessions:finish-meeting',
  'sessions.pauseMeeting': 'sessions:pause-meeting',
  'sessions.resumeMeeting': 'sessions:resume-meeting',
  'sessions.meetingState': 'sessions:meeting-state',
  'sessions.summarize': 'sessions:summarize',
  'sessions.summaryFor': 'sessions:summary-for',
  'sessions.removeSummary': 'sessions:remove-summary',
  'sessions.summaryState': 'sessions:summary-state',

  'presets.list': 'presets:list',
  'presets.create': 'presets:create',
  'presets.update': 'presets:update',
  'presets.remove': 'presets:remove',

  'engines.list': 'engines:list',
  'engines.select': 'engines:select',
  'engines.saveCredential': 'engines:save-credential',
  'engines.clearCredential': 'engines:clear-credential',
  'engines.quota': 'engines:quota',

  'settings.all': 'settings:all',
  'settings.set': 'settings:set',
  'settings.validateShortcut': 'settings:validate-shortcut',

  'setup.status': 'setup:status',
  'setup.start': 'setup:start',
  'setup.cancel': 'setup:cancel'
} as const

export const SEND_CHANNELS = {
  'signal.finish': 'signal:finish',
  'signal.cancel': 'signal:cancel',
  'signal.dismiss': 'signal:dismiss',
  'signal.undo': 'signal:undo',
  'signal.sendAudioChunk': 'signal:audio-chunk',
  'signal.reportCapture': 'signal:report-capture',
  'signal.sendAudio': 'signal:audio'
} as const

/** Único canal do main para o renderer do sinal. O payload é `SignalCommand`. */
export const SIGNAL_COMMAND_CHANNEL = 'signal:command'

/**
 * Progresso da primeira execução, do main para a janela de Preferências.
 *
 * Empurrado em vez de consultado: o download leva minutos e uma barra que só
 * anda quando a tela pergunta anda aos trancos. O payload é `SetupStatus`.
 */
export const SETUP_STATUS_CHANNEL = 'setup:status-changed'

/**
 * Estado da reunião, do main para a janela de Preferências.
 *
 * Empurrado porque a reunião muda por fora da tela: o Esc pausa, um trecho fica
 * pronto, a bandeja encerra. Uma tela que só soubesse ao perguntar mostraria
 * número de trechos velho durante a reunião inteira.
 */
export const MEETING_STATE_CHANNEL = 'sessions:meeting-changed'

/** Progresso da estruturação, do main para a janela de Preferências. */
export const SUMMARY_STATE_CHANNEL = 'sessions:summary-changed'

export type InvokeChannel = (typeof INVOKE_CHANNELS)[keyof typeof INVOKE_CHANNELS]
export type SendChannel = (typeof SEND_CHANNELS)[keyof typeof SEND_CHANNELS]

/** Nome com que a API é exposta em `window`. */
export const BRIDGE_KEY = 'fala' as const

declare global {
  interface Window {
    readonly fala: FalaApi
  }
}
