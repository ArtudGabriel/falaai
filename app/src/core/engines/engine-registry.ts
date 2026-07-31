// Registro de motores de transcrição.
//
// O sistema antigo tinha DOIS motores costurados no if/else do processo main:
// local e Gemini. Somar um terceiro significava mexer no roteamento de áudio, na
// tela de configurações e no fallback — três arquivos diferentes.
//
// Aqui um motor é um objeto de DEFINIÇÃO que se registra. A tela renderiza a
// partir de `fields`, o roteador de áudio decide o caminho a partir de `mode`, e
// a etiqueta de privacidade sai de `leavesMachine`. Nada disso precisa conhecer
// o motor pelo nome.
//
// A validação roda no REGISTRO, não no ditado. Uma definição malformada tem que
// explodir subindo o app, com o nome do campo errado — não no meio de uma fala,
// virando "falha na transcrição" para o usuário.

import type { QuotaPolicy } from './quota'

export type EngineMode =
  | 'batch' //     recebe o áudio inteiro no fim e devolve o texto
  | 'streaming' // recebe PCM enquanto o usuário fala e devolve texto ao vivo

export type FieldKind = 'text' | 'secret' | 'choice'

export interface EngineField {
  readonly key: string
  readonly label: string
  readonly kind: FieldKind
  readonly required?: boolean
  /** Obrigatório quando `kind === 'choice'`. */
  readonly choices?: readonly (readonly [value: string, label: string])[]
  readonly help?: string
}

export interface TranscribeContext {
  readonly language: string
  /** Prompt de viés montado a partir do vocabulário do usuário. */
  readonly prompt: string
}

export interface TranscriptionResult {
  readonly text: string
  readonly engineId: string
}

export interface BatchEngine {
  readonly mode: 'batch'
  transcribe(audio: Uint8Array, context: TranscribeContext): Promise<TranscriptionResult>
  dispose?(): Promise<void>
}

export interface StreamingEngine {
  readonly mode: 'streaming'
  open(context: TranscribeContext): Promise<void>
  /** Chamado ~4x por segundo enquanto o usuário fala. Não pode bloquear. */
  push(pcm16: Int16Array): void
  close(): Promise<TranscriptionResult>
  dispose?(): Promise<void>
}

export type EngineInstance = BatchEngine | StreamingEngine

/** Valores dos `fields` que o usuário preencheu, por `key`. */
export type EngineConfig = Readonly<Record<string, string>>

export interface EngineDefinition {
  /** Identificador estável, usado em banco e config. */
  readonly id: string
  readonly name: string
  /** Uma frase: o que o usuário ganha escolhendo este motor. */
  readonly description: string
  readonly mode: EngineMode
  /**
   * O áudio trafega para fora do computador.
   *
   * Obrigatório, sem default proposital: um motor que esquece de declarar isso
   * não pode silenciosamente passar por local. A etiqueta de privacidade da UI
   * sai deste campo, e o default errado é uma mentira na tela.
   */
  readonly leavesMachine: boolean
  readonly fields?: readonly EngineField[]
  readonly quota?: QuotaPolicy
  /** Id do motor a tentar quando este falhar. */
  readonly fallback?: string
  create(config: EngineConfig): EngineInstance
}

/** O que a tela precisa para desenhar as opções, sem conhecer motor pelo nome. */
export interface EngineDisplay {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly mode: EngineMode
  readonly leavesMachine: boolean
  readonly quota: QuotaPolicy | null
  readonly fields: EngineField[]
  readonly needsSetup: boolean
  readonly ready: boolean
}

const MODES: ReadonlySet<string> = new Set<EngineMode>(['batch', 'streaming'])
const FIELD_KINDS: ReadonlySet<string> = new Set<FieldKind>(['text', 'secret', 'choice'])
const PERIODS: ReadonlySet<string> = new Set(['day', 'month'])

/**
 * Confere uma definição. Devolve a lista de problemas — vazia quando está boa.
 *
 * Separado de `register` para o teste poder exercitar a validação sem sujar um
 * registro.
 */
