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
import type { Session, SessionQuery } from '../data/session-repository'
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
  | { readonly type: 'start'; readonly engineId: string; readonly streaming: boolean }
  | { readonly type: 'stop' }
  | { readonly type: 'cancel' }
  | { readonly type: 'processing' }
  | { readonly type: 'result'; readonly text: string; readonly pasted: boolean }
  | { readonly type: 'failed'; readonly reason: string }
  | { readonly type: 'close' }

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
  /** PCM16 16 kHz mono, enviado enquanto a pessoa fala nos motores de streaming. */
  sendAudioChunk(pcm16: ArrayBuffer): void
  /** Áudio completo em webm, a rede de segurança dos motores em lote. */
  sendAudio(webm: ArrayBuffer): void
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

export type InvokeChannel = (typeof INVOKE_CHANNELS)[keyof typeof INVOKE_CHANNELS]
export type SendChannel = (typeof SEND_CHANNELS)[keyof typeof SEND_CHANNELS]

/** Nome com que a API é exposta em `window`. */
export const BRIDGE_KEY = 'fala' as const

declare global {
  interface Window {
    readonly fala: FalaApi
  }
}
