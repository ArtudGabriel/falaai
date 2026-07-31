// Mantém o servidor local de transcrição de pé enquanto o app estiver aberto.
//
// POR QUE ELE SOBE NO BOOT E NÃO NO PRIMEIRO DITADO
//
// Carregar 1,6 GB de modelo leva dezenas de segundos. Subir sob demanda faria o
// primeiro ditado de cada sessão parecer travado — e é justamente o ditado em
// que a pessoa está decidindo se o app funciona.
//
// POR QUE A VIGILÂNCIA É POR PING E NÃO POR EVENTO DE SAÍDA
//
// Um processo que morre é fácil de detectar. O caso que dói é o outro: o
// processo continua vivo e para de responder — ficou sem memória, o modelo não
// terminou de carregar, o disco travou. Um `on('exit')` não vê nada disso. O
// ping vê os dois, e custa uma requisição a cada trinta segundos em 127.0.0.1.

import { startWhisperServer, WhisperStartError, type StartedServer, type WhisperDeps, type WhisperOptions } from '../platform/whisper-server'

/** Intervalo entre duas verificações de saúde. */
export const HEALTH_INTERVAL_MS = 30_000

/**
 * Espera entre tentativas depois de uma falha, em ms.
 *
 * Mais espaçado que o do helper de teclado: cada tentativa aqui recarrega 1,6 GB
 * do disco. Insistir de 250 em 250 ms transformaria uma falha de configuração
 * numa máquina inutilizável.
 */
export const BACKOFF_MS = [2_000, 10_000, 30_000, 60_000] as const

export type WhisperState =
  | { readonly kind: 'off' }
  | { readonly kind: 'starting' }
  | { readonly kind: 'running'; readonly port: number; readonly backend: string }
  | { readonly kind: 'failed'; readonly reason: string }

export interface LifecycleDeps {
  /** O que o `startWhisperServer` precisa. */
  readonly whisper: WhisperDeps
  /** Recalculado a cada tentativa: o vocabulário do usuário pode ter mudado. */
  options(): WhisperOptions
  /** O modelo está no disco? Sem ele nem vale tentar. */
  modelReady(): boolean
  /** Há binário de algum backend? */
  hasBackend(): boolean
  onState(state: WhisperState): void
  /** `setTimeout` que devolve o cancelador. */
  schedule(fn: () => void, ms: number): () => void
}

export interface WhisperLifecycle {
  /** Sobe, se ainda não estiver de pé. Devolve quando a tentativa terminou. */
  start(): Promise<void>
  state(): WhisperState
  stop(): void
}

export function createWhisperLifecycle(deps: LifecycleDeps): WhisperLifecycle {
  let atual: WhisperState = { kind: 'off' }
  let servidor: StartedServer | null = null
  let tentativas = 0
  let cancelarAgendado: (() => void) | null = null
  let subindo = false
  let encerrado = false

  function publicar(estado: WhisperState): void {
    atual = estado
    deps.onState(estado)
  }

  function desagendar(): void {
    cancelarAgendado?.()
    cancelarAgendado = null
  }

  function motivo(thrown: unknown): string {
    if (thrown instanceof WhisperStartError) {
      // As tentativas por backend explicam MUITO mais que a frase de resumo:
      // "vulkan: morreu ao subir" e "cpu: não respondeu em 60s" são problemas
      // diferentes com soluções diferentes.
      const detalhe = thrown.attempts.map((a) => `${a.backend}: ${a.reason}`).join('; ')
      return detalhe === '' ? thrown.message : `${thrown.message} — ${detalhe}`
    }
    if (thrown instanceof Error && thrown.message.trim() !== '') return thrown.message
    return 'o servidor de transcrição não subiu'
  }

  function agendarNovaTentativa(): void {
    const espera = BACKOFF_MS[tentativas]
    // Esgotou: para de tentar sozinho. Continuar para sempre esconderia um
    // problema de configuração atrás de um app que parece só lento.
    if (espera === undefined) return
    tentativas += 1
    desagendar()
    cancelarAgendado = deps.schedule(() => { void start() }, espera)
  }

  function agendarVigilancia(): void {
    desagendar()
    cancelarAgendado = deps.schedule(() => {
      void (async () => {
        if (encerrado || servidor === null) return
        if (await deps.whisper.ping(servidor.port)) {
          agendarVigilancia()
          return
        }
        // Parou de responder. Matar antes de subir de novo evita duas cópias
        // disputando a mesma porta — e a segunda falharia com "porta ocupada",
        // um motivo que não tem nada a ver com a causa.
        servidor.stop()
        servidor = null
        tentativas = 0
        void start()
      })()
    }, HEALTH_INTERVAL_MS)
  }

  async function start(): Promise<void> {
    if (encerrado || subindo || servidor !== null) return

    if (!deps.hasBackend()) {
      publicar({ kind: 'failed', reason: 'os componentes de transcrição não estão instalados' })
      return
    }
    if (!deps.modelReady()) {
      // Não é falha: é a primeira execução, e a tela de setup já está pedindo o
      // download. Marcar erro aqui acenderia um alarme para algo esperado.
      publicar({ kind: 'off' })
      return
    }

    subindo = true
    publicar({ kind: 'starting' })

    try {
      const iniciado = await startWhisperServer(deps.whisper, deps.options())
      // Encerrado enquanto subia: o app está fechando e este processo ficaria
      // órfão, segurando a porta e 1,6 GB de memória.
      if (encerrado) {
        iniciado.stop()
        return
      }
      servidor = iniciado
      tentativas = 0
      publicar({ kind: 'running', port: iniciado.port, backend: iniciado.backend })
      agendarVigilancia()
    } catch (thrown) {
      publicar({ kind: 'failed', reason: motivo(thrown) })
      agendarNovaTentativa()
    } finally {
      subindo = false
    }
  }

  return {
    start,
    state: () => atual,
    stop: () => {
      encerrado = true
      desagendar()
      servidor?.stop()
      servidor = null
      publicar({ kind: 'off' })
    }
  }
}
