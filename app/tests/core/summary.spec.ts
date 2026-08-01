import { describe, expect, it } from 'vitest'
import {
  blockedReason,
  buildSummaryPrompt,
  fitTranscript,
  MAX_TRANSCRIPT_CHARS
} from '../../src/core/summary'

const INSTRUCOES = 'Organize por: decisões, riscos e próximos passos.'
const DIALOGO = 'Você: e o prazo?\nReunião: fecha dia dez.'

describe('o prompt', () => {
  it('carrega as instruções do preset', () => {
    // Sem elas o pedido é genérico e o resultado também.
    expect(buildSummaryPrompt({ instructions: INSTRUCOES, transcript: DIALOGO }))
      .toContain(INSTRUCOES)
  })

  it('carrega a transcrição', () => {
    expect(buildSummaryPrompt({ instructions: INSTRUCOES, transcript: DIALOGO }))
      .toContain('fecha dia dez')
  })

  it('EXPLICA os rótulos de quem falou', () => {
    // Sem isto o modelo trata "Reunião:" como nome próprio e atribui pendência a
    // alguém chamado Reunião.
    const p = buildSummaryPrompt({ instructions: INSTRUCOES, transcript: DIALOGO })
    expect(p).toContain('"Você:"')
    expect(p).toContain('"Reunião:"')
  })

  it('proíbe inventar — é a regra que mais importa', () => {
    const p = buildSummaryPrompt({ instructions: INSTRUCOES, transcript: DIALOGO }).toLowerCase()
    expect(p).toContain('somente o que está na transcrição')
    expect(p).toContain('não foi mencionado')
  })

  it('avisa que o texto vem de reconhecimento de voz e tem erro', () => {
    // Sem esse aviso o modelo "corrige" nome próprio mal transcrito trocando por
    // outro que faz mais sentido — e inventa uma pessoa que não estava lá.
    expect(buildSummaryPrompt({ instructions: INSTRUCOES, transcript: DIALOGO }))
      .toContain('reconhecimento de voz')
  })

  it('as regras gerais vêm DEPOIS das instruções do preset', () => {
    // A última palavra é a que mais pesa num prompt, e a última tem que ser a de
    // não inventar.
    const p = buildSummaryPrompt({ instructions: INSTRUCOES, transcript: DIALOGO })
    expect(p.indexOf(INSTRUCOES)).toBeLessThan(p.indexOf('REGRAS:'))
  })

  it('a transcrição vem por último, depois das regras', () => {
    const p = buildSummaryPrompt({ instructions: INSTRUCOES, transcript: DIALOGO })
    expect(p.indexOf('REGRAS:')).toBeLessThan(p.indexOf('TRANSCRIÇÃO:'))
  })

  it('o nome da reunião entra quando existe', () => {
    expect(buildSummaryPrompt({ instructions: INSTRUCOES, transcript: DIALOGO, title: 'Kickoff Acme' }))
      .toContain('Kickoff Acme')
  })

  it('nome vazio não deixa frase pela metade', () => {
    const p = buildSummaryPrompt({ instructions: INSTRUCOES, transcript: DIALOGO, title: '   ' })
    expect(p).not.toContain('se chama')
  })

  it('pede Markdown e proíbe preâmbulo', () => {
    // "Claro! Aqui está o resumo:" no topo de um documento que a pessoa vai colar
    // num e-mail.
    const p = buildSummaryPrompt({ instructions: INSTRUCOES, transcript: DIALOGO }).toLowerCase()
    expect(p).toContain('markdown')
    expect(p).toContain('sem preâmbulo')
  })
})

describe('transcrição longa demais', () => {
  it('texto normal passa inteiro', () => {
    expect(fitTranscript('curto')).toBe('curto')
  })

  it('corta pelo FIM, preservando o começo', () => {
    // O começo é onde a pauta e as pessoas costumam ser ditas. Cortá-lo perderia
    // justamente o que situa o resto.
    const longo = 'INICIO IMPORTANTE ' + 'x'.repeat(1000)
    const r = fitTranscript(longo, 200)

    expect(r.startsWith('INICIO IMPORTANTE')).toBe(true)
    expect(r).toContain('omitido')
  })

  it('o resultado respeita o teto pedido', () => {
    expect(fitTranscript('y'.repeat(5000), 500).length).toBeLessThanOrEqual(500)
  })

  it('o teto declarado é usado por padrão', () => {
    const enorme = 'z'.repeat(MAX_TRANSCRIPT_CHARS + 5000)
    expect(fitTranscript(enorme).length).toBeLessThanOrEqual(MAX_TRANSCRIPT_CHARS)
  })

  it('quem lê o resultado sabe que faltou pedaço', () => {
    // Um corte silencioso produziria um resumo que ignora a segunda metade da
    // reunião sem ninguém perceber.
    expect(fitTranscript('w'.repeat(1000), 200)).toContain('omitido')
  })
})

describe('vale a pena chamar o modelo?', () => {
  it('reunião de tamanho normal passa', () => {
    expect(blockedReason('a'.repeat(500))).toBeNull()
  })

  it('sem texto nenhum é bloqueado', () => {
    expect(blockedReason('   ')).toMatch(/não tem texto/)
  })

  it('reunião curta demais é bloqueada com a razão', () => {
    // Gastar cota devolveria um resumo mais longo que o original.
    expect(blockedReason('oi tudo bem')).toMatch(/curta demais/)
  })

  it('o bloqueio olha o texto APARADO', () => {
    // Espaço em branco não conta como conteúdo.
    expect(blockedReason('   ' + 'a'.repeat(50) + '   ')).not.toBeNull()
  })
})
