import { describe, expect, it, vi } from 'vitest'
import {
  createTranscriptionService,
  type TranscriptionPorts,
  type TranscriptionRequest
} from '../../../src/core/engines/transcription-service'
import {
  createEngineRegistry,
  type EngineDefinition,
  type EngineInstance
} from '../../../src/core/engines/engine-registry'
import type { QuotaState } from '../../../src/core/engines/quota'
import type { VocabularyTerm } from '../../../src/core/text/vocabulary'
import type { Snippet } from '../../../src/core/text/pipeline'

const AUDIO = new Uint8Array([1, 2, 3])
const PEDIDO: TranscriptionRequest = { audio: AUDIO, durationMs: 3000 }

/** Motor em lote que devolve um texto fixo, ou explode. */
function fakeEngine(id: string, behaviour: { text?: string; fail?: string }): EngineDefinition {
  const instance: EngineInstance = {
    mode: 'batch',
    transcribe: async () => {
      if (behaviour.fail !== undefined) throw new Error(behaviour.fail)
      return { text: behaviour.text ?? '', engineId: id }
    }
  }
  return {
    id,
    name: id,
    description: 'motor de teste',
    mode: 'batch',
    leavesMachine: false,
    create: () => instance
  }
}

interface Cenario {
  readonly ports: TranscriptionPorts
  readonly saved: Array<Record<string, unknown>>
  readonly used: string[]
  quotas: Record<string, QuotaState | null>
  configs: Record<string, Record<string, string>>
  selected: string
  vocabulary: VocabularyTerm[]
  snippets: Snippet[]
  voiceCommands: boolean
}

function montar(definitions: EngineDefinition[], selecionado?: string): Cenario {
  const registry = createEngineRegistry()
  for (const definition of definitions) registry.register(definition)

  const saved: Array<Record<string, unknown>> = []
  const used: string[] = []

  // O objeto devolvido é o MESMO que os ports leem, não uma cópia. Com
  // `{ ...cenario, ports }`, reatribuir um primitivo no teste (`c.voiceCommands
  // = false`) mutava a cópia e os ports continuavam lendo o valor antigo — os
  // arrays funcionavam por compartilharem referência, o que escondia o defeito.
  const cenario: Cenario = {
    saved,
    used,
    quotas: {},
    configs: {},
    selected: selecionado ?? definitions[0]?.id ?? '',
    vocabulary: [],
    snippets: [],
    voiceCommands: true,
    ports: {
      registry,
      selectedEngineId: () => cenario.selected,
      configFor: (id) => cenario.configs[id] ?? {},
      quotaFor: (id) => cenario.quotas[id] ?? null,
      recordUsage: (id) => { used.push(id) },
      vocabulary: () => cenario.vocabulary,
      snippets: () => cenario.snippets,
      language: () => 'pt',
      voiceCommandsEnabled: () => cenario.voiceCommands,
      save: (entry) => { saved.push({ ...entry }) }
    }
  }

  return cenario
}

function quotaEsgotada(): QuotaState {
  return {
    used: 1500, limit: 1500, remaining: 0, percent: 100,
    exhausted: true, period: 'day', windowKey: '2026-07-28', rolledOver: false
  }
}

describe('caminho feliz', () => {
  it('transcreve com o motor escolhido e devolve o texto', async () => {
    const c = montar([fakeEngine('local', { text: 'bom dia pra você' })])
    const r = await createTranscriptionService(c.ports).transcribe(PEDIDO)

    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.text).toBe('Bom dia pra você')
      expect(r.engineId).toBe('local')
      expect(r.fellBackFrom).toEqual([])
    }
  })

  it('grava o ditado com o texto cru separado do entregue', async () => {
    const c = montar([fakeEngine('local', { text: 'usei supa base vírgula funcionou' })])
    c.vocabulary.push({ term: 'supa base', replacement: 'Supabase' })

    await createTranscriptionService(c.ports).transcribe({ ...PEDIDO, targetApp: 'Chrome' })

    expect(c.saved).toHaveLength(1)
    expect(c.saved[0]).toMatchObject({
      text: 'Usei Supabase, funcionou',
      rawText: 'usei supa base vírgula funcionou',
      engineId: 'local',
      mode: 'dictation',
      durationMs: 3000,
      targetApp: 'Chrome'
    })
  })

  it('conta o uso do motor que respondeu', async () => {
    const c = montar([fakeEngine('local', { text: 'oi' })])
    await createTranscriptionService(c.ports).transcribe(PEDIDO)
    expect(c.used).toEqual(['local'])
  })
})

