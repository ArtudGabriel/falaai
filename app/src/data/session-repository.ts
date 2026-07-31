// Sessões de modo longo (reunião) e seus trechos.
//
// POR QUE ISTO É SEPARADO DO HISTÓRICO DE DITADOS
//
// Uma sessão longa vive ENQUANTO ainda está sendo gravada. Se o app cair no meio
// de uma reunião de 40 minutos, os trechos já transcritos precisam estar no
// disco — um registro que só nasce no fim perderia tudo.
//
// É por isso que `open()` grava na hora, `appendChunk()` grava a cada trecho, e
// `openSessions()` existe: no boot seguinte o app encontra o que ficou aberto e
// pode oferecer a recuperação em vez de descartar em silêncio.

import { toId, type SqlDatabase } from './database'
import { buildPage, resolvePage, type Page, type PageRequest } from './pagination'

export type SessionStatus = 'open' | 'closed' | 'discarded'

export interface Session {
  readonly id: number
  readonly title: string | null
  readonly engine: string | null
  readonly status: SessionStatus
  readonly durationMs: number
  readonly createdAt: string
  readonly closedAt: string | null
}

export interface SessionChunk {
  readonly id: number
  readonly sessionId: number
  readonly position: number
  readonly text: string
  readonly offsetMs: number
  readonly createdAt: string
}

export interface NewSession {
  readonly title?: string
  readonly engine?: string
}

export interface SessionQuery extends PageRequest {
  readonly status?: SessionStatus
}

interface RawSession {
  id: number
  title: string | null
  engine: string | null
  status: string
  duration_ms: number
  created_at: string
  closed_at: string | null
}

interface RawChunk {
  id: number
  session_id: number
  position: number
  text: string
  offset_ms: number
  created_at: string
}

const STATUSES: ReadonlySet<string> = new Set<SessionStatus>(['open', 'closed', 'discarded'])

function toSession(row: RawSession): Session {
  return {
    id: row.id,
    title: row.title,
    engine: row.engine,
    status: STATUSES.has(row.status) ? (row.status as SessionStatus) : 'open',
    durationMs: Number(row.duration_ms),
    createdAt: row.created_at,
    closedAt: row.closed_at
  }
}

function toChunk(row: RawChunk): SessionChunk {
  return {
    id: row.id,
    sessionId: row.session_id,
    position: row.position,
    text: row.text,
    offsetMs: Number(row.offset_ms),
    createdAt: row.created_at
  }
}

export interface SessionRepository {
  open(input?: NewSession): Session
  findById(id: number): Session | null
  /** Sessões que ficaram abertas — o caminho de recuperação depois de uma queda. */
  openSessions(): Session[]
  appendChunk(sessionId: number, text: string, offsetMs?: number): SessionChunk | null
  chunks(sessionId: number): SessionChunk[]
  /** Trechos juntos, na ordem. Junta com espaço: cada trecho é fatia de fala contínua. */
  fullText(sessionId: number): string
  close(sessionId: number, durationMs: number): Session | null
  discard(sessionId: number): boolean
  rename(sessionId: number, title: string): boolean
  list(query?: SessionQuery): Page<Session>
  remove(sessionId: number): boolean
}

