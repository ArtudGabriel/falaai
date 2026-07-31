/**
 * Interface mínima de driver SQLite.
 *
 * Existe para `data/` não amarrar em `better-sqlite3` (dependência nativa, que
 * precisa ser recompilada para a versão do Electron) nem em `node:sqlite`. A
 * produção passa um; o teste passa outro. Os dois têm a mesma forma nas quatro
 * operações que usamos, e é só isso que declaramos aqui.
 *
 * O ganho concreto: a suíte roda sem compilar módulo nativo nenhum, e um teste
 * que quebra aponta para a nossa query, não para o binding.
 */

export interface SqlStatement {
  get(...params: readonly unknown[]): unknown
  all(...params: readonly unknown[]): unknown[]
  run(...params: readonly unknown[]): { changes?: number; lastInsertRowid?: number | bigint }
}

export interface SqlDatabase {
  prepare(sql: string): SqlStatement
  exec(sql: string): void
}

/** Erro de violação de índice único, nos dois drivers. */
export function isUniqueViolation(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /UNIQUE constraint failed/i.test(message)
}

/** SQLite guarda booleano como 0/1. */
export function toBoolean(value: unknown): boolean {
  return value === 1 || value === true
}

export function fromBoolean(value: boolean): number {
  return value ? 1 : 0
}

/**
 * `lastInsertRowid` chega como number em um driver e bigint no outro, e
 * comparar bigint com number em teste falha de um jeito confuso.
 */
export function toId(value: number | bigint | undefined): number {
  return Number(value ?? 0)
}