describe('pipeline de texto é aplicado', () => {
  it('vocabulário corrige antes de entregar', async () => {
    const c = montar([fakeEngine('local', { text: 'subi no git hub' })])
    c.vocabulary.push({ term: 'git hub', replacement: 'GitHub' })
    const r = await createTranscriptionService(c.ports).transcribe(PEDIDO)
    if (r.ok) expect(r.text).toBe('Subi no GitHub')
  })

  it('atalho expande a fala inteira', async () => {
    const c = montar([fakeEngine('local', { text: 'meu email' })])
    c.snippets.push({ trigger: 'meu email', content: 'gabriel@exemplo.com' })
    const r = await createTranscriptionService(c.ports).transcribe(PEDIDO)
    if (r.ok) expect(r.text).toBe('gabriel@exemplo.com')
  })

  it('comandos de voz desligados deixam a palavra literal', async () => {
    const c = montar([fakeEngine('local', { text: 'oi vírgula tchau' })])
    c.voiceCommands = false
    const r = await createTranscriptionService(c.ports).transcribe(PEDIDO)
    if (r.ok) expect(r.text).toBe('Oi vírgula tchau')
  })

  it('o rastro do pipeline volta para diagnóstico', async () => {
    const c = montar([fakeEngine('local', { text: 'oi vírgula tchau' })])
    const r = await createTranscriptionService(c.ports).transcribe(PEDIDO)
    if (r.ok) expect(r.trace.map((entry) => entry.stage)).toContain('commands')
  })
})

describe('silêncio é sucesso, não falha', () => {
  it('texto vazio NÃO cai para o próximo motor', async () => {
    // A pessoa apertou o atalho e não falou. Tentar de novo com o motor lento
    // gastaria segundos transcrevendo o mesmo silêncio.
    const c = montar([
      { ...fakeEngine('local', { text: '' }), fallback: 'nuvem' },
      fakeEngine('nuvem', { text: 'não deveria chegar aqui' })
    ], 'local')

    const r = await createTranscriptionService(c.ports).transcribe(PEDIDO)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.text).toBe('')
      expect(r.engineId).toBe('local')
    }
  })

  it('ditado vazio não é gravado no histórico', async () => {
    const c = montar([fakeEngine('local', { text: '   ' })])
    await createTranscriptionService(c.ports).transcribe(PEDIDO)
    expect(c.saved).toEqual([])
  })

  it('mas a cota conta, porque o provedor cobrou a chamada', async () => {
    const c = montar([fakeEngine('local', { text: '' })])
    await createTranscriptionService(c.ports).transcribe(PEDIDO)
    expect(c.used).toEqual(['local'])
  })
})

