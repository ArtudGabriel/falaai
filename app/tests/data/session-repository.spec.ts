import { beforeEach, describe, expect, it } from 'vitest'
import {
  createSessionRepository,
  type SessionRepository
} from '../../src/data/session-repository'
import { createTestDatabase } from '../helpers/test-database'

let repo: SessionRepository
let db: ReturnType<typeof createTestDatabase>

beforeEach(() => {
  db = createTestDatabase()
  repo = createSessionRepository(db)
})

describe('open', () => {
  it('nasce aberta, sem duração e sem fechamento', () => {
    const s = repo.open({ title: 'Reunião de alinhamento', engine: 'gemini' })
    expect(s.status).toBe('open')
    expect(s.durationMs).toBe(0)
    expect(s.closedAt).toBeNull()
    expect(s.title).toBe('Reunião de alinhamento')
  })

  it('título e motor são opcionais', () => {
    const s = repo.open()
    expect(s.title).toBeNull()
    expect(s.engine).toBeNull()
  })
})

describe('appendChunk', () => {
  it('numera as posições sozinho, em sequência', () => {
    // A posição não vem do chamador: deixar o chamador numerar abre espaço para
    // lacuna e para duas fatias na mesma posição, e a ordem do texto depende disso.
    const s = repo.open()
    repo.appendChunk(s.id, 'primeiro trecho')
    repo.appendChunk(s.id, 'segundo trecho')
    repo.appendChunk(s.id, 'terceiro trecho')
    expect(repo.chunks(s.id).map((c) => c.position)).toEqual([0, 1, 2])
  })

  it('trecho vazio é ignorado', () => {
    const s = repo.open()
    expect(repo.appendChunk(s.id, '   ')).toBeNull()
    expect(repo.appendChunk(s.id, '')).toBeNull()
    expect(repo.chunks(s.id)).toHaveLength(0)
  })

  it('apara o trecho antes de gravar', () => {
    const s = repo.open()
    const c = repo.appendChunk(s.id, '  com espaço sobrando  ')
    expect(c?.text).toBe('com espaço sobrando')
  })

  it('recusa em sessão fechada', () => {
    const s = repo.open()
    repo.appendChunk(s.id, 'antes de fechar')
    repo.close(s.id, 1000)
    expect(repo.appendChunk(s.id, 'depois de fechar')).toBeNull()
    expect(repo.chunks(s.id)).toHaveLength(1)
  })

  it('recusa em sessão inexistente', () => {
    expect(repo.appendChunk(999, 'orfao')).toBeNull()
  })

  it('numeração é por sessão, não global', () => {
    const a = repo.open()
    const b = repo.open()
    repo.appendChunk(a.id, 'a1')
    repo.appendChunk(b.id, 'b1')
    expect(repo.chunks(b.id).map((c) => c.position)).toEqual([0])
  })
})

describe('fullText', () => {
  it('junta na ordem, com espaço', () => {
    const s = repo.open()
    repo.appendChunk(s.id, 'a reunião começou')
    repo.appendChunk(s.id, 'segundo assunto')
    expect(repo.fullText(s.id)).toBe('a reunião começou segundo assunto')
  })

  it('sessão sem trechos devolve string vazia', () => {
    expect(repo.fullText(repo.open().id)).toBe('')
  })
})

describe('recuperação depois de uma queda', () => {
  it('openSessions encontra o que ficou aberto', () => {
    // O cenário real: o app morreu no meio da reunião. No boot seguinte os
    // trechos já transcritos precisam estar acessíveis.
    const morta = repo.open({ title: 'Reunião interrompida' })
    repo.appendChunk(morta.id, 'primeiro assunto')
    repo.appendChunk(morta.id, 'segundo assunto')

    const fechada = repo.open()
    repo.close(fechada.id, 5000)

    const abertas = repo.openSessions()
    expect(abertas.map((s) => s.id)).toEqual([morta.id])
    expect(repo.fullText(morta.id)).toBe('primeiro assunto segundo assunto')
  })

  it('sessão descartada não aparece como aberta', () => {
    const s = repo.open()
    repo.discard(s.id)
    expect(repo.openSessions()).toHaveLength(0)
  })

  it('nenhuma sessão aberta devolve lista vazia', () => {
    expect(repo.openSessions()).toEqual([])
  })
})

