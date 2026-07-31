// Comandos de voz: transformar palavra falada em pontuação, quebra ou edição.
//
// O PROBLEMA CENTRAL, E POR QUE ELE NÃO TEM SOLUÇÃO PERFEITA
//
// "vírgula" pode ser um comando ("põe vírgula aqui") ou a palavra literal ("a
// vírgula está no lugar errado"). Nenhum sinal no texto transcrito separa os
// dois casos com certeza — o áudio original teria prosódia, mas o que chega
// aqui já é texto puro.
//
// A heurística: um nome de pontuação NÃO vira comando quando vem precedido de
// determinante ou preposição ("a vírgula", "uma vírgula", "de aspas"). Nessas
// posições ele está sendo usado como substantivo. Sozinho, vira comando.
//
// Isso erra em construções como "vírgula é diferente de ponto e vírgula" — por
// isso existe a fuga explícita `literal`: dizer "literal vírgula" produz a
// palavra. Documentar o limite vale mais do que fingir que ele não existe.
//
// Comandos de AÇÃO ("nova linha", "apaga isso") não passam por essa checagem:
// ninguém diz "a nova linha" querendo o texto "nova linha".

import { fold } from './folding'

export type CommandKind =
  | 'punctuation' // cola à esquerda, sem espaço antes  (vírgula, ponto)
  | 'open' //        cola à direita, sem espaço depois  (abre aspas)
  | 'close' //       cola à esquerda                    (fecha aspas)
  | 'wrapped' //     espaço dos dois lados              (travessão)
  | 'lineBreak' //   nova linha / parágrafo
  | 'erase' //       remove o que veio antes

export type EraseScope = 'word' | 'sentence'

export interface CommandDefinition {
  /** Formas faladas, já dobradas (sem acento, minúsculas). */
  readonly phrases: readonly string[]
  readonly kind: CommandKind
  /** Texto emitido. Ausente em `erase`. */
  readonly output?: string
  /** `true` liga a checagem de determinante — o comando também é substantivo. */
  readonly isNoun?: boolean
  readonly scope?: EraseScope
}

export interface VoiceCommandOptions {
  /** `false` devolve o texto intocado. */
  readonly enabled?: boolean
}

const DETERMINERS: ReadonlySet<string> = new Set([
  'a', 'o', 'as', 'os', 'um', 'uma', 'uns', 'umas',
  'esse', 'essa', 'este', 'esta', 'aquele', 'aquela', 'isso',
  'de', 'da', 'do', 'das', 'dos', 'em', 'na', 'no', 'nas', 'nos',
  'com', 'sem', 'por', 'pra', 'para', 'entre', 'ate', 'apos'
])

// A ORDEM IMPORTA: a busca é por casamento mais longo primeiro. Sem isso
// "ponto e vírgula" seria comido por "ponto" e sobraria "e vírgula".
const COMMANDS: readonly CommandDefinition[] = [
  { phrases: ['ponto de interrogacao', 'interrogacao', 'ponto de pergunta'], kind: 'punctuation', output: '?', isNoun: true },
  { phrases: ['ponto de exclamacao', 'exclamacao'], kind: 'punctuation', output: '!', isNoun: true },
  { phrases: ['ponto e virgula'], kind: 'punctuation', output: ';', isNoun: true },
  { phrases: ['dois pontos'], kind: 'punctuation', output: ':', isNoun: true },
  { phrases: ['ponto final', 'ponto'], kind: 'punctuation', output: '.', isNoun: true },
  { phrases: ['virgula'], kind: 'punctuation', output: ',', isNoun: true },
  { phrases: ['reticencias'], kind: 'punctuation', output: '…', isNoun: true },
  { phrases: ['travessao'], kind: 'wrapped', output: '—', isNoun: true },

  { phrases: ['abre aspas', 'abrir aspas'], kind: 'open', output: '"', isNoun: true },
  { phrases: ['fecha aspas', 'fechar aspas'], kind: 'close', output: '"', isNoun: true },
  { phrases: ['abre parenteses', 'abre parentese', 'abrir parenteses'], kind: 'open', output: '(', isNoun: true },
  { phrases: ['fecha parenteses', 'fecha parentese', 'fechar parenteses'], kind: 'close', output: ')', isNoun: true },

  { phrases: ['novo paragrafo', 'nova paragrafo'], kind: 'lineBreak', output: '\n\n' },
  { phrases: ['nova linha', 'pula linha', 'quebra linha'], kind: 'lineBreak', output: '\n' },

  { phrases: ['apaga a frase', 'risca a frase', 'apagar a frase'], kind: 'erase', scope: 'sentence' },
  { phrases: ['apaga isso', 'risca isso', 'esquece isso', 'apagar isso'], kind: 'erase', scope: 'word' }
]

// `fold` vem de ./folding: dobrar é usado SÓ para casar comando — a saída
// sempre reusa o texto original, senão ditar "avaliação" devolveria "avaliacao".

const LOOKUP: ReadonlyMap<string, CommandDefinition> = new Map(
  COMMANDS.flatMap((command) => command.phrases.map((phrase) => [phrase, command] as const))
)

const MAX_PHRASE_WORDS = COMMANDS.reduce(
  (longest, command) =>
    command.phrases.reduce((inner, phrase) => Math.max(inner, phrase.split(' ').length), longest),
  1
)

/**
 * Projeção para a tela de ajuda. Tipo próprio, e não `CommandDefinition`, por
 * dois motivos: `isNoun` e `scope` são detalhe interno que a UI não deve
 * conhecer, e o array devolvido é mutável de propósito — é uma cópia, e quem
 * recebe pode ordenar ou filtrar sem corromper a tabela do módulo.
 */
