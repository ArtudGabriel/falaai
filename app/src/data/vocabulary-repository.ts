// Persistência do vocabulário do usuário.
//
// Este é o repositório que alimenta os DOIS pontos onde o vocabulário age: o
// prompt de viés do motor local e a correção do texto transcrito. Por isso
// `activeTerms()` existe separado de `list()` — a tela quer tudo, paginado e
// com os desativados à vista; o pipeline quer só o que está valendo agora, sem
// paginação, no formato que ele consome.

import {
  fromBoolean,
  isUniqueViolation,
  toBoolean,
  toId,
  type SqlDatabase
} from './database'
import { buildPage, resolvePage, type Page, type PageRequest } from './pagination'
import { validateTerm, type VocabularyTerm } from '../core/text/vocabulary'

export type TermSource = 'user' | 'pack'

export interface VocabularyEntry {
  readonly id: number
  readonly term: string
  readonly replacement: string | null
  readonly caseSensitive: boolean
  readonly source: TermSource
  readonly pack: string | null
  readonly enabled: boolean
  readonly createdAt: string
  readonly updatedAt: string
}

export interface NewTerm {
  readonly term: string
  readonly replacement?: string
  readonly caseSensitive?: boolean
  readonly source?: TermSource
  readonly pack?: string
}

export interface TermPatch {
  readonly term?: string
  readonly replacement?: string
  readonly caseSensitive?: boolean
  readonly enabled?: boolean
}

export type SaveResult =
  | { readonly ok: true; readonly id: number }
  | { readonly ok: false; readonly reason: string }

export interface ListQuery extends PageRequest {
  /** Filtra por termo ou substituto, ignorando caixa. */
  readonly search?: string
  /** `false` esconde os desativados. Padrão: mostra todos. */
  readonly includeDisabled?: boolean
}

interface RawRow {
  id: number
  term: string
  replacement: string | null
  case_sensitive: number
  source: string
  pack: string | null
  enabled: number
  created_at: string
  updated_at: string
}