describe('close e discard', () => {
  it('close grava duração e data de fechamento', () => {
    const s = repo.open()
    const fechada = repo.close(s.id, 42_000)
    expect(fechada?.status).toBe('closed')
    expect(fechada?.durationMs).toBe(42_000)
    expect(fechada?.closedAt).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
  })

  it('fechar duas vezes devolve null na segunda', () => {
    const s = repo.open()
    expect(repo.close(s.id, 1000)).not.toBeNull()
    expect(repo.close(s.id, 2000)).toBeNull()
  })

  it('duração negativa é normalizada', () => {
    const s = repo.open()
    expect(repo.close(s.id, -5)?.durationMs).toBe(0)
  })

  it('discard marca sem apagar os trechos', () => {
    // Descartar é decisão do usuário, mas os trechos ficam: a linha some da
    // listagem de sessões válidas, não do disco.
    const s = repo.open()
    repo.appendChunk(s.id, 'trecho')
    expect(repo.discard(s.id)).toBe(true)
    expect(repo.findById(s.id)?.status).toBe('discarded')
    expect(repo.chunks(s.id)).toHaveLength(1)
  })

  it('discard em sessão já fechada devolve false', () => {
    const s = repo.open()
    repo.close(s.id, 1000)
    expect(repo.discard(s.id)).toBe(false)
  })
})

describe('list, rename e remove', () => {
  it('mais recente primeiro e filtro por status', () => {
    const a = repo.open({ title: 'primeira' })
    repo.close(a.id, 1000)
    repo.open({ title: 'segunda' })

    expect(repo.list().items.map((s) => s.title)).toEqual(['segunda', 'primeira'])
    expect(repo.list({ status: 'open' }).items.map((s) => s.title)).toEqual(['segunda'])
  })

  it('rename troca o título e título vazio vira null', () => {
    const s = repo.open()
    expect(repo.rename(s.id, 'Reunião de sexta')).toBe(true)
    expect(repo.findById(s.id)?.title).toBe('Reunião de sexta')
    repo.rename(s.id, '   ')
    expect(repo.findById(s.id)?.title).toBeNull()
  })

  it('remove é lógico e some da listagem', () => {
    const s = repo.open()
    expect(repo.remove(s.id)).toBe(true)
    expect(repo.findById(s.id)).toBeNull()
    expect(repo.list().total).toBe(0)
  })

  it('respeita o teto de paginação', () => {
    expect(repo.list({ pageSize: 9999 }).pageSize).toBe(100)
  })
})

describe('quem falou cada trecho', () => {
  it('o default é o microfone', () => {
    const s = repo.open()
    const c = repo.appendChunk(s.id, 'eu falei')

    expect(c?.speaker).toBe('self')
  })

  it('o áudio do sistema é gravado como "others"', () => {
    const s = repo.open()
    const c = repo.appendChunk(s.id, 'eles falaram', 'others')

    expect(c?.speaker).toBe('others')
  })

  it('valor estranho no banco vira "self", não vaza para a tela', () => {
    // Um banco mexido à mão não pode produzir um rótulo que a interface não sabe
    // desenhar.
    const s = repo.open()
    repo.appendChunk(s.id, 'oi')
    db.exec("UPDATE session_chunks SET speaker = 'marciano' WHERE id = 1")

    expect(repo.chunks(s.id)[0]?.speaker).toBe('self')
  })
})

describe('o texto da reunião como diálogo', () => {
  it('trechos seguidos do MESMO falante viram uma linha só', () => {
    // São fatias de uma fala contínua. Quebrar entre elas inventaria pausa que
    // não houve.
    const s = repo.open()
    repo.appendChunk(s.id, 'primeira parte', 'self')
    repo.appendChunk(s.id, 'segunda parte', 'self')
    repo.appendChunk(s.id, 'resposta deles', 'others')

    expect(repo.fullText(s.id)).toBe('Você: primeira parte segunda parte\nReunião: resposta deles')
  })

  it('a quebra acontece quando o falante MUDA', () => {
    const s = repo.open()
    repo.appendChunk(s.id, 'a', 'self')
    repo.appendChunk(s.id, 'b', 'others')
    repo.appendChunk(s.id, 'c', 'self')

    expect(repo.fullText(s.id).split('\n')).toHaveLength(3)
  })

  it('sessão de um falante só NÃO ganha rótulo', () => {
    // Um ditado longo gravado como reunião viraria "Você: ..." sem ninguém do
    // outro lado, e o rótulo só atrapalha quem for copiar.
    const s = repo.open()
    repo.appendChunk(s.id, 'só eu', 'self')
    repo.appendChunk(s.id, 'falando', 'self')

    expect(repo.fullText(s.id)).toBe('só eu falando')
  })

  it('a ordem dos trechos é preservada na conversa', () => {
    const s = repo.open()
    for (const [texto, quem] of [['um', 'self'], ['dois', 'others'], ['três', 'self']] as const) {
      repo.appendChunk(s.id, texto, quem)
    }

    const linhas = repo.fullText(s.id).split('\n')
    expect(linhas[0]).toContain('um')
    expect(linhas[1]).toContain('dois')
    expect(linhas[2]).toContain('três')
  })

  it('sessão vazia continua devolvendo string vazia', () => {
    expect(repo.fullText(repo.open().id)).toBe('')
  })
})
