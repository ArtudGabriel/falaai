import { createServer, type Server } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { registerEngines } from '../../src/platform/engines/register-engines'
import { createTranscriptionService, type TranscriptionPorts } from '../../src/core/engines/transcription-service'
import type { QuotaState } from '../../src/core/engines/quota'
import type { VocabularyTerm } from '../../src/core/text/vocabulary'

// Integração de verdade: o serviço que orquestra acionando os adaptadores reais.
//
// Os DOIS motores são servidores HTTP de verdade em portas livres. Falar com o
// Google exigiria chave e gastaria cota, mas o que este arquivo verifica é a
// CADEIA — quem é chamado, em que ordem, e o que acontece quando um cai — e isso
// não depende de o servidor do outro lado ser o Google.

const AUDIO = new Uint8Array([1, 2, 3])
const PEDIDO = { audio: AUDIO, durationMs: 3000 }

interface Falso {
  readonly endpoint: string
  readonly port: number
  readonly chamadas: () => number
  readonly fechar: () => Promise<void>
}

async function servidor(responder: () => { status?: number; json?: unknown }): Promise<Falso> {
  let chamadas = 0
  const server: Server = createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      chamadas += 1
      const r = responder()
      res.writeHead(r.status ?? 200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(r.json ?? {}))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  return {
    endpoint: `http://127.0.0.1:${port}/v1beta/interactions`,
    port,
    chamadas: () => chamadas,
    fechar: () => new Promise<void>((resolve) => { server.close(() => resolve()) })
  }
}

/** Endereço que não atende — o Google fora do ar, ou sem internet. */
const GEMINI_MORTO = 'http://127.0.0.1:1/v1beta/interactions'

interface Montagem {
  ports: TranscriptionPorts
  saved: Array<Record<string, unknown>>
  used: string[]
  quotas: Record<string, QuotaState | null>
  configs: Record<string, Record<string, string>>
  selected: string
  vocabulary: VocabularyTerm[]
}

function montar(portLocal: number, endpointGemini: string, selecionado: string): Montagem {
  const registry = registerEngines({
    local: { port: portLocal, timeoutMs: 3000 },
    gemini: { endpoint: endpointGemini, timeoutMs: 2000 }
  })

  const m: Montagem = {
    saved: [],
    used: [],
    quotas: {},
    configs: {},
    selected: selecionado,
    vocabulary: [],
    ports: {
      registry,
      selectedEngineId: () => m.selected,
      configFor: (id) => m.configs[id] ?? {},
      quotaFor: (id) => m.quotas[id] ?? null,
      recordUsage: (id) => { m.used.push(id) },
      vocabulary: () => m.vocabulary,
      snippets: () => [],
      language: () => 'pt',
      voiceCommandsEnabled: () => true,
      save: (entry) => { m.saved.push({ ...entry }) }
    }
  }
  return m
}

const aFechar: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const f of aFechar.splice(0)) await f()
})

describe('motor local de ponta a ponta', () => {
  it('transcreve, aplica vocabulário e grava', async () => {
    const s = await servidor(() => ({ json: { segments: [{ text: 'subi no git hub' }] } }))
    aFechar.push(s.fechar)

    const m = montar(s.port, GEMINI_MORTO, 'local')
    m.vocabulary.push({ term: 'git hub', replacement: 'GitHub' })

    const r = await createTranscriptionService(m.ports).transcribe(PEDIDO)

    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.text).toBe('Subi no GitHub')
      expect(r.rawText).toBe('subi no git hub')
      expect(r.engineId).toBe('local')
    }
    expect(m.used).toEqual(['local'])
    expect(m.saved).toHaveLength(1)
  })

  it('a palavra quebrada por token é remontada no caminho real', async () => {
    const s = await servidor(() => ({
      json: { segments: [{ text: 'vou automat' }, { text: 'izar isso' }] }
    }))
    aFechar.push(s.fechar)

    const r = await createTranscriptionService(montar(s.port, GEMINI_MORTO, 'local').ports)
      .transcribe(PEDIDO)
    if (r.ok) expect(r.text).toBe('Vou automatizar isso')
  })
})

