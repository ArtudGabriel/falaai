// Atalhos de texto: a fala INTEIRA vira o conteúdo cadastrado.
//
// "meu email" -> "gabriel@exemplo.com". Não é busca dentro do texto: expandir no
// meio de uma frase transformaria qualquer menção casual ao gatilho num bloco
// colado no lugar errado. Quem decide isso é o `expandSnippet` do core; aqui só
// guardamos e entregamos no formato que ele consome.

import { fold } from '../core/text/folding'
import { isUniqueViolation, toId, type SqlDatabase } from './database'
import { buildPage, resolvePage, type Page, type PageRequest } from './pagination'
import type { Snippet } from '../core/text/pipeline'

const MAX_TRIGGER_LENGTH = 80
const MAX_CONTENT_LENGTH = 4000

export interface SnippetEntry {
  readonly id: number
  readonly trigger: string
  readonly content: string
  readonly createdAt: string
  readonly updatedAt: string
}

export interface NewSnippet {
  readonly trigger: string
  readonly content: string
}

export interface SnippetPatch {
  readonly trigger?: string
  readonly content?: string
}

export type SaveResult =
  | { readonly ok: true; readonly id: number }
  | { readonly ok: false; readonly reason: string }

export interface SnippetQuery extends PageRequest {
  readonly search?: string
}

interface RawRow {
  id: number
  trigger: string
  content: string
  created_at: string
  updated_at: string
}

function toEntry(row: RawRow): SnippetEntry {
  return {
    id: row.id,
    trigger: row.trigger,
    content: row.content,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

export type SnippetValidation =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string }

/**
 * Um gatilho ruim é pior que nenhum atalho: ele sequestra fala legítima e
 * substitui por um bloco de texto, sem desfazer. Por isso a recusa acontece no
 * cadastro, onde dá para explicar o porquê.
 */
export function validateSnippet(entry: Partial<NewSnippet>): SnippetValidation {
  const trigger = (entry.trigger ?? '').trim()
  const content = entry.content ?? ''

  if (trigger === '') return { ok: false, reason: 'O gatilho não pode ficar vazio.' }
  if (trigger.length < 3) {
    return { ok: false, reason: 'Gatilhos curtos demais disparam por acidente. Use pelo menos 3 letras.' }
  }
  if (trigger.length > MAX_TRIGGER_LENGTH) {
    return { ok: false, reason: `Gatilho longo demais (máximo ${MAX_TRIGGER_LENGTH} caracteres).` }
  }
  if (content.trim() === '') return { ok: false, reason: 'O conteúdo não pode ficar vazio.' }
  if (content.length > MAX_CONTENT_LENGTH) {
    return { ok: false, reason: `Conteúdo longo demais (máximo ${MAX_CONTENT_LENGTH} caracteres).` }
  }
  // Gatilho igual ao conteúdo não faz nada, e o usuário só descobriria testando.
  if (fold(trigger) === fold(content.trim())) {
    return { ok: false, reason: 'O gatilho e o conteúdo são iguais — esse atalho não faria nada.' }
  }
  return { ok: true }
}

export interface SnippetRepository {
  list(query?: SnippetQuery): Page<SnippetEntry>
  findById(id: number): SnippetEntry | null
  /** O que o pipeline de texto consome. */
  activeSnippets(): Snippet[]
  create(entry: NewSnippet): SaveResult
  update(id: number, patch: SnippetPatch): SaveResult
  remove(id: number): boolean
  count(): number
}

export function createSnippetRepository(db: SqlDatabase): SnippetRepository {
  const ALIVE = 'deleted_at IS NULL'

  function findById(id: number): SnippetEntry | null {
    const row = db.prepare(`SELECT * FROM snippets WHERE id = ? AND ${ALIVE}`).get(id)
    return row ? toEntry(row as RawRow) : null
  }

  function list(query: SnippetQuery = {}): Page<SnippetEntry> {
    const bounds = resolvePage(query)
    const conditions = [ALIVE]
    const params: unknown[] = []

    const search = (query.search ?? '').trim()
    if (search !== '') {
      conditions.push('(trigger LIKE ? COLLATE NOCASE OR content LIKE ? COLLATE NOCASE)')
      params.push(`%${search}%`, `%${search}%`)
    }

    const where = conditions.join(' AND ')
    const total = Number(
      (db.prepare(`SELECT count(*) AS n FROM snippets WHERE ${where}`).get(...params) as { n: number }).n
    )
    const rows = db
      .prepare(`SELECT * FROM snippets WHERE ${where} ORDER BY trigger COLLATE NOCASE LIMIT ? OFFSET ?`)
      .all(...params, bounds.limit, bounds.offset) as RawRow[]

    return buildPage(rows.map(toEntry), total, bounds)
  }

  function activeSnippets(): Snippet[] {
    // Sem paginação, mesmo motivo do vocabulário: um teto aqui faria os atalhos
    // do fim da lista pararem de funcionar em silêncio.
    const rows = db
      .prepare(`SELECT trigger, content FROM snippets WHERE ${ALIVE} ORDER BY id`)
      .all() as Array<Pick<RawRow, 'trigger' | 'content'>>
    return rows.map((row) => ({ trigger: row.trigger, content: row.content }))
  }

  function create(entry: NewSnippet): SaveResult {
    const validation = validateSnippet(entry)
    if (!validation.ok) return { ok: false, reason: validation.reason }

    try {
      const info = db
        .prepare('INSERT INTO snippets (trigger, content) VALUES (?, ?)')
        .run(entry.trigger.trim(), entry.content)
      return { ok: true, id: toId(info.lastInsertRowid) }
    } catch (error) {
      if (isUniqueViolation(error)) {
        return { ok: false, reason: `Já existe um atalho para "${entry.trigger.trim()}".` }
      }
      throw error
    }
  }

  function update(id: number, patch: SnippetPatch): SaveResult {
    const current = findById(id)
    if (current === null) return { ok: false, reason: 'Esse atalho não existe mais.' }

    const merged = {
      trigger: patch.trigger ?? current.trigger,
      content: patch.content ?? current.content
    }
    const validation = validateSnippet(merged)
    if (!validation.ok) return { ok: false, reason: validation.reason }

    try {
      db.prepare('UPDATE snippets SET trigger = ?, content = ? WHERE id = ?')
        .run(merged.trigger.trim(), merged.content, id)
      return { ok: true, id }
    } catch (error) {
      if (isUniqueViolation(error)) {
        return { ok: false, reason: `Já existe um atalho para "${merged.trigger.trim()}".` }
      }
      throw error
    }
  }

  function remove(id: number): boolean {
    const info = db
      .prepare(`UPDATE snippets SET deleted_at = datetime('now','localtime') WHERE id = ? AND ${ALIVE}`)
      .run(id)
    return (info.changes ?? 0) > 0
  }

  function count(): number {
    const row = db.prepare(`SELECT count(*) AS n FROM snippets WHERE ${ALIVE}`).get() as { n: number }
    return Number(row.n)
  }

  return { list, findById, activeSnippets, create, update, remove, count }
}
