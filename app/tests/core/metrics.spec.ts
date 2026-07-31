import { describe, expect, it } from 'vitest'
import { countWords, wordsPerMinute } from '../../src/core/metrics'

describe('countWords', () => {
  it.each([
    ['', 0],
    ['   ', 0],
    ['oi', 1],
    ['bom dia pra você', 4]
  ])('%j -> %i', (texto, esperado) => {
    expect(countWords(texto)).toBe(esperado)
  })

  it('pontuação colada não vira palavra separada', () => {
    expect(countWords('oi, tudo bem?')).toBe(3)
  })

  it('quebra de linha separa palavras', () => {
    // No modo lista o texto vem com \n. Sem tratar, a última palavra de um item
    // grudaria na primeira do próximo e a contagem sairia menor.
    expect(countWords('- comprar pão\n- lavar roupa')).toBe(6)
  })

  it('espaços múltiplos não inflam a contagem', () => {
    expect(countWords('uma    palavra')).toBe(2)
  })
})

describe('wordsPerMinute', () => {
  it('120 palavras em 1 minuto = 120 ppm', () => {
    const texto = Array.from({ length: 120 }, (_, i) => `p${i}`).join(' ')
    expect(wordsPerMinute(texto, 60_000)).toBe(120)
  })

  it('arredonda para uma casa decimal', () => {
    expect(wordsPerMinute('uma duas tres', 10_000)).toBe(18)
    expect(wordsPerMinute('uma duas tres quatro', 7_000)).toBe(34.3)
  })

  it.each([
    ['duração zero', 0],
    ['duração negativa', -100],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY]
  ])('%s devolve 0, nunca Infinity', (_rotulo, duracao) => {
    // Infinity vazaria para a tela como "∞ ppm".
    expect(wordsPerMinute('oi tudo bem', duracao)).toBe(0)
  })

  it('texto vazio devolve 0 mesmo com duração válida', () => {
    expect(wordsPerMinute('', 60_000)).toBe(0)
  })
})
