import { DatabaseSync } from 'node:sqlite'
import { migrate, type MigrationDriver } from '../../src/data/schema'
import type { SqlDatabase } from '../../src/data/database'

/**
 * Banco em memória, migrado, pronto para uso.
 *
 * SQLite REAL e não dublê: um dublê aceitaria SQL com erro de sintaxe e o
 * problema só apareceria no boot do app instalado. Aqui um índice único que não
 * existe, uma coluna com nome errado ou um `ORDER BY` inválido falham no teste.
 *
 * `node:sqlite` em vez de `better-sqlite3` para a suíte não depender de compilar
 * módulo nativo — e quando um teste quebra, ele aponta para a nossa query, não
 * para o binding.
 */
export function createTestDatabase(): SqlDatabase & { close(): void } {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys = ON')

  const driver: MigrationDriver = {
    pragma(statement, options) {
      if (statement.includes('=')) {
        db.exec(`PRAGMA ${statement}`)
        return undefined
      }
      const row = db.prepare(`PRAGMA ${statement}`).get() as Record<string, unknown> | undefined
      const value = row ? Object.values(row)[0] : 0
      return options?.simple === true ? value : row
    },
    exec: (sql) => db.exec(sql),
    transaction: (fn) => () => {
      db.exec('BEGIN')
      try {
        fn()
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    }
  }

  migrate(driver)
  return db as unknown as SqlDatabase & { close(): void }
}
