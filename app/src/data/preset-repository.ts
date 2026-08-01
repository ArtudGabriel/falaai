import type { SqlDatabase } from './database'

// Os presets de estruturação e os resumos que eles produzem.
//
// Ficam no mesmo arquivo porque são um par: o preset é o pedido, o resumo é a
// resposta. Separá-los em dois módulos criaria dois lugares para procurar a mesma
// funcionalidade.

export interface Preset {
  readonly id: number
  readonly name: string
  readonly instructions: string
  /** Veio de fábrica. Pode ser editado; a marca serve para oferecer "restaurar". */
  readonly builtin: boolean
  readonly createdAt: string
}

export interface NewPreset {
  readonly name: string
  readonly instructions: string
}

export interface Summary {
  readonly sessionId: number
  /**
   * O NOME do preset, copiado no momento em que o resumo foi feito.
   *
   * Não é chave estrangeira: apagar ou renomear um preset não pode invalidar o
   * texto que ele já produziu. O resumo é registro do que aconteceu.
   */
  readonly presetName: string
  readonly text: string
  readonly createdAt: string
}

export type SaveResult =
  | { readonly ok: true; readonly preset: Preset }
  | { readonly ok: false; readonly reason: string }

export interface PresetRepository {
  list(): Preset[]
  findById(id: number): Preset | null
  create(input: NewPreset): SaveResult
  update(id: number, input: NewPreset): SaveResult
  remove(id: number): boolean

  saveSummary(sessionId: number, presetName: string, text: string): Summary | null
  summaryFor(sessionId: number): Summary | null
  removeSummary(sessionId: number): boolean
}

interface RawPreset {
  id: number
  name: string
  instructions: string
  builtin: number
  created_at: string
}

interface RawSummary {
  session_id: number
  preset_name: string
  text: string
  created_at: string
}

function toPreset(row: RawPreset): Preset {
  return {
    id: row.id,
    name: row.name,
    instructions: row.instructions,
    builtin: row.builtin === 1,
    createdAt: row.created_at
  }
}

/** Limite generoso: instrução é texto que a pessoa escreve, não campo de formulário. */
const MAX_INSTRUCTIONS = 4000
const MAX_NAME = 80

export function createPresetRepository(db: SqlDatabase): PresetRepository {
  const ALIVE = 'deleted_at IS NULL'

  function findById(id: number): Preset | null {
    const row = db.prepare(`SELECT * FROM presets WHERE id = ? AND ${ALIVE}`).get(id)
    return row ? toPreset(row as RawPreset) : null
  }

  function validar(input: NewPreset): string | null {
    const nome = input.name.trim()
    const instrucoes = input.instructions.trim()

    if (nome === '') return 'o preset precisa de um nome'
    if (nome.length > MAX_NAME) return `o nome passa de ${MAX_NAME} caracteres`
    // Um preset sem instrução é um rótulo que não muda nada no resultado — e
    // quem o escolhesse acharia que escolheu algo.
    if (instrucoes === '') return 'o preset precisa dizer o que a IA deve produzir'
    if (instrucoes.length > MAX_INSTRUCTIONS) {
      return `as instruções passam de ${MAX_INSTRUCTIONS} caracteres`
    }
    return null
  }

  return {
    list: () => (db
      .prepare(`SELECT * FROM presets WHERE ${ALIVE} ORDER BY builtin DESC, id`)
      .all() as RawPreset[]).map(toPreset),

    findById,

    create: (input) => {
      const problema = validar(input)
      if (problema !== null) return { ok: false, reason: problema }

      const info = db
        .prepare('INSERT INTO presets (name, instructions, builtin) VALUES (?, ?, 0)')
        .run(input.name.trim(), input.instructions.trim())

      const criado = findById(Number(info.lastInsertRowid))
      return criado === null
        ? { ok: false, reason: 'não consegui gravar o preset' }
        : { ok: true, preset: criado }
    },

    update: (id, input) => {
      const problema = validar(input)
      if (problema !== null) return { ok: false, reason: problema }
      if (findById(id) === null) return { ok: false, reason: 'este preset não existe mais' }

      // `builtin` NÃO é alterado: editar um preset de fábrica o mantém marcado
      // como tal, e é isso que permite oferecer "voltar ao original".
      db.prepare('UPDATE presets SET name = ?, instructions = ? WHERE id = ?')
        .run(input.name.trim(), input.instructions.trim(), id)

      const salvo = findById(id)
      return salvo === null
        ? { ok: false, reason: 'não consegui gravar o preset' }
        : { ok: true, preset: salvo }
    },

    remove: (id) => {
      const info = db
        .prepare(`UPDATE presets SET deleted_at = datetime('now','localtime') WHERE id = ? AND ${ALIVE}`)
        .run(id)
      return Number(info.changes) > 0
    },

    saveSummary: (sessionId, presetName, text) => {
      const limpo = text.trim()
      if (limpo === '') return null

      // Refazer SUBSTITUI. Guardar histórico de tentativas seria acumular texto
      // de máquina que ninguém relê.
      db.prepare(`
        INSERT INTO summaries (session_id, preset_name, text) VALUES (?, ?, ?)
        ON CONFLICT(session_id) DO UPDATE SET
          preset_name = excluded.preset_name,
          text = excluded.text,
          deleted_at = NULL
      `).run(sessionId, presetName, limpo)

      const row = db
        .prepare(`SELECT * FROM summaries WHERE session_id = ? AND ${ALIVE}`)
        .get(sessionId) as RawSummary | undefined

      return row === undefined
        ? null
        : { sessionId: row.session_id, presetName: row.preset_name, text: row.text, createdAt: row.created_at }
    },

    summaryFor: (sessionId) => {
      const row = db
        .prepare(`SELECT * FROM summaries WHERE session_id = ? AND ${ALIVE}`)
        .get(sessionId) as RawSummary | undefined
      return row === undefined
        ? null
        : { sessionId: row.session_id, presetName: row.preset_name, text: row.text, createdAt: row.created_at }
    },

    removeSummary: (sessionId) => {
      const info = db
        .prepare(`UPDATE summaries SET deleted_at = datetime('now','localtime') WHERE session_id = ? AND ${ALIVE}`)
        .run(sessionId)
      return Number(info.changes) > 0
    }
  }
}
