// Quais reuniões são de hoje, e qual está prestes a começar.
//
// Puro de propósito: decidir "está na hora de perguntar" é aritmética de relógio,
// e errar isso significa perguntar na hora errada — ou não perguntar. É a metade
// que dá para conferir sem calendário, sem rede e sem esperar dar a hora.

/** Um compromisso, já normalizado pela fonte (Google, Outlook, o que for). */
export interface CalendarEvent {
  /** Identificador estável do provedor. Usado para não perguntar duas vezes. */
  readonly id: string
  readonly title: string
  /** ISO 8601 com fuso. */
  readonly startsAt: string
  readonly endsAt: string
  /** Compromisso de dia inteiro não é reunião. */
  readonly allDay: boolean
  /** Quantas pessoas foram convidadas, incluindo você. */
  readonly attendees: number
  /** O organizador cancelou. */
  readonly cancelled: boolean
  /** Link da chamada, quando o convite traz um. */
  readonly conferenceUrl?: string
}

/** Quanto antes do início o app pergunta. */
export const ASK_AHEAD_MS = 2 * 60 * 1000

/**
 * Depois de quanto tempo do início desistir de perguntar.
 *
 * Sem este teto, abrir o app às cinco da tarde dispararia a pergunta de uma
 * reunião das nove da manhã. E uma reunião que já vai pela metade não é mais uma
 * pergunta útil.
 */
export const ASK_WINDOW_MS = 5 * 60 * 1000

function tempo(iso: string): number | null {
  const t = Date.parse(iso)
  return Number.isNaN(t) ? null : t
}

/**
 * Vale a pena perguntar sobre este compromisso?
 *
 * As exclusões não são preciosismo — cada uma vira uma pergunta indesejada na
 * tela de alguém.
 */
export function isRecordable(event: CalendarEvent): boolean {
  if (event.cancelled) return false
  // "Almoço", "Férias", "Aniversário de fulano". Bloco de dia inteiro não é
  // reunião, e perguntar sobre ele todo dia de manhã cansaria em uma semana.
  if (event.allDay) return false
  // Compromisso com você só é lembrete, bloqueio de foco, academia. Não há
  // segunda pessoa para transcrever.
  if (event.attendees < 2) return false

  const inicio = tempo(event.startsAt)
  const fim = tempo(event.endsAt)
  if (inicio === null || fim === null) return false
  // Data invertida ou de duração zero: dado estranho não vira pergunta.
  return fim > inicio
}

/** Os compromissos de hoje que valem uma pergunta, em ordem de horário. */
export function todaysMeetings(events: readonly CalendarEvent[], now: number): CalendarEvent[] {
  const inicioDoDia = new Date(now)
  inicioDoDia.setHours(0, 0, 0, 0)
  const fimDoDia = inicioDoDia.getTime() + 24 * 60 * 60 * 1000

  return events
    .filter(isRecordable)
    .filter((e) => {
      const inicio = tempo(e.startsAt) ?? 0
      return inicio >= inicioDoDia.getTime() && inicio < fimDoDia
    })
    .sort((a, b) => (tempo(a.startsAt) ?? 0) - (tempo(b.startsAt) ?? 0))
}

export interface DueMeeting {
  readonly event: CalendarEvent
  /** Quanto falta para começar. Negativo se já começou. */
  readonly startsInMs: number
}

/**
 * A reunião sobre a qual perguntar AGORA, ou `null`.
 *
 * `alreadyAsked` carrega os ids já perguntados nesta execução. Sem isso, um
 * relógio que roda a cada trinta segundos perguntaria oito vezes sobre a mesma
 * reunião dentro da janela.
 */
export function dueMeeting(
  events: readonly CalendarEvent[],
  now: number,
  alreadyAsked: ReadonlySet<string>
): DueMeeting | null {
  const candidatos = events
    .filter(isRecordable)
    .filter((e) => !alreadyAsked.has(e.id))
    .map((event) => ({ event, startsInMs: (tempo(event.startsAt) ?? 0) - now }))
    .filter((c) => c.startsInMs <= ASK_AHEAD_MS && c.startsInMs > -ASK_WINDOW_MS)

  // Duas reuniões sobrepostas: pergunta sobre a que começa PRIMEIRO. Perguntar
  // sobre a de depois deixaria a atual passar sem gravar.
  candidatos.sort((a, b) => a.startsInMs - b.startsInMs)
  return candidatos[0] ?? null
}

/**
 * Nome da sessão a partir do compromisso.
 *
 * O título do evento vira o nome da reunião gravada — e alimenta a estruturação
 * por tópicos, que já usa o título no prompt.
 */
export function sessionTitleFor(event: CalendarEvent): string {
  const limpo = event.title.trim()
  return limpo === '' ? 'Reunião sem título' : limpo
}
