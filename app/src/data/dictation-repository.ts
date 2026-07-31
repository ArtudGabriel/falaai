// Histórico de ditados.
//
// `text` é o que foi entregue ao usuário; `rawText` é o que o motor devolveu
// antes do pipeline. Guardar os dois é o que permite investigar "o app comeu uma
// palavra" sem pedir para a pessoa repetir a fala — e é a única cópia do que ela
// disse, o que é a razão de a exclusão ser sempre lógica.

import { countWords, wordsPerMinute } from '../core/metrics'
import { toId, type SqlDatabase } from './database'
import { buildPage, resolvePage, type Page, type PageRequest } from './pagination'

export type DictationMode = 'dictation' | 'longform'

export interface Dictation {
  readonly id: number
  readonly text: string
  readonly rawText: string | null
  readonly engine: string | null
  readonly mode: DictationMode
  readonly targetApp: string | null
  readonly durationMs: number
  readonly wordCount: number
  readonly wpm: number
  readonly createdAt: string
}

export interface NewDictation {
  readonly text: string
  /** O que o motor devolveu antes do pipeline. */
  readonly rawText?: string
  readonly engine?: string
  readonly mode?: DictationMode
  /** Aplicativo que estava em foco quando o texto foi colado. */
  readonly targetApp?: string
  /** Tempo FALADO em ms — pausas já descontadas pela máquina de sessão. */
  readonly durationMs?: number
}

export interface HistoryQuery extends PageRequest {
  readonly search?: string
  readonly engine?: string
  readonly mode?: DictationMode
}

export interface HistoryStats {
  readonly total: number
  readonly words: number
  /** Média ponderada por tempo, não média das médias. */
  readonly averageWpm: number
}

interface RawRow {
  id: number
  text: string
  raw_text: string | null
  engine: string | null
  mode: string
  target_app: string | null
  duration_ms: number
  word_count: number
  wpm: number
  created_at: string
}

function toDictation(row: RawRow): Dictation {
  return {
    id: row.id,
    text: row.text,
    rawText: row.raw_text,
    engine: row.engine,
    mode: row.mode === 'longform' ? 'longform' : 'dictation',
    targetApp: row.target_app,
    durationMs: Number(row.duration_ms),
    wordCount: Number(row.word_count),
    wpm: Number(row.wpm),
    createdAt: row.created_at
  }
}

export interface DictationRepository {
  save(entry: NewDictation): Dictation
  findById(id: number): Dictation | null
  list(query?: HistoryQuery): Page<Dictation>
  latest(): Dictation | null
  remove(id: number): boolean
  /** Apaga TODO o histórico, logicamente. Usado pelo botão de limpar. */
  removeAll(): number
  stats(): HistoryStats
}

export function createDictationRepository(db: SqlDatabase): DictationRepository {
  const ALIVE = 'deleted_at IS NULL'

  function findById(id: number): Dictation | null {
    const row = db.prepare(`SELECT * FROM dictations WHERE id = ? AND ${ALIVE}`).get(id)
    return row ? toDictation(row as RawRow) : null
  }

  function save(entry: NewDictation): Dictation {
    const text = entry.text ?? ''
    const durationMs = Math.max(0, Number(entry.durationMs ?? 0))
    // Derivadas no momento da gravação, não recalculadas na leitura: o histórico
    // é um registro do que aconteceu, e mudar a fórmula depois não deve reescrever
    // a velocidade de ditados antigos.
    const wordCount = countWords(text)
    const wpm = wordsPerMinute(text, durationMs)

    const info = db
      .prepare(
        `INSERT INTO dictations (text, raw_text, engine, mode, target_app, duration_ms, word_count, wpm)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        text,
        entry.rawText ?? null,
        entry.engine ?? null,
        entry.mode ?? 'dictation',
        entry.targetApp ?? null,
        durationMs,
        wordCount,
        wpm
      )

    const saved = findById(toId(info.lastInsertRowid))
    // O INSERT acabou de rodar na mesma conexão; não existir aqui seria defeito
    // de driver, não caso de borda tratável.
    if (saved === null) throw new Error('o ditado não foi encontrado logo após ser gravado')
    return saved
  }

  function list(query: HistoryQuery = {}): Page<Dictation> {
    const bounds = resolvePage(query)
    const conditions = [ALIVE]
    const params: unknown[] = []

    const search = (query.search ?? '').trim()
    if (search !== '') {
      conditions.push('text LIKE ? COLLATE NOCASE')
      params.push(`%${search}%`)
    }
    if (query.engine !== undefined) { conditions.push('engine = ?'); params.push(query.engine) }
    if (query.mode !== undefined) { conditions.push('mode = ?'); params.push(query.mode) }

    const where = conditions.join(' AND ')
    const total = Number(
      (db.prepare(`SELECT count(*) AS n FROM dictations WHERE ${where}`).get(...params) as { n: number }).n
    )
    // Mais recente primeiro: é o que a tela mostra em cima, e é o que a pessoa
    // procura em 90% das vezes.
    const rows = db
      .prepare(`SELECT * FROM dictations WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`)
      .all(...params, bounds.limit, bounds.offset) as RawRow[]

    return buildPage(rows.map(toDictation), total, bounds)
  }

  function latest(): Dictation | null {
    const row = db
      .prepare(`SELECT * FROM dictations WHERE ${ALIVE} ORDER BY id DESC LIMIT 1`)
      .get()
    return row ? toDictation(row as RawRow) : null
  }

  function remove(id: number): boolean {
    const info = db
      .prepare(`UPDATE dictations SET deleted_at = datetime('now','localtime') WHERE id = ? AND ${ALIVE}`)
      .run(id)
    return (info.changes ?? 0) > 0
  }

  function removeAll(): number {
    const info = db
      .prepare(`UPDATE dictations SET deleted_at = datetime('now','localtime') WHERE ${ALIVE}`)
      .run()
    return info.changes ?? 0
  }

  function stats(): HistoryStats {
    // Média PONDERADA por tempo: somar as velocidades e dividir pela contagem
    // daria peso igual a um ditado de 2s e a um de 3min, e o número na tela não
    // seria a velocidade real de ninguém.
    const row = db
      .prepare(
        `SELECT count(*) AS total,
                coalesce(sum(word_count), 0) AS words,
                coalesce(sum(duration_ms), 0) AS millis
         FROM dictations WHERE ${ALIVE}`
      )
      .get() as { total: number; words: number; millis: number }

    const millis = Number(row.millis)
    const words = Number(row.words)
    const averageWpm = millis > 0 ? Math.round((words / (millis / 60_000)) * 10) / 10 : 0

    return { total: Number(row.total), words, averageWpm }
  }

  return { save, findById, list, latest, remove, removeAll, stats }
}
