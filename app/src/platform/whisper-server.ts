// Sobe o servidor de transcrição local e escolhe o backend.
//
// O whisper.cpp é distribuído em variantes compiladas para caminhos diferentes
// de aceleração. Elas se comportam igual pela HTTP — a diferença é velocidade —
// então a escolha é: tente a mais rápida disponível, caia para a próxima quando
// ela não subir.
//
// A PARTE QUE ECONOMIZA MINUTOS
//
// Nem toda falha é do backend. Modelo ausente e porta ocupada acontecem
// igualmente com qualquer variante — insistir na próxima só gasta o tempo de
// espera de novo, e o usuário acaba vendo "nenhum backend funciona" quando o
// problema era outro. Essas condições são checadas ANTES do primeiro spawn e
// falham na hora, com o motivo certo.

export type BackendName = 'vulkan' | 'blas' | 'cpu'

/** Da mais rápida para a que roda em qualquer x64. */
export const BACKEND_ORDER: readonly BackendName[] = ['vulkan', 'blas', 'cpu']

export interface BackendCandidate {
  readonly name: BackendName
  readonly binaryPath: string
}

export interface SpawnOptions {
  readonly stdio: readonly ['ignore', 'pipe', 'pipe']
  /**
   * O whisper-server é aplicativo de CONSOLE e vive a sessão inteira. Sem isto o
   * Windows abre uma janela de prompt ao lado do app e ela fica lá o tempo todo.
   * Ignorado no macOS e no Linux.
   */
  readonly windowsHide: true
}

export interface StartedServer {
  readonly port: number
  readonly backend: BackendName
  stop(): void
}

export interface WhisperDeps {
  /** Caminho do binário de cada backend. */
  binaryFor(backend: BackendName): string
  /** O binário existe e pode ser executado? */
  exists(path: string): boolean
  /** O modelo está no disco e legível? */
  modelReadable(): boolean
  /** A porta está livre? */
  portFree(port: number): Promise<boolean>
  spawn(binary: string, args: readonly string[], options: SpawnOptions): { kill(): void; exitCode: number | null }
  /** Bate na raiz do servidor. Erro = ainda não subiu. */
  ping(port: number): Promise<boolean>
  sleep(ms: number): Promise<void>
  now(): number
}

export interface WhisperOptions {
  readonly port?: number
  readonly modelPath: string
  readonly language?: string
  readonly threads?: number
  /** Prompt de viés montado a partir do vocabulário. */
  readonly prompt?: string
  /** Quanto esperar cada backend subir. */
  readonly bootTimeoutMs?: number
}

const DEFAULT_PORT = 8971
const DEFAULT_BOOT_TIMEOUT_MS = 60_000
const PING_INTERVAL_MS = 500

/** Candidatos que existem no disco, na ordem de preferência. */
export function availableBackends(deps: Pick<WhisperDeps, 'binaryFor' | 'exists'>): BackendCandidate[] {
  return BACKEND_ORDER
    .map((name) => ({ name, binaryPath: deps.binaryFor(name) }))
    .filter((candidate) => deps.exists(candidate.binaryPath))
}

export function buildArgs(options: WhisperOptions, port: number): string[] {
  const args = [
    '--model', options.modelPath,
    '--host', '127.0.0.1',
    '--port', String(port),
    '--language', options.language ?? 'pt',
    '--threads', String(options.threads ?? 4),
    // Beam search com mais candidatos reduz palavra quebrada; o limiar de
    // entropia evita fragmentar em pausa.
    '--beam-size', '5',
    '--best-of', '5',
    '--entropy-thold', '2.8',
    // Corta o "[BLANK_AUDIO]" e as reticências que o modelo inventa no silêncio.
    '--suppress-nst'
  ]
  if (options.prompt !== undefined && options.prompt.trim() !== '') {
    // `carry-initial-prompt` reaplica o viés em TODO segmento, não só no
    // primeiro: num ditado longo os termos do usuário param de valer no meio.
    args.push('--prompt', options.prompt, '--carry-initial-prompt')
  }
  return args
}

export class WhisperStartError extends Error {
  constructor(message: string, readonly attempts: ReadonlyArray<{ backend: BackendName; reason: string }>) {
    super(message)
    this.name = 'WhisperStartError'
  }
}

export async function startWhisperServer(
  deps: WhisperDeps,
  options: WhisperOptions
): Promise<StartedServer> {
  const port = options.port ?? DEFAULT_PORT
  const bootTimeoutMs = options.bootTimeoutMs ?? DEFAULT_BOOT_TIMEOUT_MS

  // Condições iguais para todo backend: falham AGORA, com o motivo certo.
  if (!deps.modelReadable()) {
    throw new WhisperStartError(
      'o modelo de transcrição não está no disco ou não pode ser lido — trocar de backend não resolve isso',
      []
    )
  }
  if (!(await deps.portFree(port))) {
    throw new WhisperStartError(
      `a porta ${port} já está ocupada por outro processo — trocar de backend não resolve isso`,
      []
    )
  }

  const candidates = availableBackends(deps)
  if (candidates.length === 0) {
    throw new WhisperStartError('nenhum backend do whisper foi encontrado no disco', [])
  }

  const attempts: Array<{ backend: BackendName; reason: string }> = []

  for (const candidate of candidates) {
    const child = deps.spawn(candidate.binaryPath, buildArgs(options, port), {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    })

    const deadline = deps.now() + bootTimeoutMs
    let up = false
    let reason = `não respondeu em ${Math.round(bootTimeoutMs / 1000)}s`

    while (deps.now() < deadline) {
      if (child.exitCode !== null) {
        reason = `morreu ao subir (código ${child.exitCode})`
        break
      }
      if (await deps.ping(port)) {
        up = true
        break
      }
      await deps.sleep(PING_INTERVAL_MS)
    }

    if (up) {
      return { port, backend: candidate.name, stop: () => child.kill() }
    }

    child.kill()
    attempts.push({ backend: candidate.name, reason })
  }

  throw new WhisperStartError(
    `nenhum backend do whisper subiu (${attempts.length} tentado${attempts.length === 1 ? '' : 's'})`,
    attempts
  )
}
