// Pipeline de pós-processamento: texto cru do motor -> texto que vai pro campo.
//
// POR QUE ESTÁGIOS NOMEADOS, E NÃO UMA FUNÇÃO SÓ
//
// Cada estágio é uma função pura testável sozinha, e o pipeline devolve um
// rastro do que cada um mudou. Isso resolve o problema real de suporte: quando o
// usuário diz "ele comeu uma palavra", dá para apontar QUAL estágio comeu, em
// vez de reler uma função de cima a baixo tentando adivinhar. Também deixa o
// usuário desligar um estágio isolado sem perder os outros.
//
// A ordem não é arbitrária:
//   1. strip      — tirar lixo do motor antes que ele vire entrada dos outros
//   2. snippets   — comparação com a fala INTEIRA; precisa ver o texto ainda cru
//   3. vocabulary — corrigir grafia antes que os comandos leiam as palavras
//   4. commands   — "vírgula" só pode virar "," depois do vocabulário, senão um
//                   termo cadastrado poderia introduzir a palavra e ela viraria
//                   pontuação sem o usuário ter falado o comando
//   5. list       — lista/tópicos operam sobre frases já pontuadas
//   6. case       — maiúscula por último, sobre o texto final

import { fold } from './folding'
import { applyVoiceCommands } from './voice-commands'
import { applyVocabulary, type VocabularyTerm } from './vocabulary'

/** Marcadores que os motores inserem quando não há fala. Nada disso foi ditado. */
const ENGINE_MARKERS =
  /\[(BLANK_AUDIO|INAUDIBLE|MÚSICA|MUSICA|MUSIC|APPLAUSE|APLAUSOS|RUÍDO|RUIDO|NOISE|SILÊNCIO|SILENCIO|SOUND)\]/gi

/** Só pontuação/símbolo/espaço: o motor ouviu silêncio e devolveu ".". */
const PUNCTUATION_ONLY = /^[\s\p{P}\p{S}]*$/u

// Diretivas de formatação ditas NO COMEÇO da fala. Ancoradas no início de
// propósito: "queria falar em tópicos com você" não é um pedido de formatação.
const BULLET_PREFIX = /^(?:em\s+t[óo]picos|abre\s+t[óo]picos|em\s+forma\s+de\s+lista|faz(?:er)?\s+(?:uma\s+)?lista)\s*[:.,]?\s*/i
const NUMBERED_PREFIX = /^(?:em\s+lista\s+numerada|lista\s+numerada|numera\s+(?:isso|isto))\s*[:.,]?\s*/i

export type StageName = 'strip' | 'snippets' | 'vocabulary' | 'commands' | 'list' | 'case'

export interface Snippet {
  readonly trigger: string
  readonly content: string
}

export interface TraceEntry {
  readonly stage: StageName
  readonly before: string
  readonly after: string
}

export interface ProcessResult {
  readonly text: string
  readonly trace: TraceEntry[]
}

export interface ProcessOptions {
  readonly vocabulary?: readonly VocabularyTerm[]
  readonly snippets?: readonly Snippet[]
  /** Estágio ausente = ligado. Só `false` desliga. */
  readonly stages?: Partial<Record<StageName, boolean>>
}

export function stripEngineNoise(raw: string): string {
  let text = (raw ?? '').replace(ENGINE_MARKERS, ' ')
  // Reticências que o whisper cospe em pausa longa. Exige TRÊS pontos (ou o
  // caractere …): dois pontos seguidos são quase sempre junção de segmento
  // ("bem." + ".") e pertencem à regra de duplicata abaixo, que os colapsa em
  // um. Tratar ".." como reticência apagava o ponto final da frase.
  text = text.replace(/(?:\.{3,}|…+)/g, ' ')
  text = text.replace(/\s+([,.;:!?])/g, '$1')
  text = text.replace(/([,.;:!?])\1+/g, '$1')
  text = text.replace(/\s+/g, ' ').trim()
  return PUNCTUATION_ONLY.test(text) ? '' : text
}

/**
 * Atalho = a fala INTEIRA é um gatilho cadastrado.
 *
 * Não é busca dentro do texto: expandir no meio de uma frase transformaria
 * qualquer menção casual ao gatilho num bloco colado no lugar errado.
 *
 * @returns o conteúdo cadastrado, ou `null` quando não houve casamento
 */
