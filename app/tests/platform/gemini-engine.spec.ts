import { createServer, type Server } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildPrompt,
  buildRequestBody,
  createGeminiEngine,
  extractText,
  GEMINI_ENGINE_ID,
  askGemini,
  MAX_AUDIO_BYTES,
  reasonForStatus
} from '../../src/platform/engines/gemini-engine'
import {
  validateEngineDefinition,
  type BatchEngine,
  type TranscribeContext
} from '../../src/core/engines/engine-registry'

const AUDIO = new Uint8Array([1, 2, 3, 4])
const CONTEXTO: TranscribeContext = { language: 'pt', prompt: 'Supabase, Fala.AI' }
const CHAVE = 'chave-de-teste-nao-e-real'

interface Recebido {
  readonly corpo: string
  readonly cabecalhos: Record<string, string | string[] | undefined>
  readonly url: string
}

/** Servidor HTTP real numa porta livre — nada de dublê de fetch. */
async function servidorFalso(handler: () => { status?: number; json?: unknown; texto?: string }) {
  const recebidos: Recebido[] = []
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      recebidos.push({
        corpo: Buffer.concat(chunks).toString('utf8'),
        cabecalhos: req.headers,
        url: req.url ?? ''
      })
      const r = handler()
      res.writeHead(r.status ?? 200, { 'content-type': 'application/json' })
      res.end(r.texto ?? JSON.stringify(r.json ?? {}))
    })
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  return {
    endpoint: `http://127.0.0.1:${port}/v1beta/interactions`,
    recebidos,
    fechar: () => new Promise<void>((resolve) => { server.close(() => resolve()) })
  }
}

let fechar: (() => Promise<void>) | null = null
afterEach(async () => {
  await fechar?.()
  fechar = null
})

function instancia(endpoint: string, extra = {}): BatchEngine {
  const definition = createGeminiEngine({ endpoint, ...extra })
  const engine = definition.create({ apiKey: CHAVE })
  if (engine.mode !== 'batch') throw new Error('o motor do Gemini deve ser de lote')
  return engine
}

describe('a forma do pedido', () => {
  it('manda o áudio como WAV em base64, com o prompt junto', async () => {
    const s = await servidorFalso(() => ({ json: { output_text: 'bom dia' } }))
    fechar = s.fechar

    await instancia(s.endpoint).transcribe(AUDIO, CONTEXTO)

    const corpo = JSON.parse(s.recebidos[0]?.corpo ?? '{}')
    expect(corpo.input?.[1]?.mime_type).toBe('audio/wav')
    expect(corpo.input?.[1]?.data).toBe(Buffer.from(AUDIO).toString('base64'))
    expect(corpo.input?.[0]?.type).toBe('text')
  })

  it('A CHAVE VAI NO CABEÇALHO, NUNCA NA URL', async () => {
    // Chave em query string vaza em log de proxy, em histórico e em relatório de
    // erro. É o vazamento mais fácil de cometer e o mais difícil de perceber.
    const s = await servidorFalso(() => ({ json: { output_text: 'ok' } }))
    fechar = s.fechar

    await instancia(s.endpoint).transcribe(AUDIO, CONTEXTO)

    const r = s.recebidos[0]
    expect(r?.cabecalhos['x-goog-api-key']).toBe(CHAVE)
    expect(r?.url).not.toContain(CHAVE)
    expect(r?.url).not.toContain('key=')
  })

  it('a chave também não vaza para dentro do CORPO', async () => {
    // O cabeçalho é o lugar certo; o corpo não é. Uma interpolação acidental no
    // prompt mandaria a chave junto do áudio, e o corpo é o que aparece em
    // mensagem de erro de 400 — que a pessoa lê na tela.
    const s = await servidorFalso(() => ({ json: { output_text: 'ok' } }))
    fechar = s.fechar

    await instancia(s.endpoint).transcribe(AUDIO, CONTEXTO)
    expect(s.recebidos[0]?.corpo).not.toContain(CHAVE)
  })

  it('o modelo pedido é o que vai no corpo', async () => {
    const s = await servidorFalso(() => ({ json: { output_text: 'ok' } }))
    fechar = s.fechar

    await instancia(s.endpoint, { model: 'modelo-x' }).transcribe(AUDIO, CONTEXTO)
    expect(JSON.parse(s.recebidos[0]?.corpo ?? '{}').model).toBe('modelo-x')
  })
})

