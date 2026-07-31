import { describe, expect, it } from 'vitest'
import {
  buildPage,
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  resolvePage
} from '../../src/data/pagination'

describe('resolvePage', () => {
  it('sem pedido usa o padrão', () => {
    expect(resolvePage()).toEqual({ page: 1, pageSize: DEFAULT_PAGE_SIZE, limit: DEFAULT_PAGE_SIZE, offset: 0 })
  })

  it('calcula offset a partir da página', () => {
    expect(resolvePage({ page: 3, pageSize: 20 }).offset).toBe(40)
  })

  it('trava no teto máximo', () => {
    // A regra global é limite 100. Um pedido de 5000 não pode virar SQL.
    expect(resolvePage({ pageSize: 5000 }).pageSize).toBe(MAX_PAGE_SIZE)
    expect(resolvePage({ pageSize: 5000 }).limit).toBe(MAX_PAGE_SIZE)
  })

  it.each([
    ['zero', 0],
    ['negativo', -10],
    ['NaN', Number.NaN],
    ['fracionário abaixo de 1', 0.5]
  ])('entrada inválida (%s) cai no padrão em vez de virar LIMIT inválido', (_label, value) => {
    const bounds = resolvePage({ page: value, pageSize: value })
    expect(bounds.page).toBe(1)
    expect(bounds.pageSize).toBe(DEFAULT_PAGE_SIZE)
    expect(bounds.offset).toBe(0)
  })

  it('trunca fracionário válido', () => {
    expect(resolvePage({ page: 2.9, pageSize: 10.7 })).toMatchObject({ page: 2, pageSize: 10, offset: 10 })
  })
})

describe('buildPage', () => {
  it('monta o envelope com total e páginas', () => {
    const page = buildPage(['a', 'b'], 42, resolvePage({ page: 1, pageSize: 20 }))
    expect(page).toEqual({
      items: ['a', 'b'],
      page: 1,
      pageSize: 20,
      total: 42,
      totalPages: 3,
      hasNext: true
    })
  })

  it('última página não anuncia próxima', () => {
    expect(buildPage([], 42, resolvePage({ page: 3, pageSize: 20 })).hasNext).toBe(false)
  })

  it('conjunto vazio tem zero páginas e nenhuma próxima', () => {
    const page = buildPage([], 0, resolvePage())
    expect(page.totalPages).toBe(0)
    expect(page.hasNext).toBe(false)
  })
})
