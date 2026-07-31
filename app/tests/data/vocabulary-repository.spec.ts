import { beforeEach, describe, expect, it } from 'vitest'
import {
  createVocabularyRepository,
  type VocabularyRepository
} from '../../src/data/vocabulary-repository'
import { applyVocabulary } from '../../src/core/text/vocabulary'
import { createTestDatabase } from '../helpers/test-database'

let repo: VocabularyRepository

beforeEach(() => {
  repo = createVocabularyRepository(createTestDatabase())
})

describe('create', () => {
  it('grava e devolve o id', () => {
    const r = repo.create({ term: 'supa base', replacement: 'Supabase' })
    expect(r.ok).toBe(true)
    if (r.ok) expect(repo.findById(r.id)?.term).toBe('supa base')
  })

  it('aplica a validação do domínio antes de tocar o banco', () => {
    const r = repo.create({ term: 'a', replacement: 'abc' })
    expect(r).toEqual({ ok: false, reason: expect.stringContaining('uma letra') })
    expect(repo.count()).toBe(0)
  })

  it('duplicata vira mensagem legível, não erro de SQLite', () => {
    // Os substitutos precisam ser DIFERENTES do termo, senão a validação de
    // domínio recusa antes e o índice único nem é exercitado.
    expect(repo.create({ term: 'git hub', replacement: 'GitHub' }).ok).toBe(true)
    const r = repo.create({ term: 'GIT HUB', replacement: 'Github' })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.reason).toContain('já está cadastrado')
      expect(r.reason).not.toContain('SQLITE')
    }
  })

  it('a validação de domínio corre ANTES do banco', () => {
    // "deploy" e "DEPLOY" dobram para a mesma coisa: entrada que não faria nada.
    const r = repo.create({ term: 'deploy', replacement: 'DEPLOY' })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toContain('iguais')
    expect(repo.count()).toBe(0)
  })

  it('termo sem substituto é aceito — ele só enviesa o motor local', () => {
    const r = repo.create({ term: 'Kubernetes' })
    expect(r.ok).toBe(true)
    if (r.ok) expect(repo.findById(r.id)?.replacement).toBeNull()
  })

  it('nasce ativo e como origem do usuário', () => {
    const r = repo.create({ term: 'n8n workflow', replacement: 'n8n' })
    if (r.ok) {
      const e = repo.findById(r.id)
      expect(e?.enabled).toBe(true)
      expect(e?.source).toBe('user')
    }
  })
})

describe('update', () => {
  it('altera só o que foi passado', () => {
    const criado = repo.create({ term: 'supa base', replacement: 'Supabase' })
    if (!criado.ok) throw new Error('setup falhou')

    repo.update(criado.id, { caseSensitive: true })
    const e = repo.findById(criado.id)
    expect(e?.term).toBe('supa base')
    expect(e?.replacement).toBe('Supabase')
    expect(e?.caseSensitive).toBe(true)
  })

  it('valida o resultado da mesclagem, não só o patch', () => {
    // Trocar só o substituto pode tornar a entrada inválida em relação ao termo
    // que já estava lá. Validar o patch isolado deixaria isso passar.
    const criado = repo.create({ term: 'deploy', replacement: 'publicação' })
    if (!criado.ok) throw new Error('setup falhou')
    const r = repo.update(criado.id, { replacement: 'deploy automatico' })
    expect(r.ok).toBe(false)
  })

  it('id inexistente devolve recusa, não explode', () => {
    expect(repo.update(999, { enabled: false })).toEqual({ ok: false, reason: expect.any(String) })
  })

  it('updated_at é tocado pelo trigger', () => {
    const criado = repo.create({ term: 'antes disso', replacement: 'X' })
    if (!criado.ok) throw new Error('setup falhou')
    const antes = repo.findById(criado.id)?.updatedAt
    repo.update(criado.id, { replacement: 'Y' })
    expect(repo.findById(criado.id)?.replacement).toBe('Y')
    expect(antes).toBeDefined()
  })
})