describe('cadeia de fallback', () => {
  it('motor que explode cai para o próximo', async () => {
    const c = montar([
      { ...fakeEngine('nuvem', { fail: 'sem conexão' }), fallback: 'local' },
      fakeEngine('local', { text: 'salvou o ditado' })
    ], 'nuvem')

    const r = await createTranscriptionService(c.ports).transcribe(PEDIDO)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.engineId).toBe('local')
      expect(r.fellBackFrom).toEqual(['nuvem'])
    }
  })

  it('cota esgotada PULA o motor sem gastar áudio nele', async () => {
    const transcrever = vi.fn()
    const nuvem: EngineDefinition = {
      ...fakeEngine('nuvem', { text: 'nunca' }),
      fallback: 'local',
      quota: { limit: 1500, period: 'day' },
      create: () => ({ mode: 'batch', transcribe: transcrever })
    }
    const c = montar([nuvem, fakeEngine('local', { text: 'peguei eu' })], 'nuvem')
    c.quotas['nuvem'] = quotaEsgotada()

    const r = await createTranscriptionService(c.ports).transcribe(PEDIDO)
    expect(transcrever).not.toHaveBeenCalled()
    if (r.ok) expect(r.engineId).toBe('local')
  })

  it('credencial faltando pula o motor e explica o quê', async () => {
    const nuvem: EngineDefinition = {
      ...fakeEngine('nuvem', { text: 'nunca' }),
      fallback: 'local',
      fields: [{ key: 'apiKey', label: 'Chave da API', kind: 'secret', required: true }]
    }
    const c = montar([nuvem, fakeEngine('local', { text: 'peguei eu' })], 'nuvem')

    const servico = createTranscriptionService(c.ports)
    expect(servico.blockedReason('nuvem')).toContain('Chave da API')

    const r = await servico.transcribe(PEDIDO)
    if (r.ok) expect(r.engineId).toBe('local')
  })

  it('credencial preenchida deixa de bloquear', async () => {
    const nuvem: EngineDefinition = {
      ...fakeEngine('nuvem', { text: 'agora vai' }),
      fields: [{ key: 'apiKey', label: 'Chave da API', kind: 'secret', required: true }]
    }
    const c = montar([nuvem], 'nuvem')
    c.configs['nuvem'] = { apiKey: 'k-123' }

    const r = await createTranscriptionService(c.ports).transcribe(PEDIDO)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.engineId).toBe('nuvem')
  })

  it('todos falharem devolve o motivo de cada tentativa', async () => {
    const c = montar([
      { ...fakeEngine('a', { fail: 'timeout' }), fallback: 'b' },
      fakeEngine('b', { fail: 'binário ausente' })
    ], 'a')

    const r = await createTranscriptionService(c.ports).transcribe(PEDIDO)
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.attempts).toEqual([
        { engineId: 'a', reason: 'timeout' },
        { engineId: 'b', reason: 'binário ausente' }
      ])
      expect(r.reason).toContain('2 tentativas')
    }
  })

  it('falha de todos NÃO grava ditado nem conta cota', async () => {
    const c = montar([fakeEngine('a', { fail: 'caiu' })], 'a')
    await createTranscriptionService(c.ports).transcribe(PEDIDO)
    expect(c.saved).toEqual([])
    expect(c.used).toEqual([])
  })

  it('erro sem mensagem vira texto legível', async () => {
    const mudo: EngineDefinition = {
      ...fakeEngine('mudo', {}),
      create: () => ({ mode: 'batch', transcribe: async () => { throw new Error('') } })
    }
    const c = montar([mudo], 'mudo')
    const r = await createTranscriptionService(c.ports).transcribe(PEDIDO)
    if (!r.ok) expect(r.attempts[0]?.reason).toBe('falha sem mensagem')
  })
})

describe('modo longo', () => {
  it('o modo escolhido chega na gravação', async () => {
    const c = montar([fakeEngine('local', { text: 'a reunião começou' })])
    await createTranscriptionService(c.ports).transcribe({ ...PEDIDO, mode: 'longform' })
    expect(c.saved[0]).toMatchObject({ mode: 'longform' })
  })
})

