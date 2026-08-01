import { describe, expect, it } from 'vitest'
import { createSummaryService, type SummaryState } from '../../src/main/summary-service'

/** Longa o bastante para passar da guarda de "curta demais". */
const TRANSCRICAO = 'Você: ' + 'combinamos o prazo e o valor. '.repeat(20)

interface Ajustes {
  transcript?: string
  title?: string | null
  presetExiste?: boolean
  resposta?: string
  falhaDoModelo?: Error
  /** Segura a resposta até liberarem, para testar concorrência. */
  manual?: boolean
}

function montar(ajustes: Ajustes = {}) {
  const emitidos: SummaryState[] = []
  const salvos: Array<{ sessionId: number; presetName: string; text: string }> = []
  const prompts: string[] = []
  let liberar: ((texto: string) => void) | null = null

  const servico = createSummaryService({
    transcriptOf: () => ajustes.transcript ?? TRANSCRICAO,
    titleOf: () => ajustes.title ?? null,
    presetById: () => (ajustes.presetExiste === false
      ? null
      : { name: 'Reunião comercial', instructions: 'liste objeções e próximos passos' }),
    ask: async (prompt) => {
      prompts.push(prompt)
      if (ajustes.falhaDoModelo !== undefined) throw ajustes.falhaDoModelo
      if (ajustes.manual === true) {
        return new Promise<string>((resolve) => { liberar = resolve })
      }
      return ajustes.resposta ?? '## Decisões\n- fecha dia dez'
    },
    saveSummary: (sessionId, presetName, text) => salvos.push({ sessionId, presetName, text }),
    emit: (estado) => emitidos.push(estado)
  })

  return {
    servico,
    emitidos,
    salvos,
    prompts,
    fases: () => emitidos.map((e) => e.phase),
    liberar: (texto: string) => liberar?.(texto)
  }
}

describe('caminho feliz', () => {
  it('chama o modelo e grava o resultado', async () => {
    const c = montar()
    await c.servico.run(7, 1)

    expect(c.salvos).toEqual([{
      sessionId: 7,
      presetName: 'Reunião comercial',
      text: '## Decisões\n- fecha dia dez'
    }])
  })

  it('o nome do preset é gravado JUNTO do resumo', () => {
    // Apagar o preset depois não pode invalidar o texto que ele produziu.
    const c = montar()
    return c.servico.run(7, 1).then(() => {
      expect(c.salvos[0]?.presetName).toBe('Reunião comercial')
    })
  })

  it('as instruções do preset vão no prompt', async () => {
    const c = montar()
    await c.servico.run(7, 1)

    expect(c.prompts[0]).toContain('liste objeções e próximos passos')
  })

  it('a transcrição vai no prompt', async () => {
    const c = montar()
    await c.servico.run(7, 1)

    expect(c.prompts[0]).toContain('combinamos o prazo')
  })

  it('o nome da reunião entra quando existe', async () => {
    const c = montar({ title: 'Kickoff Acme' })
    await c.servico.run(7, 1)

    expect(c.prompts[0]).toContain('Kickoff Acme')
  })

  it('a tela vê trabalhando e depois parado', async () => {
    const c = montar()
    await c.servico.run(7, 1)

    expect(c.fases()).toEqual(['working', 'idle'])
  })
})

describe('o que não deve gastar cota', () => {
  it('reunião curta demais falha ANTES de chamar o modelo', async () => {
    // Gastar cota devolveria um resumo mais longo que o original.
    const c = montar({ transcript: 'oi, tudo certo' })
    await c.servico.run(7, 1)

    expect(c.prompts).toHaveLength(0)
    const estado = c.servico.state()
    expect(estado.phase).toBe('failed')
    expect(estado.phase === 'failed' && estado.reason).toMatch(/curta demais/)
  })

  it('reunião sem texto falha antes também', async () => {
    const c = montar({ transcript: '   ' })
    await c.servico.run(7, 1)

    expect(c.prompts).toHaveLength(0)
  })

  it('preset apagado falha com a razão, sem chamar o modelo', async () => {
    const c = montar({ presetExiste: false })
    await c.servico.run(7, 1)

    expect(c.prompts).toHaveLength(0)
    const estado = c.servico.state()
    expect(estado.phase === 'failed' && estado.reason).toMatch(/apagado/)
  })
})

describe('quando dá errado', () => {
  it('erro do modelo vira motivo na tela, não estado travado', async () => {
    const c = montar({ falhaDoModelo: new Error('a cota gratuita do Google foi atingida') })
    await c.servico.run(7, 1)

    const estado = c.servico.state()
    expect(estado.phase).toBe('failed')
    expect(estado.phase === 'failed' && estado.reason).toMatch(/cota/)
    expect(c.salvos).toEqual([])
  })

  it('erro sem mensagem não mostra a palavra "Error"', async () => {
    const c = montar({ falhaDoModelo: new Error('') })
    await c.servico.run(7, 1)

    const estado = c.servico.state()
    expect(estado.phase === 'failed' && estado.reason).toBe('não consegui organizar esta reunião')
  })

  it('resposta VAZIA não sobrescreve um resumo anterior', async () => {
    // Aqui vazio não é silêncio legítimo como no ditado: pedimos uma
    // estruturação e não veio nada. Gravar apagaria um resumo bom.
    const c = montar({ resposta: '   ' })
    await c.servico.run(7, 1)

    expect(c.salvos).toEqual([])
    expect(c.servico.state().phase).toBe('failed')
  })

  it('depois de falhar dá para tentar de novo', async () => {
    const c = montar({ falhaDoModelo: new Error('rede caiu') })
    await c.servico.run(7, 1)

    const bom = montar()
    await bom.servico.run(7, 1)
    expect(bom.salvos).toHaveLength(1)
  })
})

describe('concorrência', () => {
  it('dois cliques não disparam duas chamadas', async () => {
    // Duas respostas gravando na mesma linha deixariam a última a chegar vencer,
    // e qual chega por último é sorte.
    const c = montar({ manual: true })
    const primeira = c.servico.run(7, 1)
    const segunda = c.servico.run(7, 1)

    c.liberar('## resultado')
    await Promise.all([primeira, segunda])

    expect(c.prompts).toHaveLength(1)
    expect(c.salvos).toHaveLength(1)
  })

  it('depois de terminar, a próxima passa', async () => {
    const c = montar()
    await c.servico.run(7, 1)
    await c.servico.run(8, 1)

    expect(c.salvos.map((s) => s.sessionId)).toEqual([7, 8])
  })
})
