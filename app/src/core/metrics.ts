/**
 * Métricas de um ditado.
 *
 * Mora no core porque é regra de produto, não de persistência: o número que
 * aparece na tela precisa ser o mesmo independentemente de onde o ditado foi
 * gravado, e precisa ser testável sem banco.
 */

/**
 * Conta palavras de um texto ditado.
 *
 * Pontuação colada não vira palavra separada ("oi," é uma), e quebra de linha
 * conta como separador igual a espaço — no modo lista o texto vem com `\n` e
 * sem isso a última palavra de cada item grudaria na primeira da próxima.
 */
export function countWords(text: string): number {
  const trimmed = (text ?? '').trim()
  if (trimmed === '') return 0
  return trimmed.split(/\s+/).length
}

/**
 * Palavras por minuto.
 *
 * `durationMs` é o tempo FALADO, não o de relógio — quem cuida disso é a
 * máquina de sessão, que desconta as pausas. Passar o tempo de parede aqui faz
 * a métrica despencar justamente nas sessões longas.
 *
 * Duração zero ou negativa devolve 0 em vez de Infinity: um ditado que o
 * cronômetro não pegou não tem velocidade, e Infinity vazaria para a tela.
 */
export function wordsPerMinute(text: string, durationMs: number): number {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return 0
  const words = countWords(text)
  if (words === 0) return 0
  return Math.round((words / (durationMs / 60_000)) * 10) / 10
}