describe('recursos do motor são liberados', () => {
  it('dispose roda mesmo quando a transcrição explode', async () => {
    const dispose = vi.fn()
    const vazando: EngineDefinition = {
      ...fakeEngine('vazando', {}),
      create: () => ({
        mode: 'batch',
        transcribe: async () => { throw new Error('caiu') },
        dispose
      })
    }
    const c = montar([vazando], 'vazando')
    await createTranscriptionService(c.ports).transcribe(PEDIDO)
    expect(dispose).toHaveBeenCalledOnce()
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Motores de streaming
//
// Nenhum teste exercitava este caminho, e foi por isso que o defeito abaixo
// sobreviveu: o serviço abria e fechava o motor SEM MANDAR O ÁUDIO. A
// transcrição voltava vazia, vazio conta como sucesso, e o ditado sumia sem erro
// e sem cair para o motor seguinte.

/** WAV PCM 16 mono mínimo, com as amostras pedidas. */
function wav(amostras: number[], sampleRate = 16000): Uint8Array {
  const dados = amostras.length * 2
  const buffer = new ArrayBuffer(44 + dados)
  const view = new DataView(buffer)
  const texto = (off: number, s: string): void => {
    for (let i = 0; i < s.length; i += 1) view.setUint8(off + i, s.charCodeAt(i))
  }
  texto(0, 'RIFF'); view.setUint32(4, 36 + dados, true); texto(8, 'WAVE')
  texto(12, 'fmt '); view.setUint32(16, 16, true)
  view.setUint16(20, 1, true); view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true); view.setUint16(34, 16, true)
  texto(36, 'data'); view.setUint32(40, dados, true)
  for (let i = 0; i < amostras.length; i += 1) view.setInt16(44 + i * 2, amostras[i] ?? 0, true)
  return new Uint8Array(buffer)
}

interface Espiao {
  readonly definition: EngineDefinition
  readonly recebidas: number[]
  readonly ordem: string[]
}

function fakeStreaming(id: string, texto: string, falha?: string): Espiao {
  const recebidas: number[] = []
  const ordem: string[] = []
  const definition: EngineDefinition = {
    id,
    name: id,
    description: 'motor de streaming de teste',
    mode: 'streaming',
    leavesMachine: true,
    create: () => ({
      mode: 'streaming',
      open: async () => { ordem.push('open') },
      push: (pcm) => {
        ordem.push('push')
        for (const amostra of pcm) recebidas.push(amostra)
      },
      close: async () => {
        ordem.push('close')
        if (falha !== undefined) throw new Error(falha)
        return { text: texto, engineId: id }
      },
      dispose: async () => { ordem.push('dispose') }
    })
  }
  return { definition, recebidas, ordem }
}

describe('motor de streaming pelo caminho de lote', () => {
  it('O ÁUDIO CHEGA AO MOTOR — era o que faltava', async () => {
    const espiao = fakeStreaming('remoto', 'bom dia')
    const c = montar([espiao.definition], 'remoto')

    const r = await createTranscriptionService(c.ports)
      .transcribe({ audio: wav([10, -20, 30, -40]), durationMs: 3000 })

    expect(espiao.recebidas).toEqual([10, -20, 30, -40])
    // Maiúscula porque o pipeline de pós-processamento capitaliza a frase — o
    // que interessa aqui é que o texto veio do motor, não a forma dele.
    expect(r.ok && r.text).toBe('Bom dia')
  })

  it('a ordem é abrir, mandar, fechar, soltar', async () => {
    const espiao = fakeStreaming('remoto', 'ok')
    const c = montar([espiao.definition], 'remoto')

    await createTranscriptionService(c.ports).transcribe({ audio: wav([1, 2]), durationMs: 1000 })

    expect(espiao.ordem[0]).toBe('open')
    expect(espiao.ordem.at(-1)).toBe('dispose')
    expect(espiao.ordem.indexOf('push')).toBeLessThan(espiao.ordem.indexOf('close'))
  })

  it('um ditado longo vai em vários quadros, sem perder amostra', async () => {
    // Um quadro só arriscaria o limite de tamanho de mensagem do WebSocket, que
    // devolve desconexão sem explicação.
    const amostras = Array.from({ length: 10_000 }, (_, i) => (i % 200) - 100)
    const espiao = fakeStreaming('remoto', 'longo')
    const c = montar([espiao.definition], 'remoto')

    await createTranscriptionService(c.ports).transcribe({ audio: wav(amostras), durationMs: 30_000 })

    expect(espiao.recebidas).toEqual(amostras)
    expect(espiao.ordem.filter((o) => o === 'push').length).toBeGreaterThan(1)
  })

  it('áudio que não é WAV vira FALHA, não silêncio', async () => {
    // Silêncio contaria como sucesso e o ditado sumiria sem cair para o próximo
    // motor. Uma falha explícita é o que aciona o fallback.
    const espiao = fakeStreaming('remoto', 'nunca chega')
    const c = montar([espiao.definition], 'remoto')

    const r = await createTranscriptionService(c.ports)
      .transcribe({ audio: new Uint8Array([1, 2, 3]), durationMs: 1000 })

    expect(r.ok).toBe(false)
    expect(!r.ok && r.attempts[0]?.reason).toContain('WAV')
  })

  it('silêncio de verdade continua sendo sucesso', async () => {
    const espiao = fakeStreaming('remoto', '')
    const c = montar([espiao.definition], 'remoto')

    const r = await createTranscriptionService(c.ports)
      .transcribe({ audio: wav([]), durationMs: 500 })

    expect(r.ok).toBe(true)
    expect(r.ok && r.text).toBe('')
  })
})