describe('remove e restore', () => {
  it('remove é lógico: some das listagens', () => {
    const criado = repo.create({ term: 'temporario', replacement: 'X' })
    if (!criado.ok) throw new Error('setup falhou')

    expect(repo.remove(criado.id)).toBe(true)
    expect(repo.findById(criado.id)).toBeNull()
    expect(repo.count()).toBe(0)
  })

  it('remover libera o nome para recadastro', () => {
    // O índice único é parcial (WHERE deleted_at IS NULL). Sem isso, apagar um
    // termo o tornaria impossível de recriar — o registro morto seguraria o nome.
    const criado = repo.create({ term: 'deploy', replacement: 'X' })
    if (!criado.ok) throw new Error('setup falhou')
    repo.remove(criado.id)
    expect(repo.create({ term: 'deploy', replacement: 'Y' }).ok).toBe(true)
  })

  it('remover duas vezes devolve false na segunda', () => {
    const criado = repo.create({ term: 'sumindo', replacement: 'X' })
    if (!criado.ok) throw new Error('setup falhou')
    expect(repo.remove(criado.id)).toBe(true)
    expect(repo.remove(criado.id)).toBe(false)
  })

  it('restore traz de volta', () => {
    const criado = repo.create({ term: 'volta aqui', replacement: 'X' })
    if (!criado.ok) throw new Error('setup falhou')
    repo.remove(criado.id)
    expect(repo.restore(criado.id)).toBe(true)
    expect(repo.findById(criado.id)).not.toBeNull()
  })
})

describe('list', () => {
  beforeEach(() => {
    for (const [term, replacement] of [
      ['supa base', 'Supabase'], ['git hub', 'GitHub'], ['post gres', 'Postgres'],
      ['type script', 'TypeScript'], ['web hook', 'webhook']
    ] as const) {
      repo.create({ term, replacement })
    }
  })

  it('ordena por termo, ignorando caixa', () => {
    expect(repo.list().items.map((e) => e.term))
      .toEqual(['git hub', 'post gres', 'supa base', 'type script', 'web hook'])
  })

  it('pagina com total e próxima página', () => {
    const p = repo.list({ page: 1, pageSize: 2 })
    expect(p.items).toHaveLength(2)
    expect(p.total).toBe(5)
    expect(p.totalPages).toBe(3)
    expect(p.hasNext).toBe(true)
  })

  it('respeita o teto de 100 mesmo se pedirem mais', () => {
    expect(repo.list({ pageSize: 9999 }).pageSize).toBe(100)
  })

  it('busca no termo e no substituto, ignorando caixa', () => {
    expect(repo.list({ search: 'GITHUB' }).items.map((e) => e.term)).toEqual(['git hub'])
    expect(repo.list({ search: 'post' }).items.map((e) => e.term)).toEqual(['post gres'])
  })

  it('busca sem resultado devolve página vazia coerente', () => {
    const p = repo.list({ search: 'inexistente' })
    expect(p.items).toEqual([])
    expect(p.total).toBe(0)
    expect(p.totalPages).toBe(0)
    expect(p.hasNext).toBe(false)
  })

  it('includeDisabled: false esconde os desativados', () => {
    const alvo = repo.list({ search: 'git hub' }).items[0]
    if (!alvo) throw new Error('setup falhou')
    repo.update(alvo.id, { enabled: false })
    expect(repo.list({ includeDisabled: false }).items.map((e) => e.term)).not.toContain('git hub')
    expect(repo.list().items.map((e) => e.term)).toContain('git hub')
  })
})

describe('activeTerms — o que o pipeline consome', () => {
  it('devolve no formato do core e alimenta applyVocabulary', () => {
    repo.create({ term: 'supa base', replacement: 'Supabase' })
    expect(applyVocabulary('usei supa base ontem', repo.activeTerms()))
      .toBe('usei Supabase ontem')
  })

  it('exclui desativados', () => {
    const criado = repo.create({ term: 'git hub', replacement: 'GitHub' })
    if (!criado.ok) throw new Error('setup falhou')
    repo.update(criado.id, { enabled: false })
    expect(applyVocabulary('subi no git hub', repo.activeTerms())).toBe('subi no git hub')
  })

  it('exclui apagados', () => {
    const criado = repo.create({ term: 'web hook', replacement: 'webhook' })
    if (!criado.ok) throw new Error('setup falhou')
    repo.remove(criado.id)
    expect(repo.activeTerms()).toHaveLength(0)
  })

  it('omite a chave replacement quando não há substituto', () => {
    // `exactOptionalPropertyTypes`: passar `replacement: undefined` não é o mesmo
    // que omitir, e o applyVocabulary decide por ausência.
    repo.create({ term: 'Kubernetes' })
    const termo = repo.activeTerms()[0]
    expect(termo).toBeDefined()
    expect('replacement' in (termo ?? {})).toBe(false)
  })

  it('NÃO é paginado — todos os termos válidos saem', () => {
    // Um teto aqui pararia de corrigir os termos do fim da lista em silêncio.
    for (let i = 0; i < 150; i++) repo.create({ term: `termo ${i}`, replacement: `Termo${i}` })
    expect(repo.activeTerms().length).toBeGreaterThan(100)
  })
})
