// Mantém vivo um processo filho de longa duração.
//
// POR QUE ISTO EXISTE
//
// O app depende de dois processos que rodam a sessão inteira: o helper de
// teclado e o servidor de transcrição. Quando um deles morre — crash, antivírus,
// ou o próprio Windows desregistrando um hook que estourou o
// LowLevelHooksTimeout — nada percebe. A janela continua, o ícone da bandeja
// continua, e a funcionalidade simplesmente para.
//
// Silêncio é o pior comportamento possível aqui: "o app está aberto e não faz
// nada" é indistinguível de tudo funcionando.
//
// Também é preciso ouvir 'error'. `child_process` emite esse evento de forma
// ASSÍNCRONA quando o binário não existe ou não pode ser executado, e um 'error'
// sem ouvinte é exceção não tratada — derruba o processo principal inteiro em
// vez de virar uma falha reportável.

/** Só o que usamos de um ChildProcess, para o teste poder substituir. */
export interface ChildLike {
  readonly stdout?: { on(event: 'data', handler: (chunk: unknown) => void): void } | null
  readonly stdin?: { write(data: string): void } | null
  on(event: 'exit', handler: (code: number | null, signal: string | null) => void): void
  on(event: 'error', handler: (error: Error) => void): void
  kill(): void
}

export interface SupervisorEvents {
  /** Subiu — no boot e em cada reinício. `attempt` é 0 na primeira vez. */
  onUp?(attempt: number): void
  /** Caiu. Ainda há tentativas pela frente. */
  onDown?(reason: string, attempt: number): void
  /** Desistiu. A partir daqui a funcionalidade não volta sozinha. */
  onGaveUp?(reason: string, attempts: number): void
  /** Linha completa do stdout. */
  onLine?(line: string): void
}

export interface SupervisorOptions extends SupervisorEvents {
  readonly spawn: () => ChildLike
  /** Espera antes de cada tentativa. O comprimento é o número máximo delas. */
  readonly backoffMs?: readonly number[]
  /** Processo que sobrevive a isto zera o contador. */
  readonly stableAfterMs?: number
  readonly now?: () => number
  readonly schedule?: (fn: () => void, ms: number) => unknown
}

// Cresce para não martelar um binário que falha por motivo permanente (arquivo
// ausente, quarentena do antivírus).
const DEFAULT_BACKOFF: readonly number[] = [250, 500, 1000, 2000, 4000]

// Sem isto, um app aberto por semanas somaria cinco quedas espaçadas em meses e
// desistiria de vez sem nunca ter tido um problema real.
const DEFAULT_STABLE_MS = 30_000

export interface Supervisor {
  /** `true` enquanto há um processo vivo. */
  alive(): boolean
  attempts(): number
  /** Escreve no stdin do processo atual. Ignora se ele morreu. */
  write(data: string): void
  /** Encerra de vez: não reinicia mais. */
  stop(): void
}

export function superviseProcess(options: SupervisorOptions): Supervisor {
  const backoff = options.backoffMs ?? DEFAULT_BACKOFF
  const stableAfterMs = options.stableAfterMs ?? DEFAULT_STABLE_MS
  const now = options.now ?? (() => Date.now())
  const schedule = options.schedule ?? ((fn, ms) => setTimeout(fn, ms))

  let child: ChildLike | null = null
  let stopping = false
  let attempt = 0
  let startedAt = 0

  function connect(): void {
    let buffer = ''
    startedAt = now()

    const spawned = options.spawn()
    child = spawned

    spawned.stdout?.on('data', (chunk) => {
      buffer += String(chunk)
      let index = buffer.indexOf('\n')
      while (index >= 0) {
        const line = buffer.slice(0, index).trim()
        buffer = buffer.slice(index + 1)
        if (line !== '') options.onLine?.(line)
        index = buffer.indexOf('\n')
      }
    })

    // Os dois caminhos de morte terminam no mesmo lugar. 'error' cobre o binário
    // que nem chegou a executar; 'exit' cobre o que morreu depois.
    spawned.on('error', (error) => died(`não consegui executar: ${error.message}`))
    spawned.on('exit', (code, signal) =>
      died(`saiu com código ${code}${signal === null ? '' : ` (sinal ${signal})`}`)
    )

    options.onUp?.(attempt)
  }

  function died(reason: string): void {
    if (stopping) return
    // 'error' e 'exit' podem chegar OS DOIS para a mesma morte. Sem esta guarda,
    // um único crash consumiria duas tentativas do backoff.
    if (child === null) return
    child = null

    // Processo que ficou de pé tempo suficiente não conta para o limite: a queda
    // de agora é incidente novo, não continuação de uma sequência.
    if (now() - startedAt >= stableAfterMs) attempt = 0

    const wait = backoff[attempt]
    if (wait === undefined) {
      options.onGaveUp?.(reason, attempt)
      return
    }

    attempt += 1
    options.onDown?.(reason, attempt)
    schedule(() => {
      if (stopping) return
      connect()
    }, wait)
  }

  connect()

  return {
    alive: () => child !== null,
    attempts: () => attempt,
    write: (data) => {
      try {
        child?.stdin?.write(data)
      } catch {
        /* processo morto: quem supervisiona já foi avisado pelo 'exit' */
      }
    },
    stop: () => {
      stopping = true
      const current = child
      child = null
      try {
        current?.kill()
      } catch {
        /* já morto */
      }
    }
  }
}
