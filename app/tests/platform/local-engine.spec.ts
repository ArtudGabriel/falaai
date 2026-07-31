import { createServer, type Server } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { createLocalEngine, joinSegments, LOCAL_ENGINE_ID } from '../../src/platform/engines/local-engine'
import { validateEngineDefinition, type BatchEngine } from '../../src/core/engines/engine-registry'

const CONTEXTO = { language: 'pt', prompt: 'Termos: Supabase.' }
const AUDIO = new Uint8Array([1, 2, 3, 4])

/** Servidor HTTP real numa porta livre — nada de dublê de fetch. */
async function servidorFalso(handler: (body: string) => { status?: number; json?: unknown; hang?: boolean }) {
  const recebidos: string[] = []
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      recebidos.push(body)
      const resposta = handler(body)
      if (resposta.hang === true) return // nunca responde, de propósito
      res.writeHead(resposta.status ?? 200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(resposta.json ?? {}))
    })
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  return {
    port,
    recebidos,
    fechar: () => new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

let fechar: (() => Promise<void>) | null = null
afterEach(async () => {
  await fechar?.()
  fechar = null
})

function instancia(port: number, extra = {}): BatchEngine {
  const definition = createLocalEngine({ port, ...extra })
  const engine = definition.create({})
  if (engine.mode !== 'batch') throw new Error('o motor local deve ser de lote')
  return engine
}

describe('joinSegments — a palavra quebrada no meio', () => {
  it('concatena os segmentos CRUS, sem separador', () => {
    // O whisper corta por token: "automatizar" volta como "...automat"+"izar".
    // Juntar com espaço produzia "automat izar"; com \n->espaço, o mesmo.
    expect(joinSegments({ segments: [{ text: ' vou automat' }, { text: 'izar isso' }] }))
      .toBe('vou automatizar isso')
  })

  it('preserva o espaço que o próprio segmento traz', () => {
    expect(joinSegments({ segments: [{ text: 'bom' }, { text: ' dia' }] })).toBe('bom dia')
  })

  it('cai no campo text quando não há segmentos', () => {
    expect(joinSegments({ text: '  oi tudo bem  ' })).toBe('oi tudo bem')
  })

  it('resposta vazia devolve string vazia', () => {
    expect(joinSegments({})).toBe('')
    expect(joinSegments({ segments: [] })).toBe('')
  })
})

describe('conversa HTTP com o servidor', () => {
  it('transcreve e devolve o texto montado dos segmentos', async () => {
    const s = await servidorFalso(() => ({ json: { segments: [{ text: 'bom' }, { text: ' dia' }] } }))
    fechar = s.fechar

    const r = await instancia(s.port).transcribe(AUDIO, CONTEXTO)
    expect(r.text).toBe('bom dia')
    expect(r.engineId).toBe(LOCAL_ENGINE_ID)
  })

  it('pede verbose_json — é o que traz os segmentos', async () => {
    // Sem isso só vem `.text`, e volta o problema da palavra quebrada.
    const s = await servidorFalso(() => ({ json: { text: 'oi' } }))
    fechar = s.fechar

    await instancia(s.port).transcribe(AUDIO, CONTEXTO)
    expect(s.recebidos[0]).toContain('verbose_json')
  })

  it('manda idioma e prompt de viés', async () => {
    const s = await servidorFalso(() => ({ json: { text: 'oi' } }))
    fechar = s.fechar

    await instancia(s.port).transcribe(AUDIO, CONTEXTO)
    expect(s.recebidos[0]).toContain('Termos: Supabase.')
    expect(s.recebidos[0]).toContain('pt')
  })

  it('prompt vazio não é enviado', async () => {
    const s = await servidorFalso(() => ({ json: { text: 'oi' } }))
    fechar = s.fechar

    await instancia(s.port).transcribe(AUDIO, { language: 'pt', prompt: '   ' })
    expect(s.recebidos[0]).not.toContain('name="prompt"')
  })
})

describe('falhas viram mensagem legível', () => {
  it('HTTP de erro diz o código', async () => {
    const s = await servidorFalso(() => ({ status: 500, json: {} }))
    fechar = s.fechar

    await expect(instancia(s.port).transcribe(AUDIO, CONTEXTO)).rejects.toThrow(/HTTP 500/)
  })

  it('servidor que trava é abortado, não fica pendurado', async () => {
    // Sem o AbortController, um servidor que aceita a conexão e nunca responde
    // deixaria o ditado preso para sempre — o usuário só veria o app parado.
    const s = await servidorFalso(() => ({ hang: true }))
    fechar = s.fechar

    await expect(instancia(s.port, { timeoutMs: 150 }).transcribe(AUDIO, CONTEXTO))
      .rejects.toThrow(/não respondeu/)
  })

  it('porta fechada falha rápido em vez de travar', async () => {
    // Porta 1 nunca tem servidor.
    await expect(instancia(1, { timeoutMs: 2000 }).transcribe(AUDIO, CONTEXTO)).rejects.toThrow()
  })
})

describe('o áudio vai como está', () => {
  it('manda os bytes recebidos, sem conversão no meio', async () => {
    // A conversão para WAV 16 kHz acontece no renderer, com o decodificador do
    // Chromium. Um conversor AQUI significaria ffmpeg no instalador e um
    // processo novo por ditado.
    const s = await servidorFalso(() => ({ json: { text: 'ok' } }))
    fechar = s.fechar

    await instancia(s.port).transcribe(AUDIO, CONTEXTO)

    const corpo = s.recebidos[0] ?? ''
    expect(corpo).toContain('filename="audio.wav"')
    // Os quatro bytes de AUDIO, na ordem, dentro do multipart.
    expect(corpo).toContain(String.fromCharCode(1, 2, 3, 4))
  })
})

describe('definição do motor', () => {
  const definition = createLocalEngine()

  it('é válida para o registro', () => {
    expect(validateEngineDefinition(definition)).toEqual([])
  })

  it('declara que o áudio NÃO sai da máquina', () => {
    // 127.0.0.1 é um processo na mesma máquina, não a rede.
    expect(definition.leavesMachine).toBe(false)
  })

  it('não exige configuração nenhuma', () => {
    expect(definition.fields ?? []).toEqual([])
  })

  it('não tem cota — é o motor de sempre', () => {
    expect(definition.quota).toBeUndefined()
  })
})
