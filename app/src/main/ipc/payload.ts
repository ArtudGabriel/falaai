// A fronteira de confiança do IPC.
//
// Tudo que atravessa do renderer chega como `unknown`. Passar isso direto para um
// método tipado seria mentir para o compilador: em runtime não há nada garantindo
// que um `id: number` não veio como string, `undefined` ou objeto.
//
// O que este arquivo faz e o que NÃO faz:
//
//   FAZ    barrar confusão de tipo — o que quebraria a query SQL ou explodiria
//          o processo principal com uma exceção sem contexto.
//   NÃO FAZ validar regra de domínio. Isso já existe e mora onde deve: o
//          `validateTerm` recusa termo de uma letra, o `validateSnippet` recusa
//          gatilho curto, e os dois devolvem motivo legível para a tela.
//
// Duplicar a validação de domínio aqui criaria duas fontes de verdade sobre o
// que é um termo válido — e elas divergiriam na primeira mudança.
//
// TODO(sprint 5): trocar por esquemas Zod, que dão validação profunda e a
// mensagem de erro de graça. Enquanto isso, estas guardas cobrem o que causa
// crash, que é o que importa numa fronteira de processo.

export class IpcPayloadError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'IpcPayloadError'
  }
}

/** Identificador de linha. Recusa NaN, negativo e fracionário. */
export function asId(value: unknown, field = 'id'): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new IpcPayloadError(`${field} inválido: ${JSON.stringify(value)}`)
  }
  return parsed
}

export function asText(value: unknown, field = 'texto'): string {
  if (typeof value === 'string') return value
  if (value === null || value === undefined) return ''
  throw new IpcPayloadError(`${field} precisa ser texto, veio ${typeof value}`)
}

/**
 * Objeto de consulta ou de escrita.
 *
 * O `as T` é o ponto onde a confiança é declarada, e está aqui — num lugar só,
 * comentado — em vez de espalhado por 25 handlers. O que garantimos é que é um
 * objeto; o conteúdo é validado por quem sabe validá-lo.
 */
export function asObject<T>(value: unknown, field = 'parâmetro'): T {
  if (value === null || value === undefined) return {} as T
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new IpcPayloadError(`${field} precisa ser um objeto, veio ${Array.isArray(value) ? 'lista' : typeof value}`)
  }
  return value as T
}

/** Objeto obrigatório: diferente de `asObject`, não aceita ausência. */
export function asRequiredObject<T>(value: unknown, field = 'parâmetro'): T {
  if (value === null || value === undefined) {
    throw new IpcPayloadError(`${field} é obrigatório`)
  }
  return asObject<T>(value, field)
}

export function asSetting(value: unknown): string | number | boolean {
  const type = typeof value
  if (type === 'string' || type === 'number' || type === 'boolean') {
    return value as string | number | boolean
  }
  throw new IpcPayloadError(`valor de ajuste precisa ser texto, número ou booleano, veio ${type}`)
}