describe('o prompt', () => {
  it('proíbe comentário — senão a frase de abertura vai para o documento', () => {
    const p = buildPrompt(CONTEXTO).toLowerCase()
    expect(p).toContain('apenas')
    expect(p).toContain('sem coment')
  })

  it('proíbe resumir, corrigir e traduzir', () => {
    const p = buildPrompt(CONTEXTO).toLowerCase()
    expect(p).toContain('não resuma')
    expect(p).toContain('não traduza')
  })

  it('declara o idioma quando ele é conhecido', () => {
    expect(buildPrompt({ language: 'pt', prompt: '' })).toContain('português')
    expect(buildPrompt({ language: 'en', prompt: '' })).toContain('inglês')
  })

  it('idioma automático NÃO declara idioma nenhum', () => {
    // Dizer "está em português" para um áudio em inglês faria o modelo traduzir.
    const p = buildPrompt({ language: 'auto', prompt: '' })
    expect(p).not.toContain('português')
    expect(p).not.toContain('inglês')
  })

  it('os termos do vocabulário entram como pista de grafia', () => {
    expect(buildPrompt(CONTEXTO)).toContain('Supabase, Fala.AI')
  })

  it('vocabulário vazio não deixa uma linha órfã', () => {
    expect(buildPrompt({ language: 'pt', prompt: '   ' })).not.toContain('Grafias')
  })
})

describe('a resposta', () => {
  it('o texto sai aparado', async () => {
    const s = await servidorFalso(() => ({ json: { output_text: '  bom dia  ' } }))
    fechar = s.fechar

    const r = await instancia(s.endpoint).transcribe(AUDIO, CONTEXTO)
    expect(r.text).toBe('bom dia')
    expect(r.engineId).toBe(GEMINI_ENGINE_ID)
  })

  it('formato inesperado LANÇA, e a mensagem mostra o que veio', () => {
    // Devolver vazio contaria como sucesso e o ditado sumiria sem acionar o
    // motor de reserva. E este caminho nunca foi exercitado contra o servidor de
    // verdade — a amostra no erro é o que diz onde a forma divergiu.
    expect(() => extractText({ candidates: [{ content: 'oi' }] }))
      .toThrow(/output_text/)
  })

  it('erro estruturado do Google vira mensagem legível', () => {
    expect(() => extractText({ error: { message: 'API key not valid' } }))
      .toThrow(/API key not valid/)
  })

  it('resposta que não é objeto não explode com TypeError', () => {
    expect(() => extractText('texto solto')).toThrow(/formato que não sei ler/)
  })

  it('transcrição vazia é vazia, não erro', async () => {
    // Silêncio é sucesso — a regra vale para todo motor.
    const s = await servidorFalso(() => ({ json: { output_text: '' } }))
    fechar = s.fechar

    expect((await instancia(s.endpoint).transcribe(AUDIO, CONTEXTO)).text).toBe('')
  })
})

describe('quando dá errado', () => {
  it('cada status vira um recado que diz o que fazer', () => {
    expect(reasonForStatus(401, '', 'm')).toMatch(/chave/i)
    expect(reasonForStatus(403, '', 'm')).toMatch(/chave/i)
    expect(reasonForStatus(404, '', 'gemini-x')).toContain('gemini-x')
    expect(reasonForStatus(429, '', 'm')).toMatch(/cota/i)
    expect(reasonForStatus(503, '', 'm')).toMatch(/problema/)
  })

  it('o 400 carrega o corpo — é o que diz qual campo o Google não aceitou', () => {
    expect(reasonForStatus(400, 'Invalid value at input[1].mime_type', 'm'))
      .toContain('mime_type')
  })

  it('HTTP de erro vira exceção, não texto vazio', async () => {
    const s = await servidorFalso(() => ({ status: 429, json: {} }))
    fechar = s.fechar

    await expect(instancia(s.endpoint).transcribe(AUDIO, CONTEXTO)).rejects.toThrow(/cota/i)
  })

  it('sem chave cadastrada, falha ANTES de gastar rede', async () => {
    const s = await servidorFalso(() => ({ json: { output_text: 'nunca' } }))
    fechar = s.fechar

    const engine = createGeminiEngine({ endpoint: s.endpoint }).create({})
    if (engine.mode !== 'batch') throw new Error('lote')

    await expect(engine.transcribe(AUDIO, CONTEXTO)).rejects.toThrow(/chave/i)
    expect(s.recebidos).toHaveLength(0)
  })

  it('áudio grande demais falha com a razão, sem mandar', async () => {
    // Mandar renderia um 400 falando de bytes, e a pessoa não faz ideia de
    // quantos bytes tem o que ela falou.
    const s = await servidorFalso(() => ({ json: { output_text: 'nunca' } }))
    fechar = s.fechar

    const enorme = new Uint8Array(MAX_AUDIO_BYTES + 1)
    await expect(instancia(s.endpoint).transcribe(enorme, CONTEXTO)).rejects.toThrow(/longo demais/)
    expect(s.recebidos).toHaveLength(0)
  })
})

