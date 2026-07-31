import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import {
  MIGRATIONS,
  TARGET_VERSION,
  migrate,
  validateMigrations,
  type MigrationDriver
} from '../../src/data/schema'

/**
 * Driver real. Testar contra um SQLite de verdade é o ponto: um dublê aceitaria
 * `CREATE TABEL` com erro de digitação e o problema só apareceria no boot do
 * app instalado.
 */
function open(): MigrationDriver & { raw: DatabaseSync } {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys = ON')
  return {
    raw: db,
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
}

function migrated() {
  const driver = open()
  migrate(driver)
  return driver
}

describe('validateMigrations', () => {
  it('a lista publicada é válida', () => {
    expect(validateMigrations()).toEqual([])
  })

  it.each([
    ['fora de ordem', [{ version: 2, name: 'a', sql: 'x' }, { version: 1, name: 'b', sql: 'y' }], 'fora de ordem'],
    ['duplicada', [{ version: 1, name: 'a', sql: 'x' }, { version: 1, name: 'b', sql: 'y' }], 'duplicada'],
    ['sem SQL', [{ version: 1, name: 'a', sql: '  ' }], 'sem SQL'],
    ['sem nome', [{ version: 1, name: '', sql: 'x' }], 'sem nome']
  ])('pega %s', (_label, list, needle) => {
    expect(validateMigrations(list).some((p) => p.includes(needle))).toBe(true)
  })
})

describe('migrate', () => {
  it('banco novo chega na versão alvo e o SQL é aceito por um SQLite real', () => {
    const driver = open()
    const outcome = migrate(driver)
    expect(outcome.from).toBe(0)
    expect(outcome.to).toBe(TARGET_VERSION)
    expect(outcome.applied).toHaveLength(MIGRATIONS.length)
    expect(driver.pragma('user_version', { simple: true })).toBe(TARGET_VERSION)
  })

  it('cria todas as tabelas esperadas', () => {
    const tables = migrated()
      .raw.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all()
      .map((row) => (row as { name: string }).name)
    expect(tables).toEqual([
      'dictations', 'engine_usage', 'session_chunks', 'sessions', 'settings', 'snippets', 'vocabulary'
    ])
  })

  it('rodar de novo é no-op', () => {
    const driver = migrated()
    expect(migrate(driver).applied).toEqual([])
    expect(driver.pragma('user_version', { simple: true })).toBe(TARGET_VERSION)
  })

  it('falha no meio preserva o que já passou', () => {
    const driver = open()
    expect(() =>
      migrate(driver, [
        { version: 1, name: 'boa', sql: 'CREATE TABLE t (id INTEGER);' },
        { version: 2, name: 'ruim', sql: 'CREATE TABEL erro (x);' }
      ])
    ).toThrow()
    expect(driver.pragma('user_version', { simple: true })).toBe(1)
    const survived = driver.raw.prepare("SELECT count(*) c FROM sqlite_master WHERE name='t'").get()
    expect((survived as { c: number }).c).toBe(1)
  })
})

describe('garantias do schema', () => {
  it('todo model tem created_at, updated_at e deleted_at', () => {
    const driver = migrated()
    for (const table of ['dictations', 'vocabulary', 'snippets', 'sessions', 'session_chunks']) {
      const columns = driver.raw
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .map((row) => (row as { name: string }).name)
      expect(columns, table).toEqual(expect.arrayContaining(['created_at', 'updated_at', 'deleted_at']))
    }
  })

  it('updated_at é tocado por trigger, não pela boa vontade do repositório', () => {
    const driver = migrated()
    driver.raw.prepare("INSERT INTO dictations (text, created_at, updated_at) VALUES ('oi','2020-01-01 00:00:00','2020-01-01 00:00:00')").run()
    driver.raw.prepare("UPDATE dictations SET text = 'oi editado' WHERE id = 1").run()
    const row = driver.raw.prepare('SELECT updated_at FROM dictations WHERE id = 1').get()
    expect((row as { updated_at: string }).updated_at).not.toBe('2020-01-01 00:00:00')
  })

  it('termo duplicado (outra caixa) é barrado pelo índice único', () => {
    const driver = migrated()
    driver.raw.prepare("INSERT INTO vocabulary (term, replacement) VALUES ('Supa Base','Supabase')").run()
    expect(() =>
      driver.raw.prepare("INSERT INTO vocabulary (term, replacement) VALUES ('supa base','X')").run()
    ).toThrow(/UNIQUE/)
  })

  it('o índice único ignora linhas apagadas logicamente', () => {
    // Sem o `WHERE deleted_at IS NULL` no índice, apagar um termo e recadastrá-lo
    // seria impossível — o registro morto continuaria ocupando o nome.
    const driver = migrated()
    driver.raw.prepare("INSERT INTO vocabulary (term) VALUES ('deploy')").run()
    driver.raw.prepare("UPDATE vocabulary SET deleted_at = datetime('now') WHERE term = 'deploy'").run()
    expect(() => driver.raw.prepare("INSERT INTO vocabulary (term) VALUES ('deploy')").run()).not.toThrow()
  })

  it('trecho sem sessão é barrado pela chave estrangeira', () => {
    const driver = migrated()
    expect(() =>
      driver.raw.prepare("INSERT INTO session_chunks (session_id, position, text) VALUES (999,0,'orfao')").run()
    ).toThrow(/FOREIGN KEY/)
  })

  it('apagar a sessão leva os trechos junto (cascade)', () => {
    const driver = migrated()
    driver.raw.prepare("INSERT INTO sessions (title) VALUES ('reuniao')").run()
    driver.raw.prepare("INSERT INTO session_chunks (session_id, position, text) VALUES (1,0,'trecho')").run()
    driver.raw.prepare('DELETE FROM sessions WHERE id = 1').run()
    const left = driver.raw.prepare('SELECT count(*) c FROM session_chunks').get()
    expect((left as { c: number }).c).toBe(0)
  })

  it('defaults de dictations são seguros', () => {
    const driver = migrated()
    driver.raw.prepare("INSERT INTO dictations (text) VALUES ('oi')").run()
    const row = driver.raw
      .prepare('SELECT mode, duration_ms, word_count, wpm, created_at, deleted_at FROM dictations')
      .get() as Record<string, unknown>
    expect(row.mode).toBe('dictation')
    expect([row.duration_ms, row.word_count, row.wpm]).toEqual([0, 0, 0])
    expect(row.deleted_at).toBeNull()
    expect(String(row.created_at)).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
  })
})