export function createSessionRepository(db: SqlDatabase): SessionRepository {
  const ALIVE = 'deleted_at IS NULL'

  function findById(id: number): Session | null {
    const row = db.prepare(`SELECT * FROM sessions WHERE id = ? AND ${ALIVE}`).get(id)
    return row ? toSession(row as RawSession) : null
  }

  function open(input: NewSession = {}): Session {
    const info = db
      .prepare("INSERT INTO sessions (title, engine, status) VALUES (?, ?, 'open')")
      .run(input.title ?? null, input.engine ?? null)
    const created = findById(toId(info.lastInsertRowid))
    if (created === null) throw new Error('a sessão não foi encontrada logo após ser criada')
    return created
  }

  function openSessions(): Session[] {
    const rows = db
      .prepare(`SELECT * FROM sessions WHERE status = 'open' AND ${ALIVE} ORDER BY id`)
      .all() as RawSession[]
    return rows.map(toSession)
  }

  function appendChunk(sessionId: number, text: string, offsetMs = 0): SessionChunk | null {
    const trimmed = (text ?? '').trim()
    // Trecho vazio não entra: o motor devolve string vazia em silêncio, e gravar
    // isso encheria a sessão de linhas que não somam nada ao texto final.
    if (trimmed === '') return null

    const session = findById(sessionId)
    if (session === null || session.status !== 'open') return null

    // A posição é atribuída AQUI, não pelo chamador: deixar o chamador numerar
    // abre espaço para lacuna e para duas fatias com a mesma posição, e a ordem
    // do texto final depende disso.
    const row = db
      .prepare('SELECT coalesce(max(position), -1) AS last FROM session_chunks WHERE session_id = ?')
      .get(sessionId) as { last: number }
    const position = Number(row.last) + 1

    const info = db
      .prepare('INSERT INTO session_chunks (session_id, position, text, offset_ms) VALUES (?, ?, ?, ?)')
      .run(sessionId, position, trimmed, Math.max(0, offsetMs))

    const saved = db
      .prepare('SELECT * FROM session_chunks WHERE id = ?')
      .get(toId(info.lastInsertRowid)) as RawChunk | undefined
    return saved ? toChunk(saved) : null
  }

  function chunks(sessionId: number): SessionChunk[] {
    const rows = db
      .prepare(`SELECT * FROM session_chunks WHERE session_id = ? AND ${ALIVE} ORDER BY position`)
      .all(sessionId) as RawChunk[]
    return rows.map(toChunk)
  }

  function fullText(sessionId: number): string {
    // Espaço e não quebra de linha: cada trecho é uma fatia de fala contínua,
    // não um parágrafo. Quebrar linha entre eles inventaria estrutura que a
    // pessoa não ditou.
    return chunks(sessionId)
      .map((chunk) => chunk.text)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim()
  }

  function close(sessionId: number, durationMs: number): Session | null {
    const session = findById(sessionId)
    if (session === null || session.status !== 'open') return null

    db.prepare(
      "UPDATE sessions SET status = 'closed', duration_ms = ?, closed_at = datetime('now','localtime') WHERE id = ?"
    ).run(Math.max(0, durationMs), sessionId)
    return findById(sessionId)
  }

  function discard(sessionId: number): boolean {
    const info = db
      .prepare(
        `UPDATE sessions SET status = 'discarded', closed_at = datetime('now','localtime')
         WHERE id = ? AND status = 'open' AND ${ALIVE}`
      )
      .run(sessionId)
    return (info.changes ?? 0) > 0
  }

  function rename(sessionId: number, title: string): boolean {
    const info = db
      .prepare(`UPDATE sessions SET title = ? WHERE id = ? AND ${ALIVE}`)
      .run(title.trim() || null, sessionId)
    return (info.changes ?? 0) > 0
  }

  function list(query: SessionQuery = {}): Page<Session> {
    const bounds = resolvePage(query)
    const conditions = [ALIVE]
    const params: unknown[] = []
    if (query.status !== undefined) { conditions.push('status = ?'); params.push(query.status) }

    const where = conditions.join(' AND ')
    const total = Number(
      (db.prepare(`SELECT count(*) AS n FROM sessions WHERE ${where}`).get(...params) as { n: number }).n
    )
    const rows = db
      .prepare(`SELECT * FROM sessions WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`)
      .all(...params, bounds.limit, bounds.offset) as RawSession[]

    return buildPage(rows.map(toSession), total, bounds)
  }

  function remove(sessionId: number): boolean {
    const info = db
      .prepare(`UPDATE sessions SET deleted_at = datetime('now','localtime') WHERE id = ? AND ${ALIVE}`)
      .run(sessionId)
    return (info.changes ?? 0) > 0
  }

  return { open, findById, openSessions, appendChunk, chunks, fullText, close, discard, rename, list, remove }
}
