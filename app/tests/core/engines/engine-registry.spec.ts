import { describe, expect, it } from 'vitest'
import {
  createEngineRegistry,
  validateEngineDefinition,
  type EngineDefinition,
  type EngineInstance
} from '../../../src/core/engines/engine-registry'

const noopInstance: EngineInstance = {
  mode: 'batch',
  transcribe: async () => ({ text: '', engineId: 'stub' })
}

function definition(overrides: Partial<EngineDefinition> = {}): EngineDefinition {
  return {
    id: 'stub',
    name: 'Stub',
    description: 'motor de teste',
    mode: 'batch',
    leavesMachine: false,
    create: () => noopInstance,
    ...overrides
  }
}

describe('validateEngineDefinition', () => {
  it('definição completa não tem problema', () => {
    expect(validateEngineDefinition(definition())).toEqual([])
  })

  it.each([
    ['id com maiúscula/espaço', { id: 'Meu Motor' }, 'id:'],
    ['mode inválido', { mode: 'turbo' as never }, 'mode:'],
    ['fallback para si mesmo', { fallback: 'stub' }, 'fallback:']
  ])('recusa %s', (_label, overrides, prefix) => {
    const problems = validateEngineDefinition(definition(overrides))
    expect(problems.some((p) => p.startsWith(prefix))).toBe(true)
  })

  it('leavesMachine ausente é recusado — sem default', () => {
    // O default errado aqui vira mentira na etiqueta de privacidade da tela.
    const { leavesMachine: _omit, ...withoutFlag } = definition()
    const problems = validateEngineDefinition(withoutFlag)
    expect(problems.some((p) => p.startsWith('leavesMachine:'))).toBe(true)
  })

  it('campo choice sem choices é recusado', () => {
    const problems = validateEngineDefinition(
      definition({ fields: [{ key: 'a', label: 'A', kind: 'choice' }] })
    )
    expect(problems.some((p) => p.includes('choices'))).toBe(true)
  })

  it('quota com limite não positivo é recusada', () => {
    const problems = validateEngineDefinition(definition({ quota: { limit: 0, period: 'day' } }))
    expect(problems.some((p) => p.startsWith('quota.limit'))).toBe(true)
  })

  it('null não explode', () => {
    expect(validateEngineDefinition(null).length).toBeGreaterThan(0)
  })
})

describe('createEngineRegistry — registro', () => {
  function populated() {
    const registry = createEngineRegistry()
    registry.register(definition({ id: 'local' }))
    registry.register(
      definition({
        id: 'gemini',
        mode: 'streaming',
        leavesMachine: true,
        fallback: 'local',
        quota: { limit: 1500, period: 'day' },
        fields: [{ key: 'apiKey', label: 'Chave da API', kind: 'secret', required: true }]
      })
    )
    return registry
  }

  it('guarda na ordem de registro', () => {
    expect(populated().ids()).toEqual(['local', 'gemini'])
  })

  it('id repetido explode', () => {
    const registry = populated()
    expect(() => registry.register(definition({ id: 'local' }))).toThrow(/já registrado/)
  })

  it('definição inválida explode no REGISTRO, não no ditado', () => {
    const registry = createEngineRegistry()
    expect(() => registry.register(definition({ id: 'ruim', mode: 'z' as never }))).toThrow(/inválido/)
  })

  it('buscar id inexistente explode listando os disponíveis', () => {
    expect(() => populated().get('nada')).toThrow(/local, gemini/)
  })
})

describe('createEngineRegistry — fallback', () => {
  it('resolve a cadeia de tentativa', () => {
    const registry = createEngineRegistry()
    registry.register(definition({ id: 'local' }))
    registry.register(definition({ id: 'gemini', fallback: 'local' }))
    expect(registry.fallbackChain('gemini')).toEqual(['gemini', 'local'])
    expect(registry.fallbackChain('local')).toEqual(['local'])
    expect(registry.validateFallbacks()).toEqual([])
  })

  it('detecta ciclo — travaria o ditado num laço', () => {
    const registry = createEngineRegistry()
    registry.register(definition({ id: 'a', fallback: 'b' }))
    registry.register(definition({ id: 'b', fallback: 'a' }))
    expect(registry.validateFallbacks().some((p) => p.includes('ciclo'))).toBe(true)
  })

  it('detecta alvo inexistente', () => {
    const registry = createEngineRegistry()
    registry.register(definition({ id: 'a', fallback: 'fantasma' }))
    expect(registry.validateFallbacks().some((p) => p.includes('fantasma'))).toBe(true)
  })

  it('fallbackChain não entra em laço infinito mesmo com ciclo', () => {
    const registry = createEngineRegistry()
    registry.register(definition({ id: 'a', fallback: 'b' }))
    registry.register(definition({ id: 'b', fallback: 'a' }))
    expect(registry.fallbackChain('a')).toEqual(['a', 'b'])
  })
})

describe('createEngineRegistry — projeção para a tela', () => {
  function populated() {
    const registry = createEngineRegistry()
    registry.register(definition({ id: 'local' }))
    registry.register(
      definition({
        id: 'gemini',
        leavesMachine: true,
        fields: [{ key: 'apiKey', label: 'Chave da API', kind: 'secret', required: true }]
      })
    )
    return registry
  }

  it('motor sem campo obrigatório já está pronto', () => {
    const local = populated().toDisplayList().find((e) => e.id === 'local')
    expect(local?.ready).toBe(true)
    expect(local?.needsSetup).toBe(false)
  })

  it('motor com credencial pendente precisa de configuração', () => {
    const gemini = populated().toDisplayList().find((e) => e.id === 'gemini')
    expect(gemini?.needsSetup).toBe(true)
    expect(gemini?.ready).toBe(false)
  })

  it('com a credencial salva fica pronto', () => {
    const gemini = populated().toDisplayList(new Set(['gemini'])).find((e) => e.id === 'gemini')
    expect(gemini?.ready).toBe(true)
  })

  it('a etiqueta de privacidade vem do motor, não de heurística da tela', () => {
    expect(populated().toDisplayList().map((e) => [e.id, e.leavesMachine]))
      .toEqual([['local', false], ['gemini', true]])
  })

  it('devolve cópia dos campos — a tela não corrompe a definição', () => {
    const registry = populated()
    const first = registry.toDisplayList().find((e) => e.id === 'gemini')
    first?.fields.push({ key: 'injetado', label: 'x', kind: 'text' })
    const second = registry.toDisplayList().find((e) => e.id === 'gemini')
    expect(second?.fields).toHaveLength(1)
  })
})
