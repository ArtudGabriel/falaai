import { describe, expect, it } from 'vitest'
import {
  applyVocabulary,
  buildVocabularyPrompt,
  validateTerm,
  type VocabularyTerm
} from '../../../src/core/text/vocabulary'

describe('applyVocabulary — substituição', () => {
  const supabase: VocabularyTerm[] = [{ term: 'supa base', replacement: 'Supabase' }]

  it('troca a forma errada pela certa', () => {
    expect(applyVocabulary('usei supa base ontem', supabase)).toBe('usei Supabase ontem')
  })

  it('ignora caixa por padrão', () => {
    expect(applyVocabulary('usei SUPA BASE ontem', supabase)).toBe('usei Supabase ontem')
  })

  it('entrada sem substituto não altera o texto (só enviesa o motor)', () => {
    expect(applyVocabulary('falei de Kubernetes', [{ term: 'Kubernetes' }]))
      .toBe('falei de Kubernetes')
  })
})

describe('applyVocabulary — acento nos dois sentidos', () => {
  it('termo sem acento casa texto COM acento', () => {
    expect(applyVocabulary('a transcrição ficou boa', [{ term: 'transcricao', replacement: 'transcrição' }]))
      .toBe('a transcrição ficou boa')
  })

  it('termo sem acento casa texto SEM acento', () => {
    expect(applyVocabulary('a transcricao ficou boa', [{ term: 'transcricao', replacement: 'transcrição' }]))
      .toBe('a transcrição ficou boa')
  })

  it('termo com acento casa texto sem acento', () => {
    expect(applyVocabulary('uma acao qualquer', [{ term: 'ação', replacement: 'Ação' }]))
      .toBe('uma Ação qualquer')
  })

  it('modo sensível recusa a forma dobrada', () => {
    expect(applyVocabulary('uma acao qualquer', [{ term: 'ação', replacement: 'Ação', caseSensitive: true }]))
      .toBe('uma acao qualquer')
  })
})

describe('applyVocabulary — limite de palavra', () => {
  // O caso que `\b` erraria: `\b` é definido sobre [A-Za-z0-9_], então enxerga
  // borda antes do "ç" em "ação".
  it('não casa dentro de palavra acentuada', () => {
    expect(applyVocabulary('a ação foi tomada', [{ term: 'ao', replacement: 'AO' }]))
      .toBe('a ação foi tomada')
  })

  it('não casa como prefixo de palavra maior', () => {
    expect(applyVocabulary('o deploys subiu', [{ term: 'deploy', replacement: 'DEPLOY' }]))
      .toBe('o deploys subiu')
  })

  it('casa quando colado em pontuação', () => {
    expect(applyVocabulary('rodei o deploy, deu certo', [{ term: 'deploy', replacement: 'DEPLOY' }]))
      .toBe('rodei o DEPLOY, deu certo')
  })

  it('casa no começo e no fim do texto', () => {
    const terms: VocabularyTerm[] = [{ term: 'node', replacement: 'Node.js' }]
    expect(applyVocabulary('node', terms)).toBe('Node.js')
    expect(applyVocabulary('roda node', terms)).toBe('roda Node.js')
    expect(applyVocabulary('node roda', terms)).toBe('Node.js roda')
  })
})

describe('buildVocabularyPrompt', () => {
  it('usa a forma CORRETA, não a errada', () => {
    expect(buildVocabularyPrompt([{ term: 'supa base', replacement: 'Supabase' }]))
      .toBe('Transcrição em português do Brasil. Termos: Supabase.')
  })

  it('deduplica ignorando caixa', () => {
    expect(buildVocabularyPrompt([{ term: 'a', replacement: 'n8n' }, { term: 'b', replacement: 'N8N' }]))
      .toBe('Transcrição em português do Brasil. Termos: n8n.')
  })

  it('sem termos devolve só o cabeçalho', () => {
    expect(buildVocabularyPrompt([])).toBe('Transcrição em português do Brasil.')
  })

  it('respeita o teto de caracteres do whisper', () => {
    const many: VocabularyTerm[] = Array.from({ length: 200 }, (_, i) => ({
      term: `termo${i}`,
      replacement: `Termo${i}`
    }))
    const prompt = buildVocabularyPrompt(many)
    expect(prompt.length).toBeLessThanOrEqual(700)
    expect(prompt).toMatch(/\.$/)
  })

  it('corta por caractere, não por item — termo longo no fim não estoura', () => {
    const prompt = buildVocabularyPrompt(
      [{ term: 'a', replacement: 'x'.repeat(50) }, { term: 'b', replacement: 'y'.repeat(50) }],
      { charBudget: 60 }
    )
    expect(prompt.length).toBeLessThanOrEqual(60)
  })

  it('aceita inglês', () => {
    expect(buildVocabularyPrompt([], { language: 'en' }))
      .toBe('Transcription with the following proper nouns and jargon.')
  })
})

describe('validateTerm', () => {
  it.each([
    ['vazio', { term: '' }],
    ['uma letra', { term: 'a', replacement: 'abc' }],
    ['termo igual ao substituto', { term: 'node', replacement: 'Node' }],
    ['substituto que contém o termo', { term: 'deploy', replacement: 'deploy automatico' }],
    ['termo longo demais', { term: 'x'.repeat(81), replacement: 'y' }]
  ])('recusa: %s', (_label, entry) => {
    expect(validateTerm(entry).ok).toBe(false)
  })

  it('recusa traz o motivo em texto legível', () => {
    const result = validateTerm({ term: 'deploy', replacement: 'deploy automatico' })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toContain('sobre si mesma')
  })

  it.each([
    ['entrada normal', { term: 'supa base', replacement: 'Supabase' }],
    ['sem substituto (só enviesa)', { term: 'Kubernetes' }]
  ])('aceita: %s', (_label, entry) => {
    expect(validateTerm(entry).ok).toBe(true)
  })
})
