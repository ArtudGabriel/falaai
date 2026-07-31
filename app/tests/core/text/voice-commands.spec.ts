import { describe, expect, it } from 'vitest'
import { applyVoiceCommands, availableCommands } from '../../../src/core/text/voice-commands'

describe('applyVoiceCommands — pontuação', () => {
  it.each([
    ['oi tudo bem vírgula preciso de ajuda', 'oi tudo bem, preciso de ajuda'],
    ['isso é tudo ponto final', 'isso é tudo.'],
    ['você vem ponto de interrogação', 'você vem?'],
    ['que legal exclamação', 'que legal!'],
    ['itens dois pontos café e pão', 'itens: café e pão'],
    ['veio ponto e vírgula foi embora', 'veio; foi embora']
  ])('%s', (input, expected) => {
    expect(applyVoiceCommands(input)).toBe(expected)
  })
})

describe('applyVoiceCommands — delimitadores', () => {
  it('aspas cercam o trecho sem espaço interno', () => {
    expect(applyVoiceCommands('ele disse abre aspas oi fecha aspas pra mim'))
      .toBe('ele disse "oi" pra mim')
  })

  it('parênteses idem', () => {
    expect(applyVoiceCommands('o valor abre parênteses líquido fecha parênteses subiu'))
      .toBe('o valor (líquido) subiu')
  })

  it('travessão fica cercado de espaço dos dois lados', () => {
    expect(applyVoiceCommands('o plano travessão o melhor deles travessão caiu'))
      .toBe('o plano — o melhor deles — caiu')
  })
})

describe('applyVoiceCommands — quebras', () => {
  it('nova linha quebra sem deixar espaço pendurado', () => {
    expect(applyVoiceCommands('primeira linha nova linha segunda linha'))
      .toBe('primeira linha\nsegunda linha')
  })

  it('novo parágrafo usa linha dupla', () => {
    expect(applyVoiceCommands('um parágrafo novo parágrafo outro parágrafo'))
      .toBe('um parágrafo\n\noutro parágrafo')
  })

  it('não come a pontuação que o motor já colocou', () => {
    expect(applyVoiceCommands('ok. nova linha depois')).toBe('ok.\ndepois')
  })
})

describe('applyVoiceCommands — heurística do determinante', () => {
  // Este é o núcleo do problema: a mesma palavra é comando ou substantivo
  // dependendo do que vem antes.
  it.each([
    ['a vírgula está no lugar errado', 'a vírgula está no lugar errado'],
    ['esqueci uma vírgula ali', 'esqueci uma vírgula ali'],
    ['o uso de aspas é livre', 'o uso de aspas é livre']
  ])('mantém "%s" como palavra', (input, expected) => {
    expect(applyVoiceCommands(input)).toBe(expected)
  })

  it('a fuga literal força a palavra mesmo sem determinante', () => {
    expect(applyVoiceCommands('escreve literal vírgula por extenso'))
      .toBe('escreve vírgula por extenso')
  })
})

describe('applyVoiceCommands — edição', () => {
  it('apaga isso remove a palavra anterior', () => {
    expect(applyVoiceCommands('o gato preto apaga isso branco')).toBe('o gato branco')
  })

  it('apaga a frase remove a frase inteira, com o ponto dela', () => {
    expect(applyVoiceCommands('frase errada ponto apaga a frase frase certa')).toBe('frase certa')
  })

  it('apagar a frase do meio preserva o ponto da frase que fica', () => {
    // Regressão: a primeira versão parava no primeiro terminador e apagava só o
    // ponto, deixando a frase inteira no lugar.
    expect(applyVoiceCommands('primeira frase ponto segunda ruim apaga a frase terceira'))
      .toBe('primeira frase. terceira')
  })
})

describe('applyVoiceCommands — bordas', () => {
  it('pontuação colada no comando não impede o casamento', () => {
    expect(applyVoiceCommands('tudo certo vírgula, seguimos')).toBe('tudo certo, seguimos')
  })

  it('texto sem comando passa intocado', () => {
    expect(applyVoiceCommands('uma frase normal sem comando')).toBe('uma frase normal sem comando')
  })

  it('desligado devolve o texto cru', () => {
    expect(applyVoiceCommands('oi vírgula tchau', { enabled: false })).toBe('oi vírgula tchau')
  })

  it.each(['', '   '])('entrada vazia (%j) devolve a entrada', (input) => {
    expect(applyVoiceCommands(input)).toBe(input)
  })
})

describe('availableCommands', () => {
  it('expõe as formas faladas para a tela de ajuda', () => {
    const commands = availableCommands()
    expect(commands.length).toBeGreaterThan(0)
    expect(commands.flatMap((c) => c.phrases)).toContain('nova linha')
  })

  it('devolve cópia — mexer no resultado não corrompe a tabela do módulo', () => {
    availableCommands()[0]?.phrases.push('injetado')
    expect(availableCommands().flatMap((c) => c.phrases)).not.toContain('injetado')
  })

  it('comando de edição não expõe texto de saída', () => {
    const erase = availableCommands().find((c) => c.kind === 'erase')
    expect(erase?.output).toBeNull()
  })
})
