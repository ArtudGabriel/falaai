import { describe, expect, it } from 'vitest'
import {
  dayKey,
  dayLabel,
  durationLabel,
  groupByDay,
  parseLocal,
  timeLabel
} from '../../src/renderer/src/format'

const HOJE = new Date(2026, 6, 28, 15, 0) // terça, 28/07/2026

describe('parseLocal', () => {
  it('lê o formato que o banco grava', () => {
    const d = parseLocal('2026-07-28 14:32:05')
    expect(d?.getFullYear()).toBe(2026)
    expect(d?.getMonth()).toBe(6)
    expect(d?.getDate()).toBe(28)
    expect(d?.getHours()).toBe(14)
  })

  it('aceita sem segundos e com T', () => {
    expect(parseLocal('2026-07-28 14:32')).not.toBeNull()
    expect(parseLocal('2026-07-28T14:32:05')).not.toBeNull()
  })

  it.each(['', 'ontem', '28/07/2026', '2026-13-45 99:99:99'])('recusa %j', (bruto) => {
    expect(parseLocal(bruto)).toBeNull()
  })
})

describe('dayLabel', () => {
  it('mesmo dia é "Hoje"', () => {
    expect(dayLabel('2026-07-28 09:00:00', HOJE)).toBe('Hoje')
  })

  it('véspera é "Ontem"', () => {
    expect(dayLabel('2026-07-27 23:00:00', HOJE)).toBe('Ontem')
  })

  it('compara DIA DE CALENDÁRIO, não diferença de 24h', () => {
    // Às 00h30 de terça, algo das 23h de segunda tem 1h30 de diferença — e mesmo
    // assim é "Ontem". Uma comparação por milissegundos diria "Hoje".
    const madrugada = new Date(2026, 6, 28, 0, 30)
    expect(dayLabel('2026-07-27 23:00:00', madrugada)).toBe('Ontem')
  })

  it('quase 24h no mesmo dia continua "Hoje"', () => {
    const fimDoDia = new Date(2026, 6, 28, 23, 59)
    expect(dayLabel('2026-07-28 00:01:00', fimDoDia)).toBe('Hoje')
  })

  it('mais antigo mostra dia e mês', () => {
    expect(dayLabel('2026-07-20 10:00:00', HOJE)).toMatch(/20 de julho/)
  })

  it('ano diferente inclui o ano', () => {
    expect(dayLabel('2025-12-31 10:00:00', HOJE)).toMatch(/2025/)
  })

  it('data inválida não quebra a tela', () => {
    expect(dayLabel('lixo', HOJE)).toBe('Data desconhecida')
  })
})

describe('timeLabel', () => {
  it('formata com dois dígitos', () => {
    expect(timeLabel('2026-07-28 09:05:00')).toBe('09:05')
    expect(timeLabel('2026-07-28 14:32:05')).toBe('14:32')
  })

  it('entrada inválida vira marcador, não "NaN:NaN"', () => {
    expect(timeLabel('lixo')).toBe('--:--')
  })
})

describe('durationLabel', () => {
  it.each([
    [4000, '4 s'],
    [80_000, '1 min 20 s'],
    [3_720_000, '1 h 02 min'],
    [59_000, '59 s']
  ])('%i ms -> %s', (ms, esperado) => {
    expect(durationLabel(ms)).toBe(esperado)
  })

  it.each([0, -100, Number.NaN, Number.POSITIVE_INFINITY])('%s vira travessão', (ms) => {
    expect(durationLabel(ms)).toBe('—')
  })
})

describe('groupByDay', () => {
  const itens = [
    { id: 1, at: '2026-07-28 14:00:00' },
    { id: 2, at: '2026-07-28 09:00:00' },
    { id: 3, at: '2026-07-27 18:00:00' }
  ]

  it('agrupa preservando a ordem de entrada', () => {
    const grupos = groupByDay(itens, (i) => i.at)
    expect(grupos.map(([dia]) => dia)).toEqual(['2026-07-28', '2026-07-27'])
    expect(grupos[0]?.[1].map((i) => i.id)).toEqual([1, 2])
  })

  it('lista vazia devolve nenhum grupo', () => {
    expect(groupByDay([], (i: { at: string }) => i.at)).toEqual([])
  })

  it('dayKey extrai só a data', () => {
    expect(dayKey('2026-07-28 14:32:05')).toBe('2026-07-28')
  })
})