describe('Gemini caindo para o local — o caminho que mais importa', () => {
  it('sem chave, o Gemini é pulado e o local assume', async () => {
    const local = await servidor(() => ({ json: { text: 'o local salvou' } }))
    const gemini = await servidor(() => ({ json: { output_text: 'nunca' } }))
    aFechar.push(local.fechar, gemini.fechar)

    const m = montar(local.port, gemini.endpoint, 'gemini') // configs['gemini'] vazio

    const r = await createTranscriptionService(m.ports).transcribe(PEDIDO)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.engineId).toBe('local')
      expect(r.fellBackFrom).toEqual(['gemini'])
    }
    // Cota do Gemini NÃO foi consumida, e a rede nem foi tocada.
    expect(m.used).toEqual(['local'])
    expect(gemini.chamadas()).toBe(0)
  })

  it('com chave mas o Google fora do ar, também cai para o local', async () => {
    const local = await servidor(() => ({ json: { text: 'o local salvou de novo' } }))
    aFechar.push(local.fechar)

    const m = montar(local.port, GEMINI_MORTO, 'gemini')
    m.configs['gemini'] = { apiKey: 'k-de-teste' }

    const r = await createTranscriptionService(m.ports).transcribe(PEDIDO)
    if (r.ok) {
      expect(r.engineId).toBe('local')
      expect(r.fellBackFrom).toEqual(['gemini'])
    }
  })

  it('com chave e resposta boa, o Gemini responde e o local nem é tocado', async () => {
    const local = await servidor(() => {
      throw new Error('o local não deveria ter sido chamado')
    })
    const gemini = await servidor(() => ({ json: { output_text: 'resposta do gemini' } }))
    aFechar.push(local.fechar, gemini.fechar)

    const m = montar(local.port, gemini.endpoint, 'gemini')
    m.configs['gemini'] = { apiKey: 'k-de-teste' }

    const r = await createTranscriptionService(m.ports).transcribe(PEDIDO)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.text).toBe('Resposta do gemini')
      expect(r.engineId).toBe('gemini')
      expect(r.fellBackFrom).toEqual([])
    }
    expect(m.used).toEqual(['gemini'])
    expect(local.chamadas()).toBe(0)
  })

  it('chave recusada pelo Google cai para o local', async () => {
    // O caso mais provável na vida real: a pessoa colou a chave errada.
    const local = await servidor(() => ({ json: { text: 'o local cobriu' } }))
    const gemini = await servidor(() => ({ status: 401, json: { error: { message: 'API key not valid' } } }))
    aFechar.push(local.fechar, gemini.fechar)

    const m = montar(local.port, gemini.endpoint, 'gemini')
    m.configs['gemini'] = { apiKey: 'k-errada' }

    const r = await createTranscriptionService(m.ports).transcribe(PEDIDO)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.engineId).toBe('local')
  })

  it('resposta em formato inesperado NÃO vira ditado vazio', async () => {
    // Era o defeito da versão em WebSocket: transcrição vazia conta como
    // sucesso, então o ditado sumia e o local nunca era acionado.
    const local = await servidor(() => ({ json: { text: 'o local cobriu' } }))
    const gemini = await servidor(() => ({ json: { candidates: [{ content: 'forma antiga' }] } }))
    aFechar.push(local.fechar, gemini.fechar)

    const m = montar(local.port, gemini.endpoint, 'gemini')
    m.configs['gemini'] = { apiKey: 'k-de-teste' }

    const r = await createTranscriptionService(m.ports).transcribe(PEDIDO)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.engineId).toBe('local')
      expect(r.text).toBe('O local cobriu')
    }
  })

  it('cota esgotada pula para o local sem gastar a chamada', async () => {
    const local = await servidor(() => ({ json: { text: 'local de novo' } }))
    const gemini = await servidor(() => ({ json: { output_text: 'nunca' } }))
    aFechar.push(local.fechar, gemini.fechar)

    const m = montar(local.port, gemini.endpoint, 'gemini')
    m.configs['gemini'] = { apiKey: 'k-de-teste' }
    m.quotas['gemini'] = {
      used: 1500, limit: 1500, remaining: 0, percent: 100,
      exhausted: true, period: 'day', windowKey: '2026-07-28', rolledOver: false
    }

    const r = await createTranscriptionService(m.ports).transcribe(PEDIDO)
    if (r.ok) expect(r.engineId).toBe('local')
    expect(m.used).toEqual(['local'])
    expect(gemini.chamadas()).toBe(0)
  })
})

describe('os dois falharem', () => {
  it('devolve o motivo de cada um, sem gravar nada', async () => {
    const local = await servidor(() => ({ status: 500, json: {} }))
    aFechar.push(local.fechar)

    const m = montar(local.port, GEMINI_MORTO, 'gemini')
    m.configs['gemini'] = { apiKey: 'k-de-teste' }

    const r = await createTranscriptionService(m.ports).transcribe(PEDIDO)
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.attempts.map((a) => a.engineId)).toEqual(['gemini', 'local'])
      expect(r.attempts[1]?.reason).toContain('HTTP 500')
    }
    expect(m.saved).toEqual([])
    expect(m.used).toEqual([])
  })
})