export function validateEngineDefinition(definition: Partial<EngineDefinition> | null): string[] {
  const problems: string[] = []
  if (definition == null || typeof definition !== 'object') return ['definição precisa ser um objeto']

  if (typeof definition.id !== 'string' || definition.id === '') {
    problems.push('id: obrigatório, string')
  } else if (!/^[a-z][a-z0-9-]*$/.test(definition.id)) {
    problems.push(`id: "${definition.id}" deve ser minúsculo, sem espaço (a-z, 0-9, hífen)`)
  }

  if (!definition.name) problems.push('name: obrigatório')
  if (!definition.description) {
    problems.push('description: obrigatória — é o que a tela de configurações mostra')
  }
  if (!MODES.has(definition.mode as string)) {
    problems.push(`mode: deve ser 'batch' ou 'streaming' (veio ${JSON.stringify(definition.mode)})`)
  }
  if (typeof definition.leavesMachine !== 'boolean') {
    problems.push('leavesMachine: obrigatório (booleano) — decide o aviso de privacidade na tela')
  }
  if (typeof definition.create !== 'function') {
    problems.push('create: obrigatório, função (config) => instância')
  }

  ;(definition.fields ?? []).forEach((field, index) => {
    const where = `fields[${index}]`
    if (!field?.key) problems.push(`${where}.key: obrigatória`)
    if (!field?.label) problems.push(`${where}.label: obrigatório`)
    if (!FIELD_KINDS.has(field?.kind as string)) {
      problems.push(`${where}.kind: deve ser 'text', 'secret' ou 'choice'`)
    }
    if (field?.kind === 'choice' && !Array.isArray(field?.choices)) {
      problems.push(`${where}.choices: obrigatório para kind 'choice'`)
    }
  })

  const quota = definition.quota
  if (quota !== undefined) {
    if (!Number.isFinite(quota.limit) || quota.limit <= 0) problems.push('quota.limit: número positivo')
    if (!PERIODS.has(quota.period)) problems.push("quota.period: 'day' ou 'month'")
  }

  if (definition.fallback !== undefined && definition.fallback === definition.id) {
    problems.push('fallback: um motor não pode cair em si mesmo')
  }

  return problems
}

export interface EngineRegistry {
  register(definition: EngineDefinition): string
  get(id: string): EngineDefinition
  ids(): string[]
  fallbackChain(id: string): string[]
  validateFallbacks(): string[]
  toDisplayList(configured?: ReadonlySet<string>): EngineDisplay[]
}

export function createEngineRegistry(): EngineRegistry {
  const engines = new Map<string, EngineDefinition>()

  function register(definition: EngineDefinition): string {
    const problems = validateEngineDefinition(definition)
    if (problems.length > 0) {
      throw new Error(
        `motor "${definition?.id ?? '(sem id)'}" inválido:\n  - ${problems.join('\n  - ')}`
      )
    }
    if (engines.has(definition.id)) throw new Error(`motor "${definition.id}" já registrado`)
    engines.set(definition.id, definition)
    return definition.id
  }

  function get(id: string): EngineDefinition {
    const engine = engines.get(id)
    if (!engine) {
      const known = [...engines.keys()].join(', ') || '(nenhum)'
      throw new Error(`motor "${id}" não registrado. Disponíveis: ${known}`)
    }
    return engine
  }

  /**
   * Confere a cadeia de fallback DEPOIS de todos registrarem.
   *
   * Não dá para validar no registro: o motor A pode declarar fallback para B
   * legitimamente antes de B existir. Detecta alvo inexistente e ciclo — A->B->A
   * travaria o ditado num laço.
   */
  function validateFallbacks(): string[] {
    const problems: string[] = []
    for (const engine of engines.values()) {
      const target = engine.fallback
      if (target === undefined) continue
      if (!engines.has(target)) {
        problems.push(`motor "${engine.id}": fallback "${target}" não está registrado`)
        continue
      }
      const seen = new Set<string>([engine.id])
      let current: string | undefined = target
      while (current !== undefined) {
        if (seen.has(current)) {
          problems.push(`ciclo de fallback: ${[...seen, current].join(' -> ')}`)
          break
        }
        seen.add(current)
        current = engines.get(current)?.fallback
      }
    }
    return problems
  }

  /** O primeiro é o escolhido; os seguintes são a rede de segurança. */
  function fallbackChain(id: string): string[] {
    const order: string[] = []
    let current: string | undefined = id
    while (current !== undefined && !order.includes(current)) {
      order.push(current)
      current = engines.get(current)?.fallback
    }
    return order
  }

  function toDisplayList(configured: ReadonlySet<string> = new Set()): EngineDisplay[] {
    return [...engines.values()].map((engine) => {
      const fields = engine.fields ?? []
      const hasRequired = fields.some((field) => field.required === true)
      return {
        id: engine.id,
        name: engine.name,
        description: engine.description,
        mode: engine.mode,
        leavesMachine: engine.leavesMachine,
        quota: engine.quota ?? null,
        fields: fields.map((field) => ({ ...field })),
        needsSetup: hasRequired && !configured.has(engine.id),
        ready: !hasRequired || configured.has(engine.id)
      }
    })
  }

  return { register, get, ids: () => [...engines.keys()], fallbackChain, validateFallbacks, toDisplayList }
}
