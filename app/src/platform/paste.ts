// Coloca o texto no campo onde o cursor está.
//
// O caminho é a área de transferência + Ctrl+V, e não digitação simulada. Digitar
// caractere por caractere leva segundos num parágrafo, dispara autocompletar de
// editores, e some com acentuação em vários layouts. O clipboard é instantâneo e
// o texto chega exatamente como saiu.
//
// A CONTRAPARTIDA é que a área de transferência do usuário é sobrescrita — ele
// pode ter algo importante ali. Por isso o conteúdo anterior é restaurado.

export interface PasteDeps {
  readClipboard(): string
  writeClipboard(text: string): void
  /** Roda o helper e devolve o código de saída. */
  runHelper(args: readonly string[]): Promise<number>
  schedule(fn: () => void, ms: number): void
}

/**
 * Quanto esperar antes de devolver o clipboard.
 *
 * O `Ctrl+V` é assíncrono do nosso ponto de vista: o `SendInput` retorna assim que
 * a mensagem entra na fila, não quando o aplicativo de destino a processou.
 * Restaurar imediatamente faria a colagem pegar o conteúdo ANTIGO.
 */
export const CLIPBOARD_RESTORE_DELAY_MS = 500

export type Paster = (text: string) => Promise<boolean>

export function createPaster(deps: PasteDeps): Paster {
  return async function paste(text: string): Promise<boolean> {
    if (text === '') return true

    const previous = safely(() => deps.readClipboard(), '')

    try {
      deps.writeClipboard(text)
    } catch {
      // Sem clipboard não há colagem possível. Quem chama mostra o texto na tela.
      return false
    }

    let code: number
    try {
      code = await deps.runHelper(['paste'])
    } catch {
      // Helper ausente ou não executável. O texto FICA na área de transferência
      // de propósito: a pessoa pode colar à mão, e restaurar o conteúdo antigo
      // aqui tiraria dela a única cópia do que acabou de ditar.
      return false
    }

    if (code !== 0) {
      // Saída != 0 é quase sempre UIPI: processo sem elevação não envia entrada
      // para janela elevada. Mesma decisão — o texto fica no clipboard.
      return false
    }

    // Restaura só se o que está lá ainda for NOSSO. Entre a colagem e este
    // instante a pessoa pode ter copiado outra coisa, e sobrescrever isso seria
    // pior que não restaurar nada.
    deps.schedule(() => {
      if (previous === '') return
      const current = safely(() => deps.readClipboard(), '')
      if (current === text) safely(() => deps.writeClipboard(previous), undefined)
    }, CLIPBOARD_RESTORE_DELAY_MS)

    return true
  }
}

function safely<T>(fn: () => T, fallback: T): T {
  try {
    return fn()
  } catch {
    return fallback
  }
}
