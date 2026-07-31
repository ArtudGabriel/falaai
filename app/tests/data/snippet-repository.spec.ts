import { beforeEach, describe, expect, it } from 'vitest'
import {
  createSnippetRepository,
  validateSnippet,
  type SnippetRepository
} from '../../src/data/snippet-repository'
import { processTranscript } from '../../src/core/text/pipeline'
import { createTestDatabase } from '../helpers/test-database'

let repo: SnippetRepository

beforeEach(() => {
  repo = createSnippetRepository(createTestDatabase())
})

describe('validateSnippet', () => {
  it.each([
    ['gatilho vazio', { trigger: '', content: 'x' }],
    ['gatilho curto demais', { trigger: 'ab', content: 'texto' }],
    ['conteúdo vazio', { trigger: 'meu email', content: '   ' }],
    ['gatilho igual ao conteúdo', { trigger: 'assinatura', content: 'Assinatura' }]
  ])('recusa: %s', (_rotulo, entry) => {
    expect(validateSnippet(entry).ok).toBe(false)
  })

  it('gatilho curto é recusado porque dispara por acidente', () => {
    const r = validateSnippet({ trigger: 'ok', content: 'tudo certo' })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toContain('por acidente')
  })

  it('aceita entrada normal', () => {
    expect(validateSnippet({ trigger: 'meu email', content: 'gabriel@exemplo.com' }).ok).toBe(true)
  })
})

describe('create', () => {
  it('grava e devolve o id', () => {
    const r = repo.create({ trigger: 'meu email', content: 'gabriel@exemplo.com' })
    expect(r.ok).toBe(true)
    if (r.ok) expect(repo.findById(r.id)?.content).toBe('gabriel@exemplo.com')
  })

  it('recusa gatilho duplicado com mensagem legível', () => {
    repo.create({ trigger: 'meu email', content: 'a@b.c' })
    const r = repo.create({ trigger: 'MEU EMAIL', content: 'outro@b.c' })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.reason).toContain('Já existe')
      expect(r.reason).not.toContain('SQLITE')
    }
  })

  it('preserva o conteúdo exatamente como foi escrito', () => {
    // O conteúdo é texto que a pessoa digitou à mão. Aparar quebras ou espaços
    // mudaria a assinatura de e-mail dela sem avisar.
    const conteudo = 'Atenciosamente,\n\n  Gabriel\n  (11) 99999-9999'
    const r = repo.create({ trigger: 'minha assinatura', content: conteudo })
    if (r.ok) expect(repo.findById(r.id)?.content).toBe(conteudo)
  })
})

describe('update e remove', () => {
  it('altera só o que foi passado', () => {
    const c = repo.create({ trigger: 'meu email', content: 'antigo@b.c' })
    if (!c.ok) throw new Error('setup falhou')
    repo.update(c.id, { content: 'novo@b.c' })
    const e = repo.findById(c.id)
    expect(e?.trigger).toBe('meu email')
    expect(e?.content).toBe('novo@b.c')
  })

  it('valida a mesclagem, não só o patch', () => {
    const c = repo.create({ trigger: 'assinatura completa', content: 'Gabriel' })
    if (!c.ok) throw new Error('setup falhou')
    // Trocar só o conteúdo pode torná-lo igual ao gatilho.
    expect(repo.update(c.id, { content: 'assinatura completa' }).ok).toBe(false)
  })

  it('id inexistente devolve recusa, não explode', () => {
    expect(repo.update(999, { content: 'x' }).ok).toBe(false)
  })

  it('remove é lógico e libera o gatilho para recadastro', () => {
    const c = repo.create({ trigger: 'meu email', content: 'a@b.c' })
    if (!c.ok) throw new Error('setup falhou')
    expect(repo.remove(c.id)).toBe(true)
    expect(repo.count()).toBe(0)
    expect(repo.create({ trigger: 'meu email', content: 'outro@b.c' }).ok).toBe(true)
  })
})

describe('list', () => {
  beforeEach(() => {
    repo.create({ trigger: 'meu email', content: 'gabriel@exemplo.com' })
    repo.create({ trigger: 'minha assinatura', content: 'Atenciosamente, Gabriel' })
    repo.create({ trigger: 'endereco do escritorio', content: 'Rua Um, 100' })
  })

  it('ordena por gatilho', () => {
    expect(repo.list().items.map((s) => s.trigger))
      .toEqual(['endereco do escritorio', 'meu email', 'minha assinatura'])
  })

  it('busca no gatilho e no conteúdo', () => {
    expect(repo.list({ search: 'Rua Um' }).items.map((s) => s.trigger)).toEqual(['endereco do escritorio'])
    expect(repo.list({ search: 'email' }).items.map((s) => s.trigger)).toEqual(['meu email'])
  })

  it('respeita o teto de paginação', () => {
    expect(repo.list({ pageSize: 9999 }).pageSize).toBe(100)
  })
})

describe('activeSnippets — o que o pipeline consome', () => {
  it('alimenta o processTranscript de ponta a ponta', () => {
    repo.create({ trigger: 'meu email', content: 'gabriel@exemplo.com' })
    expect(processTranscript('meu email', { snippets: repo.activeSnippets() }).text)
      .toBe('gabriel@exemplo.com')
  })

  it('não dispara quando o gatilho está no meio da frase', () => {
    repo.create({ trigger: 'meu email', content: 'gabriel@exemplo.com' })
    expect(processTranscript('mandei meu email pra ela', { snippets: repo.activeSnippets() }).text)
      .toBe('Mandei meu email pra ela')
  })

  it('exclui os apagados', () => {
    const c = repo.create({ trigger: 'meu email', content: 'a@b.c' })
    if (!c.ok) throw new Error('setup falhou')
    repo.remove(c.id)
    expect(repo.activeSnippets()).toHaveLength(0)
  })

  it('NÃO é paginado', () => {
    for (let i = 0; i < 150; i++) repo.create({ trigger: `atalho numero ${i}`, content: `Conteudo ${i}` })
    expect(repo.activeSnippets().length).toBeGreaterThan(100)
  })
})
