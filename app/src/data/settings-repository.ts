// Ajustes do aplicativo: chave/valor.
//
// SQLite guarda tudo como texto, então os acessores tipados existem para o
// chamador nunca precisar lembrar disso. Um `getBoolean` que devolve a string
// "false" — que é truthy em JavaScript — é o tipo de bug que só aparece quando
// alguém desliga uma opção e ela continua ligada.

import type { SqlDatabase } from './database'

export interface SettingsRepository {
  get(key: string): string | null
  getString(key: string, fallback: string): string
  getBoolean(key: string, fallback: boolean): boolean
  getNumber(key: string, fallback: number): number
  set(key: string, value: string | number | boolean): void
  remove(key: string): boolean
  all(): Record<string, string>
}

export function createSettingsRepository(db: SqlDatabase): SettingsRepository {
  function get(key: string): string | null {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
      | { value: string | null }
      | undefined
    return row?.value ?? null
  }

  function getString(key: string, fallback: string): string {
    return get(key) ?? fallback
  }

  /**
   * Só a string "true" é verdadeira.
   *
   * O oposto — tratar qualquer valor não vazio como true — faria "false" ligar a
   * opção, porque toda string não vazia é truthy. Valor corrompido ou de uma
   * versão antiga cai no fallback em vez de virar `true` por acidente.
   */
  function getBoolean(key: string, fallback: boolean): boolean {
    const raw = get(key)
    if (raw === null) return fallback
    if (raw === 'true') return true
    if (raw === 'false') return false
    return fallback
  }

  /**
   * String vazia é tratada como AUSÊNCIA, não como zero.
   *
   * `Number('')` devolve `0`, não `NaN` — então sem esta guarda um valor vazio
   * (escrita corrompida, campo limpo na tela) viraria zero silenciosamente. Num
   * ajuste como `pageSize` isso produz uma query quebrada em vez de cair no
   * padrão.
   */
  function getNumber(key: string, fallback: number): number {
    const raw = get(key)
    if (raw === null || raw.trim() === '') return fallback
    const parsed = Number(raw)
    return Number.isFinite(parsed) ? parsed : fallback
  }

  function set(key: string, value: string | number | boolean): void {
    db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    ).run(key, String(value))
  }

  function remove(key: string): boolean {
    const info = db.prepare('DELETE FROM settings WHERE key = ?').run(key)
    return (info.changes ?? 0) > 0
  }

  function all(): Record<string, string> {
    const rows = db.prepare('SELECT key, value FROM settings ORDER BY key').all() as Array<{
      key: string
      value: string | null
    }>
    return Object.fromEntries(rows.map((row) => [row.key, row.value ?? '']))
  }

  return { get, getString, getBoolean, getNumber, set, remove, all }
}
