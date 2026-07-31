import { execFile } from 'node:child_process'

// Os comandos EFÊMEROS do helper: `paste` e `frontapp`.
//
// Sobem, fazem uma coisa e saem. São um processo NOVO a cada chamada, separado do
// `hotkeys` que vive a sessão inteira — e é por isso que colar continua
// funcionando mesmo se o processo de atalhos tiver morrido.

const DEFAULT_TIMEOUT_MS = 5000

export interface HelperRunner {
  /** Roda e devolve o código de saída. Nunca lança por código != 0. */
  run(args: readonly string[]): Promise<number>
  /** Roda e devolve o stdout aparado. String vazia em qualquer falha. */
  capture(args: readonly string[]): Promise<string>
}

export function createHelperRunner(executablePath: string, timeoutMs = DEFAULT_TIMEOUT_MS): HelperRunner {
  function invoke(args: readonly string[]): Promise<{ code: number; stdout: string }> {
    return new Promise((resolve) => {
      execFile(
        executablePath,
        [...args],
        // `windowsHide` SEMPRE: sem isto cada colagem pisca uma janela de prompt
        // na tela — a cada ditado.
        { windowsHide: true, timeout: timeoutMs },
        (error, stdout) => {
          if (error === null) {
            resolve({ code: 0, stdout })
            return
          }
          // `execFile` entrega o código no erro. Um código != 0 é resposta
          // legítima aqui (o `paste` usa isso para dizer "não consegui"), não
          // exceção.
          const code = typeof error.code === 'number' ? error.code : 1
          resolve({ code, stdout })
        }
      )
    })
  }

  return {
    run: async (args) => (await invoke(args)).code,
    capture: async (args) => {
      const { code, stdout } = await invoke(args)
      return code === 0 ? stdout.trim() : ''
    }
  }
}
