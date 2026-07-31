import { beforeEach, describe, expect, it } from 'vitest'
import {
  createEngineUsageRepository,
  type EngineUsageRepository
} from '../../src/data/engine-usage-repository'
import type { QuotaPolicy } from '../../src/core/engines/quota'
import { createTestDatabase } from '../helpers/test-database'

const DAILY: QuotaPolicy = { limit: 1500, period: 'day' }

// Relógio fixo: a virada de período é a regra sob teste e não pode depender de
// quando a suíte roda.
const JUL_28 = new Date(2026, 6, 28, 10, 0)
const JUL_29 = new Date(2026, 6, 29, 10, 0)

let repo: EngineUsageRepository

beforeEach(() => {
  repo = createEngineUsageRepository(createTestDatabase())
})

describe('read', () => {
  it('motor nunca usado devolve null', () => {
    expect(repo.read('gemini')).toBeNull()
  })

  it('devolve o registro cru depois de um uso', () => {
    repo.increment('gemini', DAILY, JUL_28)
    expect(repo.read('gemini')).toEqual({ used: 1, windowKey: '2026-07-28' })
  })
})

describe('increment', () => {
  it('soma dentro do mesmo dia', () => {
    repo.increment('gemini', DAILY, JUL_28)
    repo.increment('gemini', DAILY, JUL_28)
    const s = repo.increment('gemini', DAILY, JUL_28)
    expect(s.used).toBe(3)
    expect(s.remaining).toBe(1497)
  })

  it('recomeça do 1 depois da virada do dia', () => {
    repo.increment('gemini', DAILY, JUL_28)
    repo.increment('gemini', DAILY, JUL_28)
    expect(repo.increment('gemini', DAILY, JUL_29).used).toBe(1)
  })

  it('cada motor tem contador próprio', () => {
    repo.increment('gemini', DAILY, JUL_28)
    repo.increment('gemini', DAILY, JUL_28)
    repo.increment('openai', DAILY, JUL_28)
    expect(repo.state('gemini', DAILY, JUL_28).used).toBe(2)
    expect(repo.state('openai', DAILY, JUL_28).used).toBe(1)
  })

  it('marca esgotado ao chegar no limite', () => {
    const teto: QuotaPolicy = { limit: 2, period: 'day' }
    repo.increment('x', teto, JUL_28)
    expect(repo.increment('x', teto, JUL_28).exhausted).toBe(true)
  })
})

describe('state', () => {
  it('LEITURA NÃO GRAVA, nem quando o período virou', () => {
    // Abrir a tela de configurações não pode escrever no disco. Se `state`
    // persistisse a virada, um app aberto sem uso reescreveria a linha todo dia.
    repo.increment('gemini', DAILY, JUL_28)
    const antes = repo.read('gemini')

    expect(repo.state('gemini', DAILY, JUL_29).used).toBe(0)
    expect(repo.state('gemini', DAILY, JUL_29).rolledOver).toBe(true)
    expect(repo.read('gemini')).toEqual(antes)
  })

  it('motor sem uso devolve estado zerado coerente', () => {
    const s = repo.state('nunca-usado', DAILY, JUL_28)
    expect(s.used).toBe(0)
    expect(s.remaining).toBe(1500)
    expect(s.exhausted).toBe(false)
    expect(s.rolledOver).toBe(false)
  })

  it('percentual sai do core, arredondando para baixo', () => {
    for (let i = 0; i < 300; i++) repo.increment('gemini', DAILY, JUL_28)
    expect(repo.state('gemini', DAILY, JUL_28).percent).toBe(20)
  })
})

describe('reset', () => {
  it('zera o contador do motor', () => {
    repo.increment('gemini', DAILY, JUL_28)
    repo.reset('gemini')
    expect(repo.read('gemini')).toBeNull()
    expect(repo.state('gemini', DAILY, JUL_28).used).toBe(0)
  })

  it('reset de motor sem registro não explode', () => {
    expect(() => repo.reset('inexistente')).not.toThrow()
  })
})