function toEntry(row: RawRow): VocabularyEntry {
  return {
    id: row.id,
    term: row.term,
    replacement: row.replacement,
    caseSensitive: toBoolean(row.case_sensitive),
    source: row.source === 'pack' ? 'pack' : 'user',
    pack: row.pack,
    enabled: toBoolean(row.enabled),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

export interface VocabularyRepository {
  list(query?: ListQuery): Page<VocabularyEntry>
  findById(id: number): VocabularyEntry | null
  /** O que o pipeline de texto consome. Só o que está valendo agora. */
  activeTerms(): VocabularyTerm[]
  create(entry: NewTerm): SaveResult
  update(id: number, patch: TermPatch): SaveResult
  /** Exclusão lógica: `deleted_at`. O índice único ignora apagados, então dá para recadastrar. */
  remove(id: number): boolean
  restore(id: number): boolean
  count(): number
}

export function createVocabularyRepository(db: SqlDatabase): VocabularyRepository {
  // Toda leitura filtra deleted_at IS NULL. É a regra de soft delete, e deixá-la
  // fora de uma única query já basta para o usuário ver um termo que apagou.
  const ALIVE = 'deleted_at IS NULL'

  function findById(id: number): VocabularyEntry | null {
    const row = db.prepare(`SELECT * FROM vocabulary WHERE id = ? AND ${ALIVE}`).get(id)
    return row ? toEntry(row as RawRow) : null
  }

  function list(query: ListQuery = {}): Page<VocabularyEntry> {
    const bounds = resolvePage(query)
    const search = (query.search ?? '').trim()
    const conditions = [ALIVE]
    const params: unknown[] = []

    if (search !== '') {
      conditions.push('(term LIKE ? COLLATE NOCASE OR replacement LIKE ? COLLATE NOCASE)')
      params.push(`%${search}%`, `%${search}%`)
    }
    if (query.includeDisabled === false) conditions.push('enabled = 1')

    const where = conditions.join(' AND ')
    const total = Number(
      (db.prepare(`SELECT count(*) AS n FROM vocabulary WHERE ${where}`).get(...params) as { n: number }).n
    )
    const rows = db
      .prepare(`SELECT * FROM vocabulary WHERE ${where} ORDER BY term COLLATE NOCASE LIMIT ? OFFSET ?`)
      .all(...params, bounds.limit, bounds.offset) as RawRow[]

    return buildPage(rows.map(toEntry), total, bounds)
  }

  function activeTerms(): VocabularyTerm[] {
    // Sem paginação de propósito: o pipeline precisa de TODOS os termos válidos
    // a cada ditado. Um teto aqui silenciosamente pararia de corrigir os termos
    // do fim da lista, e o usuário não teria como perceber.
    const rows = db
      .prepare(`SELECT term, replacement, case_sensitive FROM vocabulary WHERE ${ALIVE} AND enabled = 1 ORDER BY id`)
      .all() as Array<Pick<RawRow, 'term' | 'replacement' | 'case_sensitive'>>

    return rows.map((row) => {
      const replacement = row.replacement ?? ''
      const base = { term: row.term, caseSensitive: toBoolean(row.case_sensitive) }
      // `exactOptionalPropertyTypes`: omitir a chave é diferente de passá-la como
      // undefined, e o tipo do core declara `replacement?: string`.
      return replacement === '' ? base : { ...base, replacement }
    })
  }

  function create(entry: NewTerm): SaveResult {
    const validation = validateTerm(entry)
    if (!validation.ok) return { ok: false, reason: validation.reason }

    try {
      const info = db
        .prepare(
          'INSERT INTO vocabulary (term, replacement, case_sensitive, source, pack) VALUES (?, ?, ?, ?, ?)'
        )
        .run(
          entry.term.trim(),
          (entry.replacement ?? '').trim() || null,
          fromBoolean(entry.caseSensitive ?? false),
          entry.source ?? 'user',
          entry.pack ?? null
        )
      return { ok: true, id: toId(info.lastInsertRowid) }
    } catch (error) {
      // O índice único é a garantia real contra duplicata; a validação acima não
      // consulta o banco. Traduzir aqui evita vazar "SQLITE_CONSTRAINT" pra tela.
      if (isUniqueViolation(error)) {
        return { ok: false, reason: `"${entry.term.trim()}" já está cadastrado.` }
      }
      throw error
    }
  }

  function update(id: number, patch: TermPatch): SaveResult {
    const current = findById(id)
    if (current === null) return { ok: false, reason: 'Esse termo não existe mais.' }

    const merged = {
      term: patch.term ?? current.term,
      replacement: patch.replacement ?? current.replacement ?? '',
      caseSensitive: patch.caseSensitive ?? current.caseSensitive,
      enabled: patch.enabled ?? current.enabled
    }

    const validation = validateTerm(merged)
    if (!validation.ok) return { ok: false, reason: validation.reason }

    try {
      db.prepare(
        'UPDATE vocabulary SET term = ?, replacement = ?, case_sensitive = ?, enabled = ? WHERE id = ?'
      ).run(
        merged.term.trim(),
        merged.replacement.trim() || null,
        fromBoolean(merged.caseSensitive),
        fromBoolean(merged.enabled),
        id
      )
      return { ok: true, id }
    } catch (error) {
      if (isUniqueViolation(error)) {
        return { ok: false, reason: `"${merged.term.trim()}" já está cadastrado.` }
      }
      throw error
    }
  }

  function remove(id: number): boolean {
    const info = db
      .prepare(`UPDATE vocabulary SET deleted_at = datetime('now','localtime') WHERE id = ? AND ${ALIVE}`)
      .run(id)
    return (info.changes ?? 0) > 0
  }

  function restore(id: number): boolean {
    const info = db
      .prepare('UPDATE vocabulary SET deleted_at = NULL WHERE id = ? AND deleted_at IS NOT NULL')
      .run(id)
    return (info.changes ?? 0) > 0
  }

  function count(): number {
    const row = db.prepare(`SELECT count(*) AS n FROM vocabulary WHERE ${ALIVE}`).get() as { n: number }
    return Number(row.n)
  }

  return { list, findById, activeTerms, create, update, remove, restore, count }
}
