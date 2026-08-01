import { describe, expect, it } from 'vitest'
import {
  ASK_AHEAD_MS,
  ASK_WINDOW_MS,
  dueMeeting,
  isRecordable,
  sessionTitleFor,
  todaysMeetings,
  type CalendarEvent
} from '../../src/core/calendar'

const AGORA = Date.parse('2026-08-01T14:00:00-03:00')

function evento(patch: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: 'e1',
    title: 'Alinhamento semanal',
    startsAt: '2026-08-01T14:30:00-03:00',
    endsAt: '2026-08-01T15:00:00-03:00',
    allDay: false,
    attendees: 3,
    cancelled: false,
    ...patch
  }
}

describe('o que vale uma pergunta', () => {
  it('reunião normal vale', () => {
    expect(isRecordable(evento())).toBe(true)
  })

  it('cancelada NÃO vale', () => {
    expect(isRecordable(evento({ cancelled: true }))).toBe(false)
  })

  it('dia inteiro NÃO vale', () => {
    // "Férias", "Aniversário de fulano". Perguntar sobre isso toda manhã cansaria
    // em uma semana.
    expect(isRecordable(evento({ allDay: true }))).toBe(false)
  })

  it('compromisso com você só NÃO vale', () => {
    // Lembrete, bloqueio de foco, academia. Não há segunda pessoa para
    // transcrever.
    expect(isRecordable(evento({ attendees: 1 }))).toBe(false)
  })

  it('data invertida NÃO vale', () => {
    // Dado estranho não vira pergunta.
    expect(isRecordable(evento({
      startsAt: '2026-08-01T15:00:00-03:00',
      endsAt: '2026-08-01T14:00:00-03:00'
    }))).toBe(false)
  })

  it('duração zero NÃO vale', () => {
    expect(isRecordable(evento({ endsAt: '2026-08-01T14:30:00-03:00' }))).toBe(false)
  })

  it('data ilegível NÃO derruba, só não vale', () => {
    expect(isRecordable(evento({ startsAt: 'ontem à tarde' }))).toBe(false)
  })
})

describe('as reuniões de hoje', () => {
  it('traz as de hoje em ordem de horário', () => {
    const lista = todaysMeetings([
      evento({ id: 'tarde', startsAt: '2026-08-01T16:00:00-03:00', endsAt: '2026-08-01T17:00:00-03:00' }),
      evento({ id: 'manha', startsAt: '2026-08-01T09:00:00-03:00', endsAt: '2026-08-01T10:00:00-03:00' })
    ], AGORA)

    expect(lista.map((e) => e.id)).toEqual(['manha', 'tarde'])
  })

  it('inclui as que JÁ PASSARAM hoje', () => {
    // A lista é do dia, não do que falta. Quem abre às cinco quer ver o dia todo.
    const lista = todaysMeetings([
      evento({ id: 'cedo', startsAt: '2026-08-01T08:00:00-03:00', endsAt: '2026-08-01T09:00:00-03:00' })
    ], AGORA)

    expect(lista).toHaveLength(1)
  })

  it('não traz as de amanhã', () => {
    const lista = todaysMeetings([
      evento({ id: 'amanha', startsAt: '2026-08-02T10:00:00-03:00', endsAt: '2026-08-02T11:00:00-03:00' })
    ], AGORA)

    expect(lista).toHaveLength(0)
  })

  it('não traz as de ontem', () => {
    const lista = todaysMeetings([
      evento({ id: 'ontem', startsAt: '2026-07-31T10:00:00-03:00', endsAt: '2026-07-31T11:00:00-03:00' })
    ], AGORA)

    expect(lista).toHaveLength(0)
  })

  it('filtra o que não vale, mesmo sendo de hoje', () => {
    const lista = todaysMeetings([
      evento({ id: 'ok' }),
      evento({ id: 'ferias', allDay: true }),
      evento({ id: 'cancelada', cancelled: true })
    ], AGORA)

    expect(lista.map((e) => e.id)).toEqual(['ok'])
  })
})

describe('a hora de perguntar', () => {
  const vazio = new Set<string>()

  it('pergunta dois minutos antes', () => {
    const daqui2min = AGORA + ASK_AHEAD_MS
    const r = dueMeeting([evento({ startsAt: new Date(daqui2min).toISOString() })], AGORA, vazio)

    expect(r?.event.id).toBe('e1')
  })

  it('NÃO pergunta cedo demais', () => {
    // A reunião das 14h30 não deve gerar pergunta às 14h.
    expect(dueMeeting([evento()], AGORA, vazio)).toBeNull()
  })

  it('ainda pergunta se a reunião acabou de começar', () => {
    // Reunião atrasa. Quem abre o computador um minuto depois ainda quer gravar.
    const comecou1minAtras = AGORA - 60_000
    const r = dueMeeting([evento({ startsAt: new Date(comecou1minAtras).toISOString() })], AGORA, vazio)

    expect(r).not.toBeNull()
    expect(r?.startsInMs).toBeLessThan(0)
  })

  it('DESISTE de perguntar quando já vai pela metade', () => {
    // Sem este teto, abrir o app às cinco da tarde dispararia a pergunta de uma
    // reunião das nove da manhã.
    const faTempo = AGORA - ASK_WINDOW_MS - 60_000
    expect(dueMeeting([evento({ startsAt: new Date(faTempo).toISOString() })], AGORA, vazio)).toBeNull()
  })

  it('NÃO pergunta duas vezes sobre a mesma reunião', () => {
    // O relógio roda a cada trinta segundos. Sem isto seriam oito perguntas
    // dentro da janela.
    const daqui2min = new Date(AGORA + ASK_AHEAD_MS).toISOString()
    const jaPerguntou = new Set(['e1'])

    expect(dueMeeting([evento({ startsAt: daqui2min })], AGORA, jaPerguntou)).toBeNull()
  })

  it('reuniões sobrepostas: pergunta sobre a que começa PRIMEIRO', () => {
    // Perguntar sobre a de depois deixaria a atual passar sem gravar.
    const r = dueMeeting([
      evento({ id: 'depois', startsAt: new Date(AGORA + 90_000).toISOString(), endsAt: '2026-08-01T16:00:00-03:00' }),
      evento({ id: 'agora', startsAt: new Date(AGORA + 10_000).toISOString(), endsAt: '2026-08-01T15:00:00-03:00' })
    ], AGORA, vazio)

    expect(r?.event.id).toBe('agora')
  })

  it('cancelada não gera pergunta nem dentro da janela', () => {
    const daqui2min = new Date(AGORA + ASK_AHEAD_MS).toISOString()
    expect(dueMeeting([evento({ startsAt: daqui2min, cancelled: true })], AGORA, vazio)).toBeNull()
  })

  it('agenda vazia não gera pergunta', () => {
    expect(dueMeeting([], AGORA, vazio)).toBeNull()
  })
})

describe('o nome da sessão', () => {
  it('vem do título do evento', () => {
    // E alimenta a estruturação por tópicos, que já usa o título no prompt.
    expect(sessionTitleFor(evento({ title: 'Kickoff Acme' }))).toBe('Kickoff Acme')
  })

  it('título vazio não vira sessão sem nome', () => {
    expect(sessionTitleFor(evento({ title: '   ' }))).toBe('Reunião sem título')
  })
})
