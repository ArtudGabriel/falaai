import { beforeEach, describe, expect, it } from 'vitest'
import { createPresetRepository, type PresetRepository } from '../../src/data/preset-repository'
import { createSessionRepository, type SessionRepository } from '../../src/data/session-repository'
import { createTestDatabase } from '../helpers/test-database'

let repo: PresetRepository
let sessions: SessionRepository

beforeEach(() => {
  const db = createTestDatabase()
  repo = createPresetRepository(db)
  sessions = createSessionRepository(db)
})

describe('os presets de fábrica', () => {
  it('os quatro tipos vêm prontos', () => {
    expect(repo.list().map((p) => p.name)).toEqual([
      'Reunião comercial', 'Reunião de projeto', 'Alinhamento interno', 'Feedback'
    ])
  })

  it('vêm marcados como de fábrica', () => {
    expect(repo.list().every((p) => p.builtin)).toBe(true)
  })

  it('os de fábrica aparecem ANTES dos criados pela pessoa', () => {
    // Quem abre a lista procura primeiro o que já vem pronto.
    repo.create({ name: 'Meu preset', instructions: 'faça algo' })
    const nomes = repo.list().map((p) => p.name)
    expect(nomes.at(-1)).toBe('Meu preset')
  })
})

describe('criar e editar', () => {
  it('cria com nome e instruções', () => {
    const r = repo.create({ name: 'Daily', instructions: 'liste bloqueios' })
    expect(r.ok && r.preset.name).toBe('Daily')
    expect(r.ok && r.preset.builtin).toBe(false)
  })

  it('preset SEM instrução é recusado', () => {
    // Seria um rótulo que não muda nada — e quem o escolhesse acharia que
    // escolheu algo.
    const r = repo.create({ name: 'Vazio', instructions: '   ' })
    expect(r.ok).toBe(false)
    expect(!r.ok && r.reason).toMatch(/o que a IA deve produzir/)
  })

  it('preset sem nome é recusado', () => {
    expect(repo.create({ name: '  ', instructions: 'algo' }).ok).toBe(false)
  })

  it('espaço em volta é aparado', () => {
    const r = repo.create({ name: '  Daily  ', instructions: '  liste  ' })
    expect(r.ok && r.preset.name).toBe('Daily')
    expect(r.ok && r.preset.instructions).toBe('liste')
  })

  it('editar um de FÁBRICA mantém a marca', () => {
    // É ela que permite oferecer "voltar ao original" depois.
    const original = repo.list()[0]
    if (original === undefined) throw new Error('sem preset')

    const r = repo.update(original.id, { name: original.name, instructions: 'do meu jeito' })
    expect(r.ok && r.preset.builtin).toBe(true)
    expect(r.ok && r.preset.instructions).toBe('do meu jeito')
  })

  it('editar preset que não existe é recusado com a razão', () => {
    const r = repo.update(9999, { name: 'x', instructions: 'y' })
    expect(!r.ok && r.reason).toMatch(/não existe/)
  })

  it('apagar tira da lista', () => {
    const antes = repo.list().length
    const alvo = repo.list()[0]
    if (alvo === undefined) throw new Error('sem preset')

    expect(repo.remove(alvo.id)).toBe(true)
    expect(repo.list()).toHaveLength(antes - 1)
  })

  it('apagar duas vezes devolve false na segunda', () => {
    const alvo = repo.list()[0]
    if (alvo === undefined) throw new Error('sem preset')
    repo.remove(alvo.id)
    expect(repo.remove(alvo.id)).toBe(false)
  })
})

describe('os resumos', () => {
  function reuniao(): number {
    const s = sessions.open()
    sessions.appendChunk(s.id, 'falamos de prazo', 'self')
    sessions.close(s.id, 60_000)
    return s.id
  }

  it('grava e devolve', () => {
    const id = reuniao()
    const salvo = repo.saveSummary(id, 'Reunião comercial', '## Decisões\n- fecha dia dez')

    expect(salvo?.presetName).toBe('Reunião comercial')
    expect(repo.summaryFor(id)?.text).toContain('fecha dia dez')
  })

  it('refazer SUBSTITUI, não acumula', () => {
    // Guardar histórico de tentativas seria acumular texto de máquina que
    // ninguém relê.
    const id = reuniao()
    repo.saveSummary(id, 'Comercial', 'primeira versão')
    repo.saveSummary(id, 'Feedback', 'segunda versão')

    const atual = repo.summaryFor(id)
    expect(atual?.text).toBe('segunda versão')
    expect(atual?.presetName).toBe('Feedback')
  })

  it('resumo vazio não é gravado', () => {
    const id = reuniao()
    expect(repo.saveSummary(id, 'p', '   ')).toBeNull()
    expect(repo.summaryFor(id)).toBeNull()
  })

  it('sessão sem resumo devolve null', () => {
    expect(repo.summaryFor(reuniao())).toBeNull()
  })

  it('apagar o resumo não apaga a transcrição', () => {
    // O resumo é DERIVADO. A transcrição é o registro, e nunca pode ir junto.
    const id = reuniao()
    repo.saveSummary(id, 'p', 'resumo')
    repo.removeSummary(id)

    expect(repo.summaryFor(id)).toBeNull()
    expect(sessions.fullText(id)).toBe('falamos de prazo')
  })

  it('refazer depois de apagar volta a funcionar', () => {
    // A exclusão é lógica: sem limpar o `deleted_at`, o segundo resumo esbarraria
    // no índice único e a pessoa não conseguiria refazer nunca mais.
    const id = reuniao()
    repo.saveSummary(id, 'p', 'primeiro')
    repo.removeSummary(id)
    repo.saveSummary(id, 'p', 'segundo')

    expect(repo.summaryFor(id)?.text).toBe('segundo')
  })

  it('apagar o PRESET não apaga o resumo que ele produziu', () => {
    const id = reuniao()
    const preset = repo.list()[0]
    if (preset === undefined) throw new Error('sem preset')

    repo.saveSummary(id, preset.name, 'resumo importante')
    repo.remove(preset.id)

    expect(repo.summaryFor(id)?.text).toBe('resumo importante')
    expect(repo.summaryFor(id)?.presetName).toBe(preset.name)
  })
})
