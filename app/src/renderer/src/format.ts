// Formatação para a tela. Puro e com `hoje` injetável — a virada de dia é a
// regra inteira do rótulo, e um teste que dependa de quando a suíte roda falha
// sozinho à meia-noite.

/** O banco grava "2026-07-28 14:32:05" (hora local, não ISO com fuso). */
export function parseLocal(stamp: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(stamp ?? '')
  if (match === null) return null

  const [, y, mo, d, h, mi, s] = match
  const year = Number(y)
  const month = Number(mo) - 1
  const day = Number(d)
  const hour = Number(h)
  const minute = Number(mi)
  const second = Number(s ?? 0)

  const date = new Date(year, month, day, hour, minute, second)
  if (Number.isNaN(date.getTime())) return null

  // O regex só conta dígitos; ele aceita "2026-13-45 99:99:99". E o construtor do
  // Date NÃO recusa isso — ele TRANSBORDA em silêncio, virando 2027-02-18. Um
  // registro corrompido apareceria na tela como uma data plausível e errada.
  //
  // Conferir a volta é o que separa "data válida" de "data que o JavaScript
  // inventou": se algum componente mudou, houve transbordo.
  const roundTrips =
    date.getFullYear() === year &&
    date.getMonth() === month &&
    date.getDate() === day &&
    date.getHours() === hour &&
    date.getMinutes() === minute &&
    date.getSeconds() === second

  return roundTrips ? date : null
}

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

/**
 * "Hoje", "Ontem" ou a data por extenso.
 *
 * A comparação é por DIA DO CALENDÁRIO, não por diferença de 24h: às 00h30 de
 * terça, algo de 23h de segunda tem 1h30 de diferença e mesmo assim é "Ontem".
 */
export function dayLabel(stamp: string, today: Date = new Date()): string {
  const date = parseLocal(stamp)
  if (date === null) return 'Data desconhecida'

  const days = Math.round((startOfDay(today) - startOfDay(date)) / 86_400_000)
  if (days === 0) return 'Hoje'
  if (days === 1) return 'Ontem'
  if (days < 0) return date.toLocaleDateString('pt-BR', { day: '2-digit', month: 'long' })

  const sameYear = date.getFullYear() === today.getFullYear()
  return date.toLocaleDateString('pt-BR', {
    day: '2-digit',
    month: 'long',
    ...(sameYear ? {} : { year: 'numeric' })
  })
}

/** "14:32" */
export function timeLabel(stamp: string): string {
  const date = parseLocal(stamp)
  if (date === null) return '--:--'
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

/** Chave estável para agrupar por dia. */
export function dayKey(stamp: string): string {
  return (stamp ?? '').slice(0, 10)
}

/** "1 min 20 s", "4 s", "1 h 02 min" */
export function durationLabel(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—'
  const total = Math.round(ms / 1000)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60

  if (hours > 0) return `${hours} h ${String(minutes).padStart(2, '0')} min`
  if (minutes > 0) return `${minutes} min ${String(seconds).padStart(2, '0')} s`
  return `${seconds} s`
}

/** Agrupa itens por dia preservando a ordem de entrada. */
export function groupByDay<T>(items: readonly T[], stampOf: (item: T) => string): Array<[string, T[]]> {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const key = dayKey(stampOf(item))
    const bucket = groups.get(key)
    if (bucket === undefined) groups.set(key, [item])
    else bucket.push(item)
  }
  return [...groups.entries()]
}
