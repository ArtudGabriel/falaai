// Contagem de uso contra o teto do plano gratuito de um motor.
//
// Funções puras com `now` injetável: a virada de período é a regra inteira deste
// módulo, e um teste que precise esperar meia-noite não é teste.
//
// A CHAVE DO PERÍODO É LOCAL, NÃO UTC. O usuário raciocina sobre "hoje" no
// relógio dele. Guardar a data em ISO/UTC faz o contador virar às 21h no horário
// de Brasília, e ele vê a cota resetar no meio da tarde sem entender por quê.

export type QuotaPeriod = 'day' | 'month'

export interface QuotaPolicy {
  /** Quantos ditados cabem por período. */
  readonly limit: number
  readonly period: QuotaPeriod
  /** De onde vem esse número, para a UI poder citar a fonte. */
  readonly note?: string
}

/** O que fica gravado. `windowKey` é o período em que os usos aconteceram. */
export interface UsageRecord {
  readonly used: number
  readonly windowKey: string
}

export interface QuotaState {
  readonly used: number
  readonly limit: number
  readonly remaining: number
  readonly percent: number
  readonly exhausted: boolean
  readonly period: QuotaPeriod
  readonly windowKey: string
  /** `true` quando o registro salvo era de um período anterior. */
  readonly rolledOver: boolean
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

/** Chave do período corrente. Dia -> "2026-07-28", mês -> "2026-07". */
export function windowKey(period: QuotaPeriod, now: Date = new Date()): string {
  const year = now.getFullYear()
  const month = pad(now.getMonth() + 1)
  return period === 'month' ? `${year}-${month}` : `${year}-${month}-${pad(now.getDate())}`
}

/**
 * Lê o estado atual, já aplicando a virada de período.
 *
 * A virada NÃO é gravada aqui — esta função não tem efeito colateral. Quem
 * persiste chama `recordUsage`, que devolve o registro novo. Assim abrir a tela
 * de configurações não escreve no disco.
 */
export function readQuota(
  record: UsageRecord | null,
  policy: QuotaPolicy,
  now: Date = new Date()
): QuotaState {
  const key = windowKey(policy.period, now)
  const sameWindow = record?.windowKey === key
  const used = sameWindow ? Math.max(0, Number(record.used) || 0) : 0

  return {
    used,
    limit: policy.limit,
    remaining: Math.max(0, policy.limit - used),
    // Arredonda para BAIXO: mostrar 100% com uso restante faria o usuário parar
    // de usar uma cota que ainda tem.
    percent: Math.min(100, Math.floor((used / policy.limit) * 100)),
    exhausted: used >= policy.limit,
    period: policy.period,
    windowKey: key,
    rolledOver: record != null && record.windowKey !== key
  }
}

/** Soma um uso e devolve o registro novo para gravar. */
export function recordUsage(
  record: UsageRecord | null,
  policy: QuotaPolicy,
  now: Date = new Date()
): UsageRecord {
  const key = windowKey(policy.period, now)
  const current = record?.windowKey === key ? Number(record.used) || 0 : 0
  return { used: current + 1, windowKey: key }
}

/**
 * Texto que acompanha a barra de cota.
 *
 * Existe para a UI ter um único lugar de onde tirar essa frase: a cota é
 * ESTIMATIVA local, e a promessa errada aqui é pior que não mostrar barra
 * nenhuma — o usuário confia e bate no limite real sem aviso.
 */
export function estimateDisclaimer(policy: QuotaPolicy): string {
  const unit = policy.period === 'month' ? 'mês' : 'dia'
  const base =
    `Estimativa contada nesta máquina, por ${unit}. A mesma chave usada em outro ` +
    'computador não aparece aqui, e quem decide o limite de verdade é o provedor.'
  return policy.note === undefined ? base : `${base} ${policy.note}`
}
