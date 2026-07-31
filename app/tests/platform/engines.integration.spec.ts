import { createServer, type Server } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { registerEngines } from '../../src/platform/engines/register-engines'
import { createTranscriptionService, type TranscriptionPorts } from '../../src/core/engines/transcription-service'
import type { SocketLike } from '../../src/platform/engines/gemini-engine'
import type { QuotaState } from '../../src/core/engines/quota'
import type { VocabularyTerm } from '../../src/core/text/vocabulary'

// Integração de verdade entre as duas sprints: o serviço que orquestra
// (Sprint 1) acionando os adaptadores reais (Sprint 2). O whisper é um servidor
// HTTP de verdade numa porta livre; o Gemini é um dublê de socket, porque falar
// com o Google exigiria chave e custaria cota.

const AUDIO = new Uint8Array([1, 2, 3])
const PEDIDO = { audio: AUDIO, durationMs: 3000 }

async function whisperFalso(responder: () => { status?: number; json?: unknown }) {
  const server: Server = createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      const r = responder()
      res.writeHead(r.status ?? 200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(r.json ?? {}))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  return {
    port: typeof address === 'object' && address !== null ? address.port : 0,
    fechar: () => new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

/** Socket que nunca abre — simula o Google fora do ar. */
function socketQueFalha(): SocketLike {
  const socket: SocketLike = {
    send: () => {},
    close: () => {},
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null
  }
  setTimeout(() => socket.onerror?.call(null, {}), 0)
  return socket
}

/** Socket que responde com um transcrito e sinaliza o fim. */
function socketQueResponde(texto: string): SocketLike {
  const socket: SocketLike = {
    send: (data) => {
      if (String(data).includes('audioStreamEnd')) {
        setTimeout(() => {
          socket.onmessage?.call(null, {
            data: JSON.stringify({ serverContent: { inputTranscription: { text: texto } } })
          })
          socket.onmessage?.call(null, {
            data: JSON.stringify({ serverContent: { speechState: 'NON_SPEECH' } })
          })
        }, 0)
      }
    },
    close: () => {},
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null
  }
  setTimeout(() => socket.onopen?.call(null, {}), 0)
  return socket
}

interface Montagem {
  ports: TranscriptionPorts
  saved: Array<Record<string, unknown>>
  used: string[]
  quotas: Record<string, QuotaState | null>
  configs: Record<string, Record<string, string>>
  selected: string
  vocabulary: VocabularyTerm[]
}

function montar(port: number, criarSocket: () => SocketLike, selecionado: string): Montagem {
  const registry = registerEngines({
    local: { port, timeoutMs: 3000 },
    gemini: { createSocket: criarSocket, openTimeoutMs: 300, finishTimeoutMs: 500 }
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

let fechar: (() => Promise<void>) | null = null
afterEach(async () => {
  await fechar?.()
  fechar = null
})

describe('motor local de ponta a ponta', () => {
  it('transcreve, aplica vocabulário e grava', async () => {
    const s = await whisperFalso(() => ({ json: { segments: [{ text: 'subi no git hub' }] } }))
    fechar = s.fechar

    const m = montar(s.port, () => socketQueResponde('x'), 'local')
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
    const s = await whisperFalso(() => ({
      json: { segments: [{ text: 'vou automat' }, { text: 'izar isso' }] }
    }))
    fechar = s.fechar

    const r = await createTranscriptionService(montar(s.port, () => socketQueResponde('x'), 'local').ports)
      .transcribe(PEDIDO)
    if (r.ok) expect(r.text).toBe('Vou automatizar isso')
  })
})

describe('Gemini caindo para o local — o caminho que mais importa', () => {
  it('sem chave, o Gemini é pulado e o local assume', async () => {
    const s = await whisperFalso(() => ({ json: { text: 'o local salvou' } }))
    fechar = s.fechar

    const m = montar(s.port, () => socketQueFalha(), 'gemini') // configs['gemini'] vazio

    const r = await createTranscriptionService(m.ports).transcribe(PEDIDO)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.engineId).toBe('local')
      expect(r.fellBackFrom).toEqual(['gemini'])
    }
    // Cota do Gemini NÃO foi consumida: ele nem chegou a ser chamado.
    expect(m.used).toEqual(['local'])
  })

  it('com chave mas conexão falhando, também cai para o local', async () => {
    const s = await whisperFalso(() => ({ json: { text: 'o local salvou de novo' } }))
    fechar = s.fechar

    const m = montar(s.port, () => socketQueFalha(), 'gemini')
    m.configs['gemini'] = { apiKey: 'k-valida' }

    const r = await createTranscriptionService(m.ports).transcribe(PEDIDO)
    if (r.ok) {
      expect(r.engineId).toBe('local')
      expect(r.fellBackFrom).toEqual(['gemini'])
    }
  })

  it('com chave e conexão boa, o Gemini responde e o local nem é tocado', async () => {
    const s = await whisperFalso(() => {
      throw new Error('o local não deveria ter sido chamado')
    })
    fechar = s.fechar

    const m = montar(s.port, () => socketQueResponde('resposta do gemini'), 'gemini')
    m.configs['gemini'] = { apiKey: 'k-valida' }

    const r = await createTranscriptionService(m.ports).transcribe(PEDIDO)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.text).toBe('Resposta do gemini')
      expect(r.engineId).toBe('gemini')
      expect(r.fellBackFrom).toEqual([])
    }
    expect(m.used).toEqual(['gemini'])
  })

  it('cota esgotada pula para o local sem gastar a chamada', async () => {
    const s = await whisperFalso(() => ({ json: { text: 'local de novo' } }))
    fechar = s.fechar

    const m = montar(s.port, () => socketQueResponde('nunca'), 'gemini')
    m.configs['gemini'] = { apiKey: 'k-valida' }
    m.quotas['gemini'] = {
      used: 1500, limit: 1500, remaining: 0, percent: 100,
      exhausted: true, period: 'day', windowKey: '2026-07-28', rolledOver: false
    }

    const r = await createTranscriptionService(m.ports).transcribe(PEDIDO)
    if (r.ok) expect(r.engineId).toBe('local')
    expect(m.used).toEqual(['local'])
  })
})

describe('os dois falharem', () => {
  it('devolve o motivo de cada um, sem gravar nada', async () => {
    const s = await whisperFalso(() => ({ status: 500, json: {} }))
    fechar = s.fechar

    const m = montar(s.port, () => socketQueFalha(), 'gemini')
    m.configs['gemini'] = { apiKey: 'k-valida' }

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
