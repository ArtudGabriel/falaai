// Motor remoto: Google Gemini, por HTTP.
//
// POR QUE NÃO É MAIS A LIVE API POR WEBSOCKET
//
// A versão anterior falava `bidiGenerateContent` — a API de CONVERSA em tempo
// real. Isso custava um handshake, gestão de turno, uma instrução de sistema
// implorando ao modelo que ficasse calado, e uma resposta em áudio que ninguém
// lia e que consumia cota.
//
// E não servia para o nosso acesso. Quando este motor é chamado o áudio JÁ
// ACABOU: o renderer entrega o ditado inteiro de uma vez, e streaming durante a
// fala não existe no app. Usar uma API de tempo real para transcrever um arquivo
// pagava toda a complexidade sem usar nada dela.
//
// Duas coisas concretas estavam erradas, e as duas só apareceram conferindo o
// protocolo contra a documentação:
//
//   - `speechState` NÃO EXISTE na API. Metade da condição que decidia "a fala
//     acabou" comparava um campo fantasma com uma string.
//   - o motor era `mode: 'streaming'`, e o serviço abria e fechava um motor de
//     streaming SEM MANDAR O ÁUDIO. Escolher o Gemini fazia todo ditado voltar
//     vazio — e vazio conta como sucesso, então o ditado sumia sem erro e sem
//     cair para o motor local.
//
// A API de interações aceita `audio/wav` direto, que é exatamente o que o app já
// produz. Uma requisição, uma resposta, sem conversão no meio.

import type {
  BatchEngine,
  EngineDefinition,
  TranscribeContext,
  TranscriptionResult
} from '../../core/engines/engine-registry'

export const GEMINI_ENGINE_ID = 'gemini'

const DEFAULT_MODEL = 'gemini-3.6-flash'
const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/interactions'
const DEFAULT_TIMEOUT_MS = 60_000

/**
 * Teto do áudio cru.
 *
 * O limite da API é 20 MB para a requisição INTEIRA, e base64 infla em um terço.
 * 14 MB de WAV viram ~18,7 MB codificados, deixando margem para o texto do
 * pedido. A 32 kB/s são uns sete minutos de fala — muito além de um ditado, e o
 * modo reunião já corta em trechos de vinte segundos.
 */
export const MAX_AUDIO_BYTES = 14 * 1024 * 1024

export interface GeminiOptions {
  readonly model?: string
  /** Injetável para o teste apontar para um servidor falso. */
  readonly fetchImpl?: typeof fetch
  readonly endpoint?: string
  readonly timeoutMs?: number
}

/**
 * O pedido de transcrição.
 *
 * Diz explicitamente para NÃO comentar. Sem isso o modelo às vezes devolve
 * "Aqui está a transcrição:" antes do texto — e essa frase iria parar no
 * documento da pessoa, colada junto.
 */
export function buildPrompt(context: TranscribeContext): string {
  const linhas = [
    'Transcreva exatamente a fala deste áudio.',
    'Responda APENAS com a transcrição: sem introdução, sem comentário, sem aspas.',
    'Não resuma, não corrija a gramática, não traduza.'
  ]

  if (context.language !== 'auto') {
    linhas.push(`O áudio está em ${context.language === 'pt' ? 'português' : 'inglês'}.`)
  }

  // Os termos entram como pista de grafia. Isto NÃO substitui a correção no
  // pipeline: numa medição anterior, contra a Live API, o glossário foi ignorado
  // palavra por palavra. Aqui o caminho é outro — um modelo de texto lendo áudio,
  // não um ASR dedicado — e a pista costuma pegar. Mas quem garante é o pipeline.
  if (context.prompt.trim() !== '') {
    linhas.push(`Grafias corretas de termos que podem aparecer: ${context.prompt}`)
  }

  return linhas.join('\n')
}

export function buildRequestBody(model: string, audioBase64: string, prompt: string): string {
  return JSON.stringify({
    model,
    input: [
      { type: 'text', text: prompt },
      { type: 'audio', data: audioBase64, mime_type: 'audio/wav' }
    ]
  })
}

interface RespostaGemini {
  output_text?: unknown
  error?: { message?: unknown }
}

/**
 * Extrai o texto, ou explica o que veio no lugar.
 *
 * LANÇA em vez de devolver vazio: vazio conta como SUCESSO no serviço de
 * transcrição, e uma resposta em formato inesperado viraria um ditado que some
 * sem explicação e sem acionar o motor de reserva.
 *
 * A mensagem carrega um pedaço do corpo justamente porque este caminho nunca foi
 * exercitado contra o servidor de verdade — se a forma divergir, o primeiro erro
 * já diz em quê.
 */
export function extractText(corpo: unknown): string {
  if (typeof corpo !== 'object' || corpo === null) {
    throw new Error('o Google respondeu num formato que não sei ler')
  }

  const resposta = corpo as RespostaGemini

  if (resposta.error !== undefined) {
    const mensagem = typeof resposta.error.message === 'string'
      ? resposta.error.message
      : 'erro sem descrição'
    throw new Error(`o Google recusou: ${mensagem}`)
  }

  if (typeof resposta.output_text !== 'string') {
    const amostra = JSON.stringify(corpo).slice(0, 200)
    throw new Error(`a resposta do Google não trouxe "output_text" — veio: ${amostra}`)
  }

  return resposta.output_text.trim()
}

