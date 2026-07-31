import { describe, expect, it } from 'vitest'
import {
  asId,
  asObject,
  asRequiredObject,
  asSetting,
  asText,
  IpcPayloadError
} from '../../src/main/ipc/payload'

// Estas guardas existem para barrar CONFUSÃO DE TIPO na fronteira de processo —
// o que quebraria a query SQL ou explodiria o processo principal com uma exceção
// sem contexto. Regra de domínio continua sendo dos repositórios.

describe('asId', () => {
  it('aceita inteiro positivo, inclusive como texto', () => {
    expect(asId(7)).toBe(7)
    expect(asId('7')).toBe(7)
  })

  it.each([
    ['zero', 0],
    ['negativo', -1],
    ['fracionário', 1.5],
    ['NaN', Number.NaN],
    ['texto', 'abc'],
    ['undefined', undefined],
    ['null', null],
    ['objeto', {}]
  ])('recusa %s', (_rotulo, valor) => {
    expect(() => asId(valor)).toThrow(IpcPayloadError)
  })

  it('a mensagem diz qual campo e o que veio', () => {
    expect(() => asId('abc', 'sessionId')).toThrow(/sessionId inválido: "abc"/)
  })
})

describe('asText', () => {
  it('passa texto adiante, inclusive vazio', () => {
    expect(asText('oi')).toBe('oi')
    expect(asText('')).toBe('')
  })

  it('ausência vira string vazia, não "undefined"', () => {
    // `String(undefined)` daria a palavra "undefined" — que iria parar na tela
    // ou no banco como se fosse conteúdo.
    expect(asText(undefined)).toBe('')
    expect(asText(null)).toBe('')
  })

  it.each([['número', 42], ['objeto', {}], ['lista', []]])('recusa %s', (_rotulo, valor) => {
    expect(() => asText(valor)).toThrow(IpcPayloadError)
  })
})

describe('asObject', () => {
  it('objeto passa; ausência vira objeto vazio', () => {
    expect(asObject({ page: 2 })).toEqual({ page: 2 })
    expect(asObject(undefined)).toEqual({})
    expect(asObject(null)).toEqual({})
  })

  it.each([
    ['lista', [1, 2]],
    ['texto', 'abc'],
    ['número', 1]
  ])('recusa %s', (_rotulo, valor) => {
    expect(() => asObject(valor)).toThrow(IpcPayloadError)
  })

  it('lista é reportada como lista, não como "object"', () => {
    // `typeof []` é 'object' — a mensagem precisa dizer o que a pessoa mandou.
    expect(() => asObject([], 'consulta')).toThrow(/consulta precisa ser um objeto, veio lista/)
  })
})

describe('asRequiredObject', () => {
  it('recusa ausência, diferente de asObject', () => {
    expect(() => asRequiredObject(undefined, 'termo')).toThrow(/termo é obrigatório/)
    expect(() => asRequiredObject(null, 'termo')).toThrow(/obrigatório/)
  })

  it('objeto passa normalmente', () => {
    expect(asRequiredObject({ term: 'x' })).toEqual({ term: 'x' })
  })
})

describe('asSetting', () => {
  it.each([['texto', 'dark'], ['número', 20], ['booleano', true], ['falso', false]])(
    'aceita %s',
    (_rotulo, valor) => {
      expect(asSetting(valor)).toBe(valor)
    }
  )

  it.each([['objeto', {}], ['lista', []], ['undefined', undefined], ['null', null]])(
    'recusa %s',
    (_rotulo, valor) => {
      expect(() => asSetting(valor)).toThrow(IpcPayloadError)
    }
  )
})

describe('o que estas guardas NÃO fazem', () => {
  it('não validam regra de domínio', () => {
    // Um termo de uma letra passa aqui — e é recusado pelo `validateTerm`, que é
    // quem sabe o motivo e devolve mensagem legível para a tela. Duplicar isso
    // criaria duas fontes de verdade que divergiriam na primeira mudança.
    expect(() => asRequiredObject({ term: 'a' }, 'termo')).not.toThrow()
  })
})
