// Traduz um evento do Google para o nosso `CalendarEvent`.
//
// Puro de propósito: é aqui que moram as armadilhas do formato, e todas elas
// falham em silêncio. Um evento de dia inteiro lido como reunião das 21h vira
// uma pergunta na hora errada; um convite recusado lido como aceito vira uma
// pergunta sobre reunião que a pessoa não vai.

import type { CalendarEvent } from './calendar'

/** Só os campos que usamos, como o Google os entrega. */
export interface GoogleEvent {
  id?: unknown
  summary?: unknown
  status?: unknown
  start?: { dateTime?: unknown; date?: unknown; timeZone?: unknown }
  end?: { dateTime?: unknown; date?: unknown; timeZone?: unknown }
  attendees?: unknown
  hangoutLink?: unknown
  conferenceData?: { entryPoints?: unknown }
}

function texto(valor: unknown): string {
  return typeof valor === 'string' ? valor : ''
}

/**
 * O convite foi recusado por mim?
 *
 * O Google devolve o evento mesmo depois de recusado. Sem esta checagem o app
 * perguntaria sobre reunião que a pessoa avisou que não vai.
 */
function recusadoPorMim(attendees: unknown): boolean {
  if (!Array.isArray(attendees)) return false
  const eu = attendees.find((a) => typeof a === 'object' && a !== null && (a as Record<string, unknown>).self === true)
  if (eu === undefined) return false
  return (eu as Record<string, unknown>).responseStatus === 'declined'
}

/**
 * Quantas pessoas.
 *
 * Salas e equipamentos são "convidados" para o Google — uma reunião com você e
 * a "Sala Azul" não é reunião com duas pessoas. Recusas também não contam: se
 * todo mundo recusou, sobrou você.
 */
function quantasPessoas(attendees: unknown): number {
  if (!Array.isArray(attendees)) return 1

  const gente = attendees.filter((a) => {
    if (typeof a !== 'object' || a === null) return false
    const r = a as Record<string, unknown>
    if (r.resource === true) return false
    return r.responseStatus !== 'declined'
  })

  // Sem lista de convidados o Google omite o campo: é compromisso pessoal.
  return gente.length === 0 ? 1 : gente.length
}

function linkDaChamada(evento: GoogleEvent): string | undefined {
  const hangout = texto(evento.hangoutLink)
  if (hangout !== '') return hangout

  const pontos = evento.conferenceData?.entryPoints
  if (!Array.isArray(pontos)) return undefined

  const video = pontos.find((p) => {
    if (typeof p !== 'object' || p === null) return false
    return (p as Record<string, unknown>).entryPointType === 'video'
  })
  const uri = video === undefined ? '' : texto((video as Record<string, unknown>).uri)
  return uri === '' ? undefined : uri
}

/**
 * Converte um evento do Google, ou devolve `null` quando ele não serve.
 *
 * O caso que engana: um evento de DIA INTEIRO vem com `date` (só a data) em vez
 * de `dateTime`. Interpretar `"2026-08-01"` com `new Date()` produz meia-noite
 * UTC, que no Brasil é 21h do dia ANTERIOR — e a reunião apareceria no dia
 * errado. Como bloco de dia inteiro não é reunião de qualquer forma, marcamos e
 * deixamos o filtro do núcleo recusar.
 */
export function fromGoogleEvent(evento: GoogleEvent): CalendarEvent | null {
  const id = texto(evento.id)
  if (id === '') return null

  const inicioHora = texto(evento.start?.dateTime)
  const fimHora = texto(evento.end?.dateTime)
  const inicioDia = texto(evento.start?.date)

  const diaInteiro = inicioHora === '' && inicioDia !== ''

  // Sem horário nem data não há como situar o evento no tempo.
  if (inicioHora === '' && inicioDia === '') return null

  const link = linkDaChamada(evento)

  return {
    id,
    title: texto(evento.summary),
    // Para dia inteiro guardamos a data crua; o filtro do núcleo já recusa esses
    // eventos, e converter aqui só criaria um horário falso.
    startsAt: diaInteiro ? `${inicioDia}T00:00:00` : inicioHora,
    endsAt: diaInteiro ? `${inicioDia}T23:59:59` : fimHora,
    allDay: diaInteiro,
    attendees: quantasPessoas(evento.attendees),
    // `cancelled` do Google, OU recusado por mim: nos dois casos não há reunião
    // para gravar.
    cancelled: evento.status === 'cancelled' || recusadoPorMim(evento.attendees),
    ...(link === undefined ? {} : { conferenceUrl: link })
  }
}

/** Converte a lista, descartando o que não dá para entender. */
export function fromGoogleList(itens: unknown): CalendarEvent[] {
  if (!Array.isArray(itens)) return []
  const saida: CalendarEvent[] = []
  for (const item of itens) {
    if (typeof item !== 'object' || item === null) continue
    const evento = fromGoogleEvent(item as GoogleEvent)
    if (evento !== null) saida.push(evento)
  }
  return saida
}