/** Base64 sem estourar a pilha: `btoa` sobre um spread de 14 MB derruba o processo. */
function paraBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')
}

export function reasonForStatus(status: number, corpo: string, model: string): string {
  if (status === 400) return `o Google recusou o pedido (400). ${corpo.slice(0, 160)}`
  if (status === 401 || status === 403) {
    return 'a chave da API foi recusada. Confira em Preferências → Transcrição.'
  }
  if (status === 404) {
    return `o modelo "${model}" não foi encontrado — ele pode ter sido descontinuado.`
  }
  if (status === 429) return 'a cota gratuita do Google foi atingida. Ela volta amanhã.'
  if (status >= 500) return `o Google está com problema (HTTP ${status}). Tente de novo.`
  return `o Google respondeu HTTP ${status}`
}

/**
 * Uma chamada de TEXTO ao mesmo modelo.
 *
 * Serve à estruturação de reunião: entra a transcrição com o preset, sai o texto
 * organizado. Reaproveita o endpoint, o cabeçalho de chave e a leitura de erro do
 * motor de transcrição — é a mesma API, sem o áudio.
 *
 * Fica neste arquivo, e não num módulo próprio, porque duplicar o tratamento de
 * status e de resposta em dois lugares é como um deles fica para trás quando o
 * Google mudar alguma coisa.
 */
export async function askGemini(
  apiKey: string,
  prompt: string,
  options: GeminiOptions = {}
): Promise<string> {
  const model = options.model ?? DEFAULT_MODEL
  const endpoint = options.endpoint ?? ENDPOINT
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const doFetch = options.fetchImpl ?? fetch

  if (apiKey.trim() === '') {
    throw new Error('nenhuma chave da API foi cadastrada para o Google')
  }

  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), timeoutMs)

  try {
    const resposta = await doFetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({ model, input: [{ type: 'text', text: prompt }] }),
      signal: abort.signal
    })

    if (!resposta.ok) {
      const corpo = await resposta.text().catch(() => '')
      throw new Error(reasonForStatus(resposta.status, corpo, model))
    }

    return extractText(await resposta.json())
  } catch (thrown) {
    if (thrown instanceof Error && thrown.name === 'AbortError') {
      throw new Error(`o Google não respondeu em ${Math.round(timeoutMs / 1000)}s`)
    }
    throw thrown
  } finally {
    clearTimeout(timer)
  }
}

export function createGeminiEngine(options: GeminiOptions = {}): EngineDefinition {
  const model = options.model ?? DEFAULT_MODEL
  const endpoint = options.endpoint ?? ENDPOINT
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const doFetch = options.fetchImpl ?? fetch

  function makeInstance(apiKey: string): BatchEngine {
    async function transcribe(audio: Uint8Array, context: TranscribeContext): Promise<TranscriptionResult> {
      if (apiKey.trim() === '') {
        throw new Error('nenhuma chave da API foi cadastrada para o Google')
      }
      if (audio.byteLength > MAX_AUDIO_BYTES) {
        // Falhar aqui, com a razão, em vez de mandar e receber um 400 que fala
        // de bytes em vez de falar de duração.
        throw new Error('este ditado é longo demais para o Google. O motor local não tem esse limite.')
      }

      // AbortController e não só um timeout de fetch: sem abortar, um servidor
      // que aceitou a conexão e travou deixaria o ditado pendurado para sempre.
      const abort = new AbortController()
      const timer = setTimeout(() => abort.abort(), timeoutMs)

      try {
        const resposta = await doFetch(endpoint, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            // No CABEÇALHO, nunca na URL: chave em query string vaza em log de
            // proxy, em histórico de navegação e em relatório de erro.
            'x-goog-api-key': apiKey
          },
          body: buildRequestBody(model, paraBase64(audio), buildPrompt(context)),
          signal: abort.signal
        })

        if (!resposta.ok) {
          const corpo = await resposta.text().catch(() => '')
          throw new Error(reasonForStatus(resposta.status, corpo, model))
        }

        return { text: extractText(await resposta.json()), engineId: GEMINI_ENGINE_ID }
      } catch (thrown) {
        if (thrown instanceof Error && thrown.name === 'AbortError') {
          throw new Error(`o Google não respondeu em ${Math.round(timeoutMs / 1000)}s`)
        }
        throw thrown
      } finally {
        clearTimeout(timer)
      }
    }

    return { mode: 'batch', transcribe }
  }

  return {
    id: GEMINI_ENGINE_ID,
    name: 'Google Gemini',
    description: 'Responde mais rápido e erra menos. Precisa de uma chave gratuita do Google.',
    mode: 'batch',
    leavesMachine: true,
    fields: [{
      key: 'apiKey',
      label: 'Chave da API',
      kind: 'secret',
      required: true,
      help: 'Pegue em aistudio.google.com → Get API key. É gratuita.'
    }],
    quota: {
      limit: 1500,
      period: 'day',
      note: 'Limite do plano gratuito do Google no momento em que isto foi escrito.'
    },
    fallback: 'local',
    create: (config) => makeInstance(config.apiKey ?? '')
  }
}
