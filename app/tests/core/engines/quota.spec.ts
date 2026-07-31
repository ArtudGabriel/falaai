import { describe, expect, it } from 'vitest'
import {
  estimateDisclaimer,
  readQuota,
  recordUsage,
  windowKey,
  type QuotaPolicy
} from '../../../src/core/engines/quota'

const DAILY: QuotaPolicy = { limit: 1500, period: 'day' }

// Datas fixas, relógio injetado. Nenhum Date.now() real no teste — a virada de
// período é a regra inteira deste módulo e não pode depender de quando a suíte
// roda.
const JUL_28 = new Date(2026, 6, 28, 10, 0)
const JUL_29 = new Date(2026, 6, 29, 10, 0)
const AUG_01 = new Date(2026, 7, 1, 10, 0)

describe('windowKey', () => {
  it('usa a data LOCAL, não UTC', () => {
    // Às 23h de Brasília já é o dia seguinte em UTC. A chave tem que seguir o
    // relógio do usuário, senão a cota reseta no meio da tarde pra ele.
    expect(windowKey('day', new Date(2026, 6, 28, 23, 30))).toBe('2026-07-28')
  })

  it('dia e mês', () => {
    expect(windowKey('day', JUL_28)).toBe('2026-07-28')
    expect(windowKey('month', JUL_28)).toBe('2026-07')
  })

  it('zero-padding em mês e dia de um dígito', () => {
    expect(windowKey('day', new Date(2026, 0, 5))).toBe('2026-01-05')
  })
})

describe('readQuota', () => {
  it('sem registro começa zerado', () => {
    expect(readQuota(null, DAILY, JUL_28)).toEqual({
      used: 0,
      limit: 1500,
      remaining: 1500,
      percent: 0,
      exhausted: false,
      period: 'day',
      windowKey: '2026-07-28',
      rolledOver: false
    })
  })

  it('conta o uso do período corrente', () => {
    const state = readQuota({ used: 300, windowKey: '2026-07-28' }, DAILY, JUL_28)
    expect(state.used).toBe(300)
    expect(state.remaining).toBe(1200)
    expect(state.percent).toBe(20)
  })

  it('arredonda o percentual para BAIXO', () => {
    // Mostrar 100% com cota sobrando faria o usuário parar de usar o que tem.
    expect(readQuota({ used: 1499, windowKey: '2026-07-28' }, DAILY, JUL_28).percent).toBe(99)
  })

  it('vira o dia e zera, sinalizando a virada', () => {
    const state = readQuota({ used: 900, windowKey: '2026-07-28' }, DAILY, JUL_29)
    expect(state.used).toBe(0)
    expect(state.rolledOver).toBe(true)
  })

  it('período mensal só vira no mês seguinte', () => {
    const monthly: QuotaPolicy = { limit: 100, period: 'month' }
    expect(readQuota({ used: 40, windowKey: '2026-07' }, monthly, JUL_29).used).toBe(40)
    expect(readQuota({ used: 40, windowKey: '2026-07' }, monthly, AUG_01).used).toBe(0)
  })

  it('marca esgotado ao atingir o limite', () => {
    expect(readQuota({ used: 1500, windowKey: '2026-07-28' }, DAILY, JUL_28).exhausted).toBe(true)
  })

  it('registro corrompido não quebra a leitura', () => {
    expect(readQuota({ used: -5, windowKey: '2026-07-28' }, DAILY, JUL_28).used).toBe(0)
    expect(readQuota({ used: Number.NaN, windowKey: '2026-07-28' }, DAILY, JUL_28).used).toBe(0)
  })
})

describe('recordUsage', () => {
  it('soma dentro do mesmo período', () => {
    expect(recordUsage({ used: 300, windowKey: '2026-07-28' }, DAILY, JUL_28))
      .toEqual({ used: 301, windowKey: '2026-07-28' })
  })

  it('recomeça do 1 depois da virada', () => {
    expect(recordUsage({ used: 300, windowKey: '2026-07-28' }, DAILY, JUL_29))
      .toEqual({ used: 1, windowKey: '2026-07-29' })
  })

  it('sem registro anterior começa em 1', () => {
    expect(recordUsage(null, DAILY, JUL_28)).toEqual({ used: 1, windowKey: '2026-07-28' })
  })

  it('não muta o registro recebido', () => {
    const original = { used: 5, windowKey: '2026-07-28' }
    recordUsage(original, DAILY, JUL_28)
    expect(original.used).toBe(5)
  })
})

describe('estimateDisclaimer', () => {
  it('diz que é estimativa local e quem manda no limite', () => {
    const text = estimateDisclaimer(DAILY)
    expect(text).toContain('nesta máquina')
    expect(text).toContain('provedor')
  })

  it('anexa a nota do motor quando existe', () => {
    expect(estimateDisclaimer({ ...DAILY, note: 'Plano gratuito do Google.' }))
      .toContain('Plano gratuito do Google.')
  })
})
