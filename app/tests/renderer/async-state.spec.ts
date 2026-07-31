import { describe, expect, it } from 'vitest'
import {
  asyncReducer,
  initialAsyncState,
  isEmpty,
  isFirstLoad,
  isRefreshing,
  toErrorMessage,
  type AsyncState
} from '../../src/renderer/src/hooks/async-state'

type Lista = { items: string[] }

const vazio = initialAsyncState<Lista>()
const conta = (d: Lista): number => d.items.length

function reduzir(estado: AsyncState<Lista>, ...acoes: Parameters<typeof asyncReducer<Lista>>[1][]) {
  return acoes.reduce(asyncReducer<Lista>, estado)
}

describe('ciclo feliz', () => {
  it('idle -> loading -> ready', () => {
    const carregando = asyncReducer(vazio, { type: 'start', id: 1 })
    expect(carregando.status).toBe('loading')

    const pronto = asyncReducer(carregando, { type: 'resolve', id: 1, data: { items: ['a'] } })
    expect(pronto.status).toBe('ready')
    expect(pronto.data).toEqual({ items: ['a'] })
    expect(pronto.error).toBeNull()
  })

  it('reset volta ao estado inicial', () => {
    const pronto = reduzir(vazio, { type: 'start', id: 1 }, { type: 'resolve', id: 1, data: { items: ['a'] } })
    expect(asyncReducer(pronto, { type: 'reset' })).toEqual(vazio)
  })
})

describe('corrida — o bug que este redutor existe para impedir', () => {
  it('resposta atrasada de requisição antiga é descartada', () => {
    // Cenário real: o usuário digita "a", depois "ab". Duas buscas em voo. A da
    // "a" responde por último e sobrescreveria o resultado de "ab".
    let s = reduzir(vazio, { type: 'start', id: 1 }, { type: 'start', id: 2 })
    s = asyncReducer(s, { type: 'resolve', id: 2, data: { items: ['ab'] } })
    s = asyncReducer(s, { type: 'resolve', id: 1, data: { items: ['a'] } })

    expect(s.data).toEqual({ items: ['ab'] })
  })

  it('erro de requisição antiga não contamina a nova', () => {
    let s = reduzir(vazio, { type: 'start', id: 1 }, { type: 'start', id: 2 })
    s = asyncReducer(s, { type: 'resolve', id: 2, data: { items: ['novo'] } })
    s = asyncReducer(s, { type: 'reject', id: 1, error: 'timeout da antiga' })

    expect(s.status).toBe('ready')
    expect(s.error).toBeNull()
  })

  it('resposta de id que nunca existiu é ignorada', () => {
    const s = asyncReducer(vazio, { type: 'resolve', id: 99, data: { items: ['x'] } })
    expect(s).toEqual(vazio)
  })
})

describe('o que sobrevive a um recarregamento', () => {
  it('os dados ficam na tela enquanto recarrega', () => {
    // Sem isto a lista pisca vazia a cada tecla digitada na busca.
    const pronto = reduzir(vazio, { type: 'start', id: 1 }, { type: 'resolve', id: 1, data: { items: ['a'] } })
    const recarregando = asyncReducer(pronto, { type: 'start', id: 2 })

    expect(recarregando.status).toBe('loading')
    expect(recarregando.data).toEqual({ items: ['a'] })
  })

  it('erro anterior é limpo ao tentar de novo', () => {
    const falhou = reduzir(vazio, { type: 'start', id: 1 }, { type: 'reject', id: 1, error: 'caiu' })
    expect(asyncReducer(falhou, { type: 'start', id: 2 }).error).toBeNull()
  })

  it('falha ao recarregar NÃO apaga o que já estava na tela', () => {
    // Jogar fora o conteúdo transforma "não consegui atualizar" em "perdi tudo".
    const pronto = reduzir(vazio, { type: 'start', id: 1 }, { type: 'resolve', id: 1, data: { items: ['a'] } })
    const falhou = reduzir(pronto, { type: 'start', id: 2 }, { type: 'reject', id: 2, error: 'sem conexão' })

    expect(falhou.status).toBe('error')
    expect(falhou.error).toBe('sem conexão')
    expect(falhou.data).toEqual({ items: ['a'] })
  })
})

describe('distinguir primeira carga de recarga', () => {
  it('primeira carga não tem o que mostrar — merece esqueleto', () => {
    const s = asyncReducer(vazio, { type: 'start', id: 1 })
    expect(isFirstLoad(s)).toBe(true)
    expect(isRefreshing(s)).toBe(false)
  })

  it('recarga tem conteúdo na tela — merece indicação discreta', () => {
    const s = reduzir(
      vazio,
      { type: 'start', id: 1 },
      { type: 'resolve', id: 1, data: { items: ['a'] } },
      { type: 'start', id: 2 }
    )
    expect(isFirstLoad(s)).toBe(false)
    expect(isRefreshing(s)).toBe(true)
  })
})

describe('vazio não é status', () => {
  it('lista vazia depois de carregar É vazio', () => {
    const s = reduzir(vazio, { type: 'start', id: 1 }, { type: 'resolve', id: 1, data: { items: [] } })
    expect(isEmpty(s, conta)).toBe(true)
  })

  it('carregando NÃO é vazio', () => {
    // "ainda carregando" e "não há nada" são mensagens opostas para o usuário.
    expect(isEmpty(asyncReducer(vazio, { type: 'start', id: 1 }), conta)).toBe(false)
  })

  it('erro NÃO é vazio', () => {
    const s = reduzir(vazio, { type: 'start', id: 1 }, { type: 'reject', id: 1, error: 'x' })
    expect(isEmpty(s, conta)).toBe(false)
  })

  it('estado inicial NÃO é vazio', () => {
    expect(isEmpty(vazio, conta)).toBe(false)
  })
})

describe('toErrorMessage', () => {
  it('usa a mensagem do Error', () => {
    expect(toErrorMessage(new Error('faltou permissão'))).toBe('faltou permissão')
  })

  it.each([
    ['Error sem mensagem', new Error('')],
    ['null', null],
    ['undefined', undefined],
    ['string vazia', '   ']
  ])('%s vira frase genérica, não jargão', (_rotulo, valor) => {
    // A asserção é o TEXTO EXATO de propósito. A versão anterior só checava
    // "não vazio e sem undefined", e deixou passar `new Error('')` virando a
    // palavra "Error" na tela — que parece informação e não é.
    expect(toErrorMessage(valor)).toBe('Algo deu errado e não sei dizer o quê.')
  })

  it('preserva string lançada diretamente', () => {
    expect(toErrorMessage('cota esgotada')).toBe('cota esgotada')
  })
})
