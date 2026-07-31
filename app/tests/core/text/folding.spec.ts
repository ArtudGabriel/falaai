import { describe, expect, it } from 'vitest'
import { escapeRegExp, fold, isWordBoundary } from '../../../src/core/text/folding'

describe('fold', () => {
  it('remove acento e caixa', () => {
    expect(fold('Vírgula')).toBe('virgula')
    expect(fold('PARÁGRAFO')).toBe('paragrafo')
    expect(fold('coração')).toBe('coracao')
  })

  it('preserva a contagem de caracteres base', () => {
    // É essa propriedade que permite ao vocabulary.ts comparar janela a janela
    // por índice. Se dobrar mudasse o comprimento, o alinhamento quebraria.
    for (const [comAcento, semAcento] of [
      ['ção', 'cao'],
      ['ã', 'a'],
      ['über', 'uber'],
      ['françois', 'francois']
    ] as const) {
      expect(fold(comAcento)).toHaveLength(semAcento.length)
    }
  })
})

describe('isWordBoundary', () => {
  it('trata ausência de caractere como borda', () => {
    expect(isWordBoundary(undefined)).toBe(true)
  })

  it('letra acentuada NÃO é borda', () => {
    // O bug que `\b` de regex causaria: em "ação", o "ç" seria visto como borda.
    expect(isWordBoundary('ç')).toBe(false)
    expect(isWordBoundary('ã')).toBe(false)
  })

  it('pontuação e espaço são borda', () => {
    for (const char of [' ', ',', '.', '(', '\n']) {
      expect(isWordBoundary(char)).toBe(true)
    }
  })
})

describe('escapeRegExp', () => {
  it('neutraliza metacaracteres', () => {
    const pattern = new RegExp(escapeRegExp('c++ (v2.0)'))
    expect(pattern.test('usei c++ (v2.0) ontem')).toBe(true)
    expect(pattern.test('usei cxx v250 ontem')).toBe(false)
  })
})
