/**
 * Paginação com teto obrigatório.
 *
 * A regra global é "zero query sem paginação, limite máximo 100". Um teto que
 * mora num comentário é um teto que o próximo `findAll` ignora — este módulo
 * existe para que a única forma de montar `limit`/`offset` já venha limitada.
 *
 * O histórico é o caso concreto: quem usa ditado todo dia chega a dezenas de
 * milhares de linhas, e um `SELECT *` sem teto trava a janela de Preferências
 * na abertura.
 */

export const MAX_PAGE_SIZE = 100
export const DEFAULT_PAGE_SIZE = 20

export interface PageRequest {
  readonly page?: number
  readonly pageSize?: number
}

export interface PageBounds {
  readonly page: number
  readonly pageSize: number
  readonly limit: number
  readonly offset: number
}

export interface Page<T> {
  readonly items: T[]
  readonly page: number
  readonly pageSize: number
  readonly total: number
  readonly totalPages: number
  readonly hasNext: boolean
}

function toPositiveInt(value: unknown, fallback: number): number {
  const parsed = Math.floor(Number(value))
  return Number.isFinite(parsed) && parsed >= 1 ? parsed : fallback
}

/**
 * Normaliza um pedido de página. Entrada inválida (zero, negativa, NaN, string,
 * `undefined`) cai no padrão em vez de virar SQL com `LIMIT -1`.
 */
export function resolvePage(request: PageRequest = {}): PageBounds {
  const page = toPositiveInt(request.page, 1)
  const requested = toPositiveInt(request.pageSize, DEFAULT_PAGE_SIZE)
  const pageSize = Math.min(requested, MAX_PAGE_SIZE)
  return { page, pageSize, limit: pageSize, offset: (page - 1) * pageSize }
}

export function buildPage<T>(items: T[], total: number, bounds: PageBounds): Page<T> {
  const totalPages = total === 0 ? 0 : Math.ceil(total / bounds.pageSize)
  return {
    items,
    page: bounds.page,
    pageSize: bounds.pageSize,
    total,
    totalPages,
    hasNext: bounds.page < totalPages
  }
}
