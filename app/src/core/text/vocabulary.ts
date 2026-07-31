// Vocabulário do usuário: nomes próprios, marcas e jargão do stack dele.
//
// O vocabulário atua em DOIS pontos diferentes do caminho, e confundir os dois
// é o erro fácil aqui:
//
//   1. ANTES — vira contexto para o motor local (o whisper aceita um prompt
//      inicial que enviesa a decodificação). É o que faz ele escolher "Wispr
//      Flow" em vez de "super flow" na primeira tentativa.
//
//   2. DEPOIS — vira substituição no texto já transcrito. É o único ponto que
//      funciona para motores remotos: medimos que um glossário na
//      systemInstruction do Gemini produz saída IDÊNTICA, palavra por palavra,
//      porque a transcrição de entrada passa por um caminho de ASR que ignora a
//      instrução do modelo.
//
// Por isso as duas funções abaixo existem separadas, e o mesmo cadastro
// alimenta as duas.

import { escapeRegExp, fold, isWordBoundary } from './folding'

/** Teto do prompt inicial do whisper (~224 tokens). */
const PROMPT_CHAR_BUDGET = 700

const MAX_TERM_LENGTH = 80
const MAX_REPLACEMENT_LENGTH = 200

export interface VocabularyTerm {
  /** O que o usuário fala, ou a forma que o motor erra. */
  readonly term: string
  /** Como deve sair escrito. Vazio/ausente = só enviesa o motor local. */
  readonly replacement?: string
  /** `true` casa respeitando acento e caixa. Padrão: tolerante. */
  readonly caseSensitive?: boolean
}

export type TermValidation =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string }

export interface PromptOptions {
  readonly language?: 'pt' | 'en'
  readonly charBudget?: number
}

/**
 * Valida uma entrada antes de gravar.
 *
 * Substituição é busca cega: uma entrada ruim corrompe texto que estava certo,
 * e o usuário não tem como saber que foi o vocabulário dele. Recusar no
 * cadastro é o único momento em que dá para explicar o porquê.
 */
export function validateTerm(entry: Partial<VocabularyTerm>): TermValidation {
  const term = (entry.term ?? '').trim()
  const replacement = (entry.replacement ?? '').trim()

  if (term === '') return { ok: false, reason: 'O termo não pode ficar vazio.' }
  if (term.length < 2) return { ok: false, reason: 'Termos de uma letra só casariam com quase tudo.' }
  if (term.length > MAX_TERM_LENGTH) {
    return { ok: false, reason: `Termo longo demais (máximo ${MAX_TERM_LENGTH} caracteres).` }
  }
  if (replacement.length > MAX_REPLACEMENT_LENGTH) {
    return { ok: false, reason: `Substituto longo demais (máximo ${MAX_REPLACEMENT_LENGTH} caracteres).` }
  }
  if (replacement !== '' && fold(term) === fold(replacement)) {
    return { ok: false, reason: 'O termo e o substituto são iguais — essa entrada não faria nada.' }
  }
  // Um substituto que contém o próprio termo se aplicaria sobre si mesmo caso a
  // substituição algum dia vire iterativa. Barrar agora sai mais barato que
  // descobrir depois.
  if (replacement !== '' && fold(replacement).includes(fold(term))) {
    return { ok: false, reason: `"${replacement}" contém "${term}" — a troca se aplicaria sobre si mesma.` }
  }
  return { ok: true }
}

/**
 * Monta o prompt inicial do motor local.
 *
 * Cabe pouco, então a ordem importa: usamos a forma CORRETA (o substituto), não
 * a errada — o objetivo é o modelo conhecer a grafia certa, não aprender o erro.
 */
export function buildVocabularyPrompt(
  terms: readonly VocabularyTerm[] = [],
  options: PromptOptions = {}
): string {
  const language = options.language ?? 'pt'
  const budget = options.charBudget ?? PROMPT_CHAR_BUDGET
  const header =
    language === 'pt'
      ? 'Transcrição em português do Brasil.'
      : 'Transcription with the following proper nouns and jargon.'

  const seen = new Set<string>()
  const words: string[] = []
  for (const entry of terms) {
    const form = (entry.replacement ?? entry.term ?? '').trim()
    if (form === '') continue
    const key = fold(form)
    if (seen.has(key)) continue
    seen.add(key)
    words.push(form)
  }

  if (words.length === 0) return header

  // Corta por caractere e não por item: um termo longo no fim não pode
  // silenciosamente estourar o teto e fazer o whisper truncar no meio.
  let output = `${header} Termos:`
  for (const word of words) {
    const next = `${output} ${word},`
    if (next.length > budget) break
    output = next
  }
  return output.replace(/,$/, '.')
}

/**
 * Aplica as substituições no texto já transcrito.
 */
export function applyVocabulary(raw: string, terms: readonly VocabularyTerm[] = []): string {
  let text = raw ?? ''
  if (text.trim() === '') return text

  for (const entry of terms) {
    const term = (entry.term ?? '').trim()
    const replacement = (entry.replacement ?? '').trim()
    if (term === '' || replacement === '') continue

    text =
      entry.caseSensitive === true
        ? replaceStrict(text, term, replacement)
        : replaceFolded(text, term, replacement)
  }
  return text
}

/**
 * Caminho estrito: respeita acento e caixa.
 *
 * O limite de palavra usa classe Unicode e não `\b`. `\b` é definido sobre
 * `[A-Za-z0-9_]`, então em "seção" ele enxerga uma borda antes do "ç" e um
 * termo como "ao" casaria dentro de "ação".
 */
function replaceStrict(text: string, term: string, replacement: string): string {
  const pattern = new RegExp(`(^|[^\\p{L}\\p{N}])(${escapeRegExp(term)})(?=$|[^\\p{L}\\p{N}])`, 'gu')
  return text.replace(pattern, (_match, before: string) => before + replacement)
}

/**
 * Caminho tolerante (o padrão): ignora acento E caixa, nos dois sentidos.
 *
 * Regex não resolve isso. A flag `i` cobre caixa mas não acento — cadastrar
 * "transcricao" nunca casaria "transcrição", e é exatamente assim que alguém
 * digita um termo às pressas. Então a varredura compara janela a janela sobre
 * uma cópia dobrada e recorta do texto ORIGINAL, preservando o entorno intacto.
 */
function replaceFolded(text: string, term: string, replacement: string): string {
  const target = fold(term)
  const width = term.length
  let output = ''
  let index = 0

  while (index < text.length) {
    const matches = fold(text.slice(index, index + width)) === target
    if (matches && isWordBoundary(text[index - 1]) && isWordBoundary(text[index + width])) {
      output += replacement
      index += width
    } else {
      output += text[index] ?? ''
      index++
    }
  }
  return output
}
