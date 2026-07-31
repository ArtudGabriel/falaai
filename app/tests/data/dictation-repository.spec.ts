import { beforeEach, describe, expect, it } from 'vitest'
import {
  createDictationRepository,
  type DictationRepository
} from '../../src/data/dictation-repository'
import { createTestDatabase } from '../helpers/test-database'

let repo: DictationRepository

beforeEach(() => {
  repo = createDictationRepository(createTestDatabase())
})

describe('save', () => {
  it('grava e devolve o registro completo', () => {
    const d = repo.save({ text: 'bom dia pra você', durationMs: 4000, engine: 'local' })
    expect(d.id).toBeGreaterThan(0)
    expect(d.text).toBe('bom dia pra você')
    expect(d.engine).toBe('local')
    expect(d.createdAt).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
  })

  it('deriva palavras e velocidade na gravação', () => {
    const d = repo.save({ text: 'uma duas tres quatro', durationMs: 60_000 })
    expect(d.wordCount).toBe(4)
    expect(d.wpm).toBe(4)
  })

  it('guarda o texto cru separado do entregue', () => {
    // É o que permite investigar "o app comeu uma palavra" sem pedir para a
    // pessoa repetir a fala.
    const d = repo.save({ text: 'Usei Supabase, funcionou', rawText: 'usei supa base vírgula funcionou' })
    expect(d.rawText).toBe('usei supa base vírgula funcionou')
    expect(d.text).not.toBe(d.rawText)
  })

  it('modo padrão é ditado curto', () => {
    expect(repo.save({ text: 'oi' }).mode).toBe('dictation')
    expect(repo.save({ text: 'reunião', mode: 'longform' }).mode).toBe('longform')
  })

  it('duração negativa é normalizada para zero', () => {
    const d = repo.save({ text: 'oi', durationMs: -500 })
    expect(d.durationMs).toBe(0)
    expect(d.wpm).toBe(0)
  })

  it('campos opcionais ausentes viram null, não undefined', () => {
    const d = repo.save({ text: 'oi' })
    expect(d.rawText).toBeNull()
    expect(d.engine).toBeNull()
    expect(d.targetApp).toBeNull()
  })
})

describe('latest', () => {
  it('sem histórico devolve null', () => {
    expect(repo.latest()).toBeNull()
  })

  it('devolve o último gravado', () => {
    repo.save({ text: 'primeiro' })
    repo.save({ text: 'segundo' })
    expect(repo.latest()?.text).toBe('segundo')
  })

  it('ignora o que foi apagado', () => {
    repo.save({ text: 'primeiro' })
    const ultimo = repo.save({ text: 'segundo' })
    repo.remove(ultimo.id)
    expect(repo.latest()?.text).toBe('primeiro')
  })
})

describe('list', () => {
  beforeEach(() => {
    repo.save({ text: 'comprar pão na padaria', engine: 'local', durationMs: 3000 })
    repo.save({ text: 'rodei o deploy em produção', engine: 'gemini', durationMs: 4000 })
    repo.save({ text: 'reunião de alinhamento', engine: 'gemini', mode: 'longform', durationMs: 60_000 })
  })

  it('mais recente primeiro', () => {
    expect(repo.list().items.map((d) => d.text)[0]).toBe('reunião de alinhamento')
  })

  it('busca no texto ignorando caixa', () => {
    expect(repo.list({ search: 'DEPLOY' }).items.map((d) => d.text))
      .toEqual(['rodei o deploy em produção'])
  })

  it('filtra por motor', () => {
    expect(repo.list({ engine: 'gemini' }).total).toBe(2)
    expect(repo.list({ engine: 'local' }).total).toBe(1)
  })

  it('filtra por modo', () => {
    expect(repo.list({ mode: 'longform' }).items.map((d) => d.text)).toEqual(['reunião de alinhamento'])
  })

  it('combina filtros', () => {
    expect(repo.list({ engine: 'gemini', mode: 'dictation' }).total).toBe(1)
  })

  it('pagina e respeita o teto de 100', () => {
    const p = repo.list({ page: 1, pageSize: 2 })
    expect(p.items).toHaveLength(2)
    expect(p.total).toBe(3)
    expect(p.hasNext).toBe(true)
    expect(repo.list({ pageSize: 9999 }).pageSize).toBe(100)
  })

  it('busca sem resultado devolve página vazia coerente', () => {
    const p = repo.list({ search: 'nada disso' })
    expect(p.items).toEqual([])
    expect(p.total).toBe(0)
    expect(p.hasNext).toBe(false)
  })
})

describe('remove e removeAll', () => {
  it('remove é lógico e some da listagem', () => {
    const d = repo.save({ text: 'some daqui' })
    expect(repo.remove(d.id)).toBe(true)
    expect(repo.findById(d.id)).toBeNull()
    expect(repo.list().total).toBe(0)
  })

  it('remover duas vezes devolve false na segunda', () => {
    const d = repo.save({ text: 'some daqui' })
    expect(repo.remove(d.id)).toBe(true)
    expect(repo.remove(d.id)).toBe(false)
  })

  it('removeAll devolve quantos apagou e zera a listagem', () => {
    repo.save({ text: 'um' })
    repo.save({ text: 'dois' })
    expect(repo.removeAll()).toBe(2)
    expect(repo.list().total).toBe(0)
  })

  it('removeAll em histórico já vazio devolve 0', () => {
    expect(repo.removeAll()).toBe(0)
  })
})

describe('stats', () => {
  it('histórico vazio não divide por zero', () => {
    expect(repo.stats()).toEqual({ total: 0, words: 0, averageWpm: 0 })
  })

  it('média é PONDERADA por tempo, não média das médias', () => {
    // 1 palavra em 60s (1 ppm) e 300 palavras em 60s (300 ppm).
    // Média das médias daria 150,5. Ponderada: 301 palavras / 2 min = 150,5.
    // Para os números divergirem, é preciso durações diferentes:
    //   4 palavras em 60s  -> 4 ppm
    //   4 palavras em 10s  -> 24 ppm
    // média das médias = 14 ; ponderada = 8 palavras / (70s) = 6,9 ppm
    repo.save({ text: 'uma duas tres quatro', durationMs: 60_000 })
    repo.save({ text: 'cinco seis sete oito', durationMs: 10_000 })

    const s = repo.stats()
    expect(s.total).toBe(2)
    expect(s.words).toBe(8)
    expect(s.averageWpm).toBe(6.9)
    expect(s.averageWpm).not.toBe(14)
  })

  it('ignora o que foi apagado', () => {
    const d = repo.save({ text: 'uma duas', durationMs: 60_000 })
    repo.save({ text: 'tres quatro', durationMs: 60_000 })
    repo.remove(d.id)
    expect(repo.stats().total).toBe(1)
    expect(repo.stats().words).toBe(2)
  })

  it('ditado sem duração não quebra a média', () => {
    repo.save({ text: 'sem cronometro' })
    expect(repo.stats().averageWpm).toBe(0)
  })
})
