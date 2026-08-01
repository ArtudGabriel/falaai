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

/**
 * Tamanho de arquivo para gente, não para engenheiro.
 *
 * Base 1000 e não 1024: o número que a pessoa vê no site de onde o arquivo vem,
 * no Explorador de Arquivos do Windows e na conta do plano de internet dela é o
 * de base 1000. Ser tecnicamente mais correto aqui só produziria uma divergência
 * que ela não tem como explicar.
 */
export function bytesLabel(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes < 1000) return `${Math.round(bytes)} B`

  const unidades = ['kB', 'MB', 'GB', 'TB']
  let valor = bytes / 1000
  let unidade = 0
  while (valor >= 1000 && unidade < unidades.length - 1) {
    valor /= 1000
    unidade += 1
  }

  // Uma casa decimal só quando ela informa algo: "1,6 GB" ajuda, "847,0 MB" é
  // ruído. O separador é a vírgula porque a interface é em português.
  const casas = valor < 10 ? 1 : 0
  return `${valor.toFixed(casas).replace('.', ',')} ${unidades[unidade]}`
}

/**
 * O FIM de um texto longo, para caber numa linha.
 *
 * Corta o começo e não o fim porque o uso é acompanhar uma transcrição em
 * andamento: o que interessa é o que acabou de ser dito. Um `slice(0, n)`
 * mostraria sempre as mesmas primeiras palavras enquanto o trecho cresce, e a
 * tela pareceria travada.
 */
export function tailSummary(text: string, max = 60): string {
  const limpo = text.trim()
  if (limpo.length <= max) return limpo
  // O reticências ocupa um caractere do orçamento — sem descontá-lo o resultado
  // passaria do limite pedido.
  return `…${limpo.slice(-(max - 1))}`
}
