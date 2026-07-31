import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { migrate, type MigrationDriver } from './schema'
import type { SqlDatabase } from './database'

// Abre o banco e aplica as migrações pendentes.
//
// USA `node:sqlite`, NÃO `better-sqlite3`.
//
// O Electron 43 embute o Node 24, onde `node:sqlite` faz parte da plataforma.
// Isso elimina um módulo NATIVO do projeto — e com ele o `electron-rebuild`, o
// passo de postinstall que recompila o binding a cada troca de versão do
// Electron, e a classe inteira de erro "NODE_MODULE_VERSION x, esperado y" que
// só aparece depois de empacotar.
//
// Efeito colateral bom: a suíte já usava `node:sqlite`. Agora teste e produção
// exercitam exatamente o mesmo driver — um comportamento que passa aqui não tem
// como divergir lá por causa do binding.

export interface OpenedDatabase extends SqlDatabase {
  close(): void
}

export function openDatabase(path: string): OpenedDatabase {
  mkdirSync(dirname(path), { recursive: true })

  const db = new DatabaseSync(path)

  // WAL: leitura e escrita deixam de se bloquear. A tela de Preferências lê o
  // histórico enquanto um ditado grava — sem isso, uma das duas espera.
  db.exec('PRAGMA journal_mode = WAL')
  // As chaves estrangeiras do SQLite vêm DESLIGADAS por padrão. Sem isto o
  // `ON DELETE CASCADE` dos trechos de sessão simplesmente não acontece.
  db.exec('PRAGMA foreign_keys = ON')

  const driver: MigrationDriver = {
    pragma(statement, options) {
      if (statement.includes('=')) {
        db.exec(`PRAGMA ${statement}`)
        return undefined
      }
      const row = db.prepare(`PRAGMA ${statement}`).get() as Record<string, unknown> | undefined
      const value = row === undefined ? 0 : Object.values(row)[0]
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

  return db as unknown as OpenedDatabase
}
