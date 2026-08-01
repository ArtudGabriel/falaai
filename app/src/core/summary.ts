// Como pedir a estruturação de uma reunião.
//
// O PRESET É O PROMPT. Uma reunião comercial e um feedback pedem coisas opostas
// do mesmo texto: uma quer objeção e próximo passo, a outra quer combinado e
// ponto a melhorar. Um prompt genérico devolve resumo genérico, e resumo
// genérico ninguém lê duas vezes.
//
// Este arquivo é puro de propósito: é a única metade da estruturação que dá para
// conferir sem gastar cota e sem depender de o modelo estar num dia bom.

/** O teto de texto que vai numa chamada. */
export const MAX_TRANSCRIPT_CHARS = 60_000

export interface SummaryRequest {
  /** As instruções do preset escolhido. */
  readonly instructions: string
  /** A transcrição, já como diálogo. */
  readonly transcript: string
  /** Nome da reunião, quando existe. Ajuda o modelo a situar o assunto. */
  readonly title?: string
}

/**
 * As regras que valem para QUALQUER preset.
 *
 * Elas vêm depois das instruções específicas porque a última palavra é a que
 * mais pesa num prompt — e a regra que mais importa aqui é a de não inventar.
 */
const REGRAS = [
  'Use SOMENTE o que está na transcrição. Não complete com o que seria razoável.',
  'Se algo não foi dito, escreva "não foi mencionado". Não deduza nomes, valores nem datas.',
  'A transcrição vem de reconhecimento de voz e tem erros. Onde o texto estiver ambíguo, use as palavras que estão lá em vez de escolher uma interpretação.',
  'Responda em português, em Markdown, sem preâmbulo e sem se apresentar.'
]

/**
 * Corta pelo FIM quando o texto é longo demais.
 *
 * Cortar o começo perderia a abertura, que é onde a pauta costuma ser dita. Numa
 * reunião de várias horas alguma coisa precisa sair, e o começo é o pedaço com
 * mais chance de conter o assunto e as pessoas.
 */
export function fitTranscript(transcript: string, max = MAX_TRANSCRIPT_CHARS): string {
  if (transcript.length <= max) return transcript
  const aviso = '\n\n[trecho final omitido: a reunião passou do tamanho que cabe numa análise]'
  return transcript.slice(0, Math.max(0, max - aviso.length)) + aviso
}

export function buildSummaryPrompt(request: SummaryRequest): string {
  const partes = ['Você recebe a transcrição de uma reunião gravada.']

  if (request.title !== undefined && request.title.trim() !== '') {
    partes.push(`A reunião se chama "${request.title.trim()}".`)
  }

  // "Você:" é quem gravou; "Reunião:" são as outras pessoas. Sem esta explicação
  // o modelo trata os dois rótulos como nomes próprios e atribui pendência a
  // alguém chamado "Reunião".
  partes.push(
    'No texto, "Você:" é a pessoa que gravou e "Reunião:" são as outras pessoas presentes. '
    + 'Quando não houver rótulo, há um único participante.'
  )

  partes.push('', 'O QUE PRODUZIR:', request.instructions.trim())
  partes.push('', 'REGRAS:', ...REGRAS.map((r) => `- ${r}`))
  partes.push('', 'TRANSCRIÇÃO:', fitTranscript(request.transcript))

  return partes.join('\n')
}

/**
 * Vale a pena chamar o modelo?
 *
 * Uma reunião de trinta segundos não tem tópico para separar, e gastar cota nela
 * devolve um resumo mais longo que o original. `null` significa que pode ir.
 */
export function blockedReason(transcript: string): string | null {
  const limpo = transcript.trim()
  if (limpo === '') return 'esta reunião não tem texto para organizar'
  if (limpo.length < 200) {
    return 'esta reunião é curta demais para separar em tópicos — o texto já cabe de uma olhada'
  }
  return null
}