describe('definição do motor', () => {
  const definition = createGeminiEngine()

  it('é válida para o registro', () => {
    expect(validateEngineDefinition(definition)).toEqual([])
  })

  it('é de LOTE — o caminho de streaming não existe no app', () => {
    // Era `streaming`, e o serviço abria e fechava um motor de streaming sem
    // mandar o áudio: todo ditado voltava vazio e sumia sem erro.
    expect(definition.mode).toBe('batch')
  })

  it('declara que o áudio SAI da máquina', () => {
    // A etiqueta de privacidade da tela sai daqui. Errar isto é mentir na
    // interface sobre para onde vai a voz da pessoa.
    expect(definition.leavesMachine).toBe(true)
  })

  it('a chave é campo secreto e obrigatório', () => {
    const campo = definition.fields?.find((f) => f.key === 'apiKey')
    expect(campo?.kind).toBe('secret')
    expect(campo?.required).toBe(true)
  })

  it('cai para o motor local quando falha', () => {
    expect(definition.fallback).toBe('local')
  })

  it('a cota bate com o plano gratuito do Google', () => {
    expect(definition.quota).toMatchObject({ limit: 1500, period: 'day' })
  })

  it('a definição não carrega chave nenhuma', () => {
    // "apiKey" aparece como NOME de campo, que é o esperado. O que não pode
    // aparecer é VALOR de chave.
    expect(JSON.stringify(definition)).not.toContain(CHAVE)
  })
})

describe('o corpo montado', () => {
  it('tem a ordem texto-depois-áudio', () => {
    const corpo = JSON.parse(buildRequestBody('m', 'QUJD', 'transcreva'))
    expect(corpo.input.map((i: { type: string }) => i.type)).toEqual(['text', 'audio'])
  })
})

describe('chamada de texto (estruturação de reunião)', () => {
  it('manda só texto, sem bloco de áudio', async () => {
    const s = await servidorFalso(() => ({ json: { output_text: '## Decisões\n- fecha dia dez' } }))
    fechar = s.fechar

    const r = await askGemini(CHAVE, 'organize isto', { endpoint: s.endpoint })

    const corpo = JSON.parse(s.recebidos[0]?.corpo ?? '{}')
    expect(corpo.input).toHaveLength(1)
    expect(corpo.input[0]).toMatchObject({ type: 'text', text: 'organize isto' })
    expect(r).toContain('Decisões')
  })

  it('a chave vai no cabeçalho aqui também', async () => {
    const s = await servidorFalso(() => ({ json: { output_text: 'ok' } }))
    fechar = s.fechar

    await askGemini(CHAVE, 'x', { endpoint: s.endpoint })
    expect(s.recebidos[0]?.cabecalhos['x-goog-api-key']).toBe(CHAVE)
    expect(s.recebidos[0]?.url).not.toContain(CHAVE)
  })

  it('reaproveita a leitura de erro do motor', async () => {
    const s = await servidorFalso(() => ({ status: 429, json: {} }))
    fechar = s.fechar

    await expect(askGemini(CHAVE, 'x', { endpoint: s.endpoint })).rejects.toThrow(/cota/i)
  })

  it('sem chave, falha antes de gastar rede', async () => {
    const s = await servidorFalso(() => ({ json: { output_text: 'nunca' } }))
    fechar = s.fechar

    await expect(askGemini('  ', 'x', { endpoint: s.endpoint })).rejects.toThrow(/chave/i)
    expect(s.recebidos).toHaveLength(0)
  })

  it('resposta em formato inesperado lança, não devolve vazio', async () => {
    const s = await servidorFalso(() => ({ json: { candidates: [] } }))
    fechar = s.fechar

    await expect(askGemini(CHAVE, 'x', { endpoint: s.endpoint })).rejects.toThrow(/output_text/)
  })
})