export function expandSnippet(text: string, snippets: readonly Snippet[] = []): string | null {
  const key = fold(text).replace(/[.!?,;:]+$/, '').trim()
  if (key === '') return null
  for (const snippet of snippets) {
    const trigger = fold(snippet.trigger ?? '').replace(/[.!?,;:]+$/, '').trim()
    if (trigger !== '' && trigger === key) return snippet.content ?? ''
  }
  return null
}

function sentencesOf(text: string): string[] {
  return text.split(/(?<=[.!?…])\s+/).map((s) => s.trim()).filter((s) => s !== '')
}

function capitalize(value: string): string {
  return value === '' ? value : value.charAt(0).toUpperCase() + value.slice(1)
}

/**
 * Aplica a diretiva de lista, se houver.
 *
 * Só é DITA, nunca adivinhada. O sistema antigo detectava "primeiro… segundo…
 * terceiro…" sozinho e reformatava; isso surpreende quem estava só enumerando
 * argumentos numa frase corrida, e não há desfazer depois que o texto já foi
 * colado. Aqui o usuário pede, ou não acontece.
 *
 * @returns `null` quando não havia diretiva
 */
export function applyListDirective(text: string): string | null {
  const numbered = NUMBERED_PREFIX.test(text)
  const bullet = BULLET_PREFIX.test(text)
  if (!numbered && !bullet) return null

  const body = text.replace(numbered ? NUMBERED_PREFIX : BULLET_PREFIX, '')
  // Quebras já ditas ("nova linha") ganham da divisão por frase: se o usuário
  // marcou onde quebrar, é ali.
  const parts = body.includes('\n')
    ? body.split(/\n+/).map((p) => p.trim()).filter((p) => p !== '')
    : sentencesOf(body)

  const items = parts
    .map((part) => capitalize(part.replace(/[.,;]+$/, '').trim()))
    .filter((item) => item !== '')
  if (items.length < 2) return null

  return numbered
    ? items.map((item, i) => `${i + 1}. ${item}`).join('\n')
    : items.map((item) => `- ${item}`).join('\n')
}

/**
 * Maiúscula no começo do texto e depois de cada fim de frase.
 *
 * Não toca no resto: forçar caixa dentro da frase estragaria siglas e termos do
 * vocabulário que o usuário cadastrou com grafia própria (npm, iPhone, n8n).
 */
export function normalizeSentenceCase(text: string): string {
  return text
    .replace(/^(\s*)(\p{L})/u, (_m, space: string, char: string) => space + char.toUpperCase())
    .replace(/([.!?…]\s+|\n+)(\p{L})/gu, (_m, sep: string, char: string) => sep + char.toUpperCase())
}

export function processTranscript(raw: string, options: ProcessOptions = {}): ProcessResult {
  const vocabulary = options.vocabulary ?? []
  const snippets = options.snippets ?? []
  const stages = options.stages ?? {}
  const isOn = (stage: StageName): boolean => stages[stage] !== false

  const trace: TraceEntry[] = []
  let text = raw ?? ''

  const runStage = (stage: StageName, transform: (input: string) => string): void => {
    if (!isOn(stage)) return
    const before = text
    text = transform(before)
    if (text !== before) trace.push({ stage, before, after: text })
  }

  runStage('strip', stripEngineNoise)
  if (text === '') return { text: '', trace }

  if (isOn('snippets')) {
    const expanded = expandSnippet(text, snippets)
    if (expanded !== null) {
      trace.push({ stage: 'snippets', before: text, after: expanded })
      // Atalho é substituição total e literal: o conteúdo cadastrado é o texto
      // final, e passá-lo pelos estágios seguintes mudaria o que o usuário
      // escreveu à mão.
      return { text: expanded, trace }
    }
  }

  runStage('vocabulary', (input) => applyVocabulary(input, vocabulary))
  runStage('commands', (input) => applyVoiceCommands(input))

  if (isOn('list')) {
    const list = applyListDirective(text)
    if (list !== null) {
      trace.push({ stage: 'list', before: text, after: list })
      return { text: list, trace }
    }
  }

  runStage('case', normalizeSentenceCase)
  return { text, trace }
}
