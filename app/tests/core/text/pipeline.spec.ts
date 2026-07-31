import { describe, expect, it } from 'vitest'
import {
  applyListDirective,
  expandSnippet,
  normalizeSentenceCase,
  processTranscript,
  stripEngineNoise,
  type Snippet
} from '../../../src/core/text/pipeline'
import type { VocabularyTerm } from '../../../src/core/text/vocabulary'

describe('stripEngineNoise', () => {
  it.each([
    ['[BLANK_AUDIO] oi tudo bem', 'oi tudo bem'],
    ['bom dia ... tudo certo', 'bom dia tudo certo'],
    ['oi , tudo bem .', 'oi, tudo bem.'],
    ['oi,, tudo bem..', 'oi, tudo bem.']
  ])('limpa %j', (input, expected) => {
    expect(stripEngineNoise(input)).toBe(expected)
  })

  it('silêncio puro vira string vazia', () => {
    expect(stripEngineNoise('. … .')).toBe('')
    expect(stripEngineNoise('[BLANK_AUDIO]')).toBe('')
  })

  it('não confunde ".." de junção com reticências', () => {
    // Regressão: a regra de reticências comia o ponto final da frase.
    expect(stripEngineNoise('acabou..')).toBe('acabou.')
    expect(stripEngineNoise('pensando ... acabou')).toBe('pensando acabou')
  })
})

describe('normalizeSentenceCase', () => {
  it('capitaliza início e depois de cada fim de frase', () => {
    expect(normalizeSentenceCase('oi tudo bem. como vai? bem'))
      .toBe('Oi tudo bem. Como vai? Bem')
  })

  it('não mexe no meio da frase — preserva grafia do vocabulário', () => {
    expect(normalizeSentenceCase('rodei o n8n hoje')).toBe('Rodei o n8n hoje')
    expect(normalizeSentenceCase('comprei um iPhone')).toBe('Comprei um iPhone')
  })

  it('capitaliza depois de quebra de linha', () => {
    expect(normalizeSentenceCase('primeira\nsegunda')).toBe('Primeira\nSegunda')
  })
})

describe('applyListDirective', () => {
  it('"em tópicos" vira bullets', () => {
    expect(applyListDirective('em tópicos: comprar pão. lavar roupa. pagar conta'))
      .toBe('- Comprar pão\n- Lavar roupa\n- Pagar conta')
  })

  it('"lista numerada" vira números', () => {
    expect(applyListDirective('lista numerada: primeiro item. segundo item'))
      .toBe('1. Primeiro item\n2. Segundo item')
  })

  it('NÃO adivinha lista sem diretiva', () => {
    // A diferença deliberada do sistema antigo, que detectava ordinais sozinho.
    expect(applyListDirective('primeiro isso. segundo aquilo. terceiro aquilo')).toBeNull()
  })

  it('diretiva no meio da frase não conta', () => {
    expect(applyListDirective('queria falar em tópicos com você sobre isso')).toBeNull()
  })

  it('item único não vira lista', () => {
    expect(applyListDirective('em tópicos: só uma coisa')).toBeNull()
  })

  it('quebra ditada ganha da divisão por frase', () => {
    expect(applyListDirective('em tópicos: comprar pão\nlavar roupa'))
      .toBe('- Comprar pão\n- Lavar roupa')
  })
})

describe('expandSnippet', () => {
  const snippets: Snippet[] = [{ trigger: 'meu email', content: 'gabriel@exemplo.com' }]

  it('casa a fala inteira, ignorando acento e pontuação final', () => {
    expect(expandSnippet('meu email', snippets)).toBe('gabriel@exemplo.com')
    expect(expandSnippet('Meu Email.', snippets)).toBe('gabriel@exemplo.com')
  })

  it('NÃO dispara no meio da frase', () => {
    expect(expandSnippet('mandei meu email pra ela', snippets)).toBeNull()
  })

  it('sem casamento devolve null', () => {
    expect(expandSnippet('outra coisa', snippets)).toBeNull()
    expect(expandSnippet('', snippets)).toBeNull()
  })
})

describe('processTranscript — caminho completo', () => {
  const vocabulary: VocabularyTerm[] = [{ term: 'supa base', replacement: 'Supabase' }]
  const snippets: Snippet[] = [{ trigger: 'meu email', content: 'gabriel@exemplo.com' }]

  it('limpa, corrige vocabulário, aplica comando e capitaliza', () => {
    expect(
      processTranscript('[BLANK_AUDIO] usei supa base ontem vírgula funcionou bem', { vocabulary }).text
    ).toBe('Usei Supabase ontem, funcionou bem')
  })

  it('atalho substitui a fala inteira e curto-circuita o resto', () => {
    const result = processTranscript('meu email', {
      snippets,
      vocabulary: [{ term: 'gabriel', replacement: 'GABRIEL' }]
    })
    // O conteúdo cadastrado à mão não pode ser reescrito pelos estágios seguintes.
    expect(result.text).toBe('gabriel@exemplo.com')
  })

  it('silêncio devolve vazio', () => {
    expect(processTranscript('[BLANK_AUDIO] ...').text).toBe('')
  })

  it('diretiva de lista combina com quebra ditada', () => {
    expect(processTranscript('em tópicos: comprar pão nova linha lavar roupa').text)
      .toBe('- Comprar pão\n- Lavar roupa')
  })
})

describe('processTranscript — estágios desligáveis', () => {
  it('comandos desligados deixam a palavra literal', () => {
    expect(processTranscript('oi vírgula tchau', { stages: { commands: false } }).text)
      .toBe('Oi vírgula tchau')
  })

  it('caixa desligada preserva minúscula inicial', () => {
    expect(processTranscript('oi tudo bem', { stages: { case: false } }).text).toBe('oi tudo bem')
  })

  it('estágio ausente do objeto continua ligado', () => {
    expect(processTranscript('oi tudo bem', { stages: {} }).text).toBe('Oi tudo bem')
  })
})

describe('processTranscript — rastro', () => {
  it('nomeia só os estágios que mudaram o texto', () => {
    const result = processTranscript('usei supa base vírgula deu certo', {
      vocabulary: [{ term: 'supa base', replacement: 'Supabase' }]
    })
    expect(result.trace.map((entry) => entry.stage)).toEqual(['vocabulary', 'commands', 'case'])
  })

  it('cada entrada carrega antes e depois, para investigar suporte', () => {
    const result = processTranscript('oi vírgula tchau')
    const commands = result.trace.find((entry) => entry.stage === 'commands')
    expect(commands?.before).toBe('oi vírgula tchau')
    expect(commands?.after).toBe('oi, tchau')
  })

  it('texto sem alteração nenhuma tem rastro vazio', () => {
    expect(processTranscript('Já estava certo', { stages: { case: false } }).trace).toEqual([])
  })
})
