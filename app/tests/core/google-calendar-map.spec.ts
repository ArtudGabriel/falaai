import { describe, expect, it } from 'vitest'
import { fromGoogleEvent, fromGoogleList, type GoogleEvent } from '../../src/core/google-calendar-map'
import { isRecordable } from '../../src/core/calendar'

function google(patch: Partial<GoogleEvent> = {}): GoogleEvent {
  return {
    id: 'g1',
    summary: 'Alinhamento semanal',
    status: 'confirmed',
    start: { dateTime: '2026-08-01T14:30:00-03:00' },
    end: { dateTime: '2026-08-01T15:00:00-03:00' },
    attendees: [
      { email: 'eu@x.com', self: true, responseStatus: 'accepted' },
      { email: 'outro@x.com', responseStatus: 'accepted' }
    ],
    ...patch
  }
}

describe('conversão básica', () => {
  it('traz id, título e horários', () => {
    const e = fromGoogleEvent(google())
    expect(e).toMatchObject({
      id: 'g1',
      title: 'Alinhamento semanal',
      startsAt: '2026-08-01T14:30:00-03:00',
      allDay: false
    })
  })

  it('evento sem id é descartado', () => {
    expect(fromGoogleEvent(google({ id: undefined }))).toBeNull()
  })

  it('evento sem data nem hora é descartado', () => {
    expect(fromGoogleEvent(google({ start: {}, end: {} }))).toBeNull()
  })

  it('título ausente não vira "undefined" na tela', () => {
    expect(fromGoogleEvent(google({ summary: undefined }))?.title).toBe('')
  })
})

describe('dia inteiro', () => {
  const diaInteiro = google({
    start: { date: '2026-08-01' },
    end: { date: '2026-08-02' }
  })

  it('é MARCADO como dia inteiro', () => {
    expect(fromGoogleEvent(diaInteiro)?.allDay).toBe(true)
  })

  it('e o núcleo o recusa', () => {
    // Bloco de dia inteiro não é reunião. As duas metades juntas é que garantem
    // que "Férias" não vire pergunta.
    const e = fromGoogleEvent(diaInteiro)
    expect(e).not.toBeNull()
    expect(isRecordable(e as never)).toBe(false)
  })

  it('a data NÃO é interpretada como meia-noite UTC', () => {
    // `new Date("2026-08-01")` dá meia-noite UTC, que no Brasil é 21h do dia
    // ANTERIOR — e o evento apareceria no dia errado.
    const e = fromGoogleEvent(diaInteiro)
    expect(e?.startsAt).toBe('2026-08-01T00:00:00')
    expect(e?.startsAt).not.toContain('Z')
  })
})

describe('quem está na reunião', () => {
  it('conta as pessoas convidadas', () => {
    expect(fromGoogleEvent(google())?.attendees).toBe(2)
  })

  it('SALA não conta como pessoa', () => {
    // O Google trata sala e equipamento como convidado. Você mais a "Sala Azul"
    // não é reunião com duas pessoas.
    const e = fromGoogleEvent(google({
      attendees: [
        { email: 'eu@x.com', self: true, responseStatus: 'accepted' },
        { email: 'sala@x.com', resource: true, responseStatus: 'accepted' }
      ]
    }))
    expect(e?.attendees).toBe(1)
    expect(isRecordable(e as never)).toBe(false)
  })

  it('quem RECUSOU não conta', () => {
    // Se todo mundo recusou, sobrou você — e não há reunião.
    const e = fromGoogleEvent(google({
      attendees: [
        { email: 'eu@x.com', self: true, responseStatus: 'accepted' },
        { email: 'outro@x.com', responseStatus: 'declined' }
      ]
    }))
    expect(e?.attendees).toBe(1)
  })

  it('sem lista de convidados é compromisso pessoal', () => {
    const e = fromGoogleEvent(google({ attendees: undefined }))
    expect(e?.attendees).toBe(1)
    expect(isRecordable(e as never)).toBe(false)
  })
})

describe('o que não deve virar pergunta', () => {
  it('evento cancelado pelo organizador', () => {
    expect(fromGoogleEvent(google({ status: 'cancelled' }))?.cancelled).toBe(true)
  })

  it('convite que EU recusei', () => {
    // O Google devolve o evento mesmo depois de recusado. Sem esta checagem o
    // app perguntaria sobre reunião que a pessoa avisou que não vai.
    const e = fromGoogleEvent(google({
      attendees: [
        { email: 'eu@x.com', self: true, responseStatus: 'declined' },
        { email: 'outro@x.com', responseStatus: 'accepted' }
      ]
    }))
    expect(e?.cancelled).toBe(true)
    expect(isRecordable(e as never)).toBe(false)
  })

  it('recusa de OUTRA pessoa não cancela a reunião', () => {
    const e = fromGoogleEvent(google({
      attendees: [
        { email: 'eu@x.com', self: true, responseStatus: 'accepted' },
        { email: 'a@x.com', responseStatus: 'declined' },
        { email: 'b@x.com', responseStatus: 'accepted' }
      ]
    }))
    expect(e?.cancelled).toBe(false)
  })
})

describe('o link da chamada', () => {
  it('vem do hangoutLink quando existe', () => {
    expect(fromGoogleEvent(google({ hangoutLink: 'https://meet.google.com/abc' }))?.conferenceUrl)
      .toBe('https://meet.google.com/abc')
  })

  it('cai para o ponto de entrada de VÍDEO', () => {
    const e = fromGoogleEvent(google({
      conferenceData: {
        entryPoints: [
          { entryPointType: 'phone', uri: 'tel:+551199999' },
          { entryPointType: 'video', uri: 'https://meet.google.com/xyz' }
        ]
      }
    }))
    // Pegar o primeiro daria o telefone.
    expect(e?.conferenceUrl).toBe('https://meet.google.com/xyz')
  })

  it('sem link, o campo simplesmente não existe', () => {
    expect(fromGoogleEvent(google())?.conferenceUrl).toBeUndefined()
  })
})

describe('a lista inteira', () => {
  it('converte o que dá e descarta o resto sem derrubar', () => {
    const r = fromGoogleList([
      google({ id: 'a' }),
      null,
      'lixo',
      google({ id: 'b', start: {}, end: {} }),
      google({ id: 'c' })
    ])
    expect(r.map((e) => e.id)).toEqual(['a', 'c'])
  })

  it('resposta que não é lista devolve vazio', () => {
    expect(fromGoogleList({ items: 'errado' })).toEqual([])
  })
})
