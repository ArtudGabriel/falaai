// Persistência do contador de cota, uma linha por motor.
//
// A REGRA de virada de período mora em `core/engines/quota.ts` e é pura. Este
// arquivo só guarda e devolve o registro — a decisão de "virou o dia, zera" não
// é dele. Separar assim é o que permite testar a virada sem banco e testar a
// gravação sem esperar meia-noite.

import { readQuota, recordUsage, type QuotaPolicy, type QuotaState, type UsageRecord } from '../core/engines/quota'
import type { SqlDatabase } from './database'

export interface EngineUsageRepository {
  /** Registro cru gravado. `null` quando o motor nunca foi usado. */
  read(engineId: string): UsageRecord | null
  /** Estado já resolvido contra a política — inclui a virada de período. */
  state(engineId: string, policy: QuotaPolicy, now?: Date): QuotaState
  /** Soma um uso e grava. Devolve o estado depois da soma. */
  increment(engineId: string, policy: QuotaPolicy, now?: Date): QuotaState
  reset(engineId: string): void
}

export function createEngineUsageRepository(db: SqlDatabase): EngineUsageRepository {
  function read(engineId: string): UsageRecord | null {
    const row = db
      .prepare('SELECT used, window_key FROM engine_usage WHERE engine = ?')
      .get(engineId) as { used: number; window_key: string } | undefined
    if (row === undefined) return null
    return { used: Number(row.used), windowKey: row.window_key }
  }

  function write(engineId: string, record: UsageRecord): void {
    db.prepare(
      `INSERT INTO engine_usage (engine, used, window_key, updated_at)
       VALUES (?, ?, ?, datetime('now','localtime'))
       ON CONFLICT(engine) DO UPDATE SET
         used = excluded.used,
         window_key = excluded.window_key,
         updated_at = excluded.updated_at`
    ).run(engineId, record.used, record.windowKey)
  }

  function state(engineId: string, policy: QuotaPolicy, now: Date = new Date()): QuotaState {
    // Leitura NÃO grava, nem quando o período virou: abrir a tela de
    // configurações não deve escrever no disco. Quem persiste é `increment`.
    return readQuota(read(engineId), policy, now)
  }

  function increment(engineId: string, policy: QuotaPolicy, now: Date = new Date()): QuotaState {
    const next = recordUsage(read(engineId), policy, now)
    write(engineId, next)
    return readQuota(next, policy, now)
  }

  function reset(engineId: string): void {
    db.prepare('DELETE FROM engine_usage WHERE engine = ?').run(engineId)
  }

  return { read, state, increment, reset }
}