export interface CommandInfo {
  phrases: string[]
  kind: CommandKind
  /** `null` em comandos de edição, que não emitem texto. */
  output: string | null
}

export function availableCommands(): CommandInfo[] {
  return COMMANDS.map((command) => ({
    phrases: [...command.phrases],
    kind: command.kind,
    output: command.output ?? null
  }))
}

/**
 * Um token de saída. `attachLeft` gruda no anterior sem espaço; `attachRight`
 * faz o próximo grudar neste. Renderizar vira uma decisão local por par de
 * vizinhos, em vez de uma limpeza por regex no fim que teria que adivinhar
 * intenção.
 */
interface OutputToken {
  readonly text: string
  readonly attachLeft: boolean
  readonly attachRight: boolean
  readonly isBreak: boolean
}

function token(
  text: string,
  flags: { attachLeft?: boolean; attachRight?: boolean; isBreak?: boolean } = {}
): OutputToken {
  return {
    text,
    attachLeft: flags.attachLeft ?? false,
    attachRight: flags.attachRight ?? false,
    isBreak: flags.isBreak ?? false
  }
}

function isWord(candidate: OutputToken | undefined): boolean {
  return candidate !== undefined && !candidate.isBreak && /[\p{L}\p{N}]/u.test(candidate.text)
}

function isSentenceEnd(candidate: OutputToken | undefined): boolean {
  return candidate !== undefined && !candidate.isBreak && candidate.attachLeft && /[.!?…]$/.test(candidate.text)
}

/**
 * Remove o último token de conteúdo. Pontuação colada nele vai junto: apagar
 * "certo," e deixar a vírgula órfã grudaria ela na palavra anterior.
 */
function eraseWord(output: OutputToken[]): void {
  while (output.length > 0 && !isWord(output[output.length - 1])) output.pop()
  output.pop()
}

/**
 * Volta até logo depois do fim da frase ANTERIOR. Se não houver nenhuma, limpa
 * tudo — "apaga a frase" na primeira frase do ditado é exatamente isso.
 *
 * São dois passos e não um: o terminador que está no topo pertence à frase que
 * está sendo apagada e vai junto, mas o próximo que aparecer fecha a frase que
 * FICA e não pode ser tocado. Tratar os dois com a mesma regra apagava só o
 * ponto e deixava a frase inteira no lugar.
 */
function eraseSentence(output: OutputToken[]): void {
  if (isSentenceEnd(output[output.length - 1])) output.pop()
  while (output.length > 0 && !isSentenceEnd(output[output.length - 1])) output.pop()
}

/** Remove pontuação das bordas para o casamento não depender do que o motor colou. */
function stripEdgePunctuation(word: string): string {
  return fold(word).replace(/[^\p{L}\p{N}\s]/gu, '')
}

interface Match {
  readonly command: CommandDefinition
  readonly wordsConsumed: number
}

function longestMatchAt(words: readonly string[], index: number): Match | null {
  const limit = Math.min(MAX_PHRASE_WORDS, words.length - index)
  for (let size = limit; size >= 1; size--) {
    const phrase = words
      .slice(index, index + size)
      .map(stripEdgePunctuation)
      .join(' ')
      .trim()
    const command = LOOKUP.get(phrase)
    if (command) return { command, wordsConsumed: size }
  }
  return null
}

function emit(output: OutputToken[], command: CommandDefinition): void {
  const text = command.output ?? ''
  switch (command.kind) {
    case 'punctuation':
    case 'close':
      output.push(token(text, { attachLeft: true }))
      break
    case 'open':
      output.push(token(text, { attachRight: true }))
      break
    case 'wrapped':
      output.push(token(text))
      break
    case 'lineBreak':
      output.push(token(text, { isBreak: true }))
      break
    case 'erase':
      if (command.scope === 'sentence') eraseSentence(output)
      else eraseWord(output)
      break
  }
}

function render(tokens: readonly OutputToken[]): string {
  let result = ''
  for (let i = 0; i < tokens.length; i++) {
    const current = tokens[i]
    if (current === undefined) continue
    if (current.isBreak) {
      result = result.replace(/[ ]+$/, '') + current.text
      continue
    }
    const previous = tokens[i - 1]
    const noSpace =
      result === '' ||
      previous?.isBreak === true ||
      current.attachLeft ||
      previous?.attachRight === true
    result += (noSpace ? '' : ' ') + current.text
  }
  return result
}

/**
 * Aplica comandos de voz sobre o texto transcrito.
 *
 * @param raw texto vindo do motor de transcrição
 */
export function applyVoiceCommands(raw: string, options: VoiceCommandOptions = {}): string {
  const enabled = options.enabled ?? true
  const text = raw ?? ''
  if (!enabled || text.trim() === '') return text

  const words = text.trim().split(/\s+/)
  const output: OutputToken[] = []
  let literalPending = false

  let index = 0
  while (index < words.length) {
    const word = words[index]
    if (word === undefined) break

    // Fuga explícita: "literal X" força X a sair como palavra.
    if (fold(word).replace(/[^\p{L}]/gu, '') === 'literal') {
      literalPending = true
      index++
      continue
    }

    const match = longestMatchAt(words, index)

    if (match === null || literalPending) {
      output.push(token(word))
      literalPending = false
      index++
      continue
    }

    // Heurística do determinante: só para comandos que também são substantivo.
    if (match.command.isNoun === true) {
      const previous = output[output.length - 1]
      const previousWord = previous ? fold(previous.text).replace(/[^\p{L}]/gu, '') : ''
      if (DETERMINERS.has(previousWord)) {
        output.push(token(word))
        index++
        continue
      }
    }

    emit(output, match.command)
    index += match.wordsConsumed
  }

  return render(output)
}
