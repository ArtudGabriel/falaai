// Motor remoto: Google Gemini Live, por WebSocket.
//
// ⚠️ O PROTOCOLO ABAIXO PRECISA DE VERIFICAÇÃO COM CHAVE REAL.
//
// Ele está escrito contra o formato documentado do `bidiGenerateContent`. Numa
// implementação anterior contra esta mesma API, três de quatro suposições que eu
// tinha sobre o protocolo estavam desatualizadas, e isso só apareceu conectando
// de verdade. Os testes aqui provam o ENQUADRAMENTO — que mandamos o que
// pretendemos mandar e lemos o que pretendemos ler — não que o Google aceite.
//
// O construtor do socket entra por parâmetro justamente para isso: o teste passa
// um dublê e exercita a conversa inteira sem chave, sem rede e sem custo.

import type {
  EngineDefinition,
  StreamingEngine,
  TranscribeContext,
  TranscriptionResult
} from '../../core/engines/engine-registry'

export const GEMINI_ENGINE_ID = 'gemini'
const DEFAULT_MODEL = 'models/gemini-3.1-flash-live-preview'
const ENDPOINT = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent'
const DEFAULT_OPEN_TIMEOUT_MS = 10_000
const DEFAULT_FINISH_TIMEOUT_MS = 15_000

/** Só o que usamos de um WebSocket, para o teste poder substituir. */
export interface SocketLike {
  send(data: string): void
  close(): void
  onopen: ((this: unknown, event: unknown) => void) | null
  onmessage: ((this: unknown, event: { data: unknown }) => void) | null
  onerror: ((this: unknown, event: unknown) => void) | null
  onclose: ((this: unknown, event: unknown) => void) | null
}

export type SocketFactory = (url: string) => SocketLike

export interface GeminiOptions {
  readonly createSocket?: SocketFactory
  readonly model?: string
  readonly openTimeoutMs?: number
  readonly finishTimeoutMs?: number
}

/**
 * Mensagem de abertura.
 *
 * `inputAudioTranscription: {}` é o que liga a transcrição do que ENTRA — é o
 * campo que nos interessa. A instrução de sistema pede silêncio porque o modelo,
 * por padrão, responde: sem ela ele gera áudio e texto de resposta, que não têm
 * nada a ver com ditado e ainda consomem cota.
 */
export function buildSetupMessage(model: string): string {
  return JSON.stringify({
    setup: {
      model,
      generationConfig: { responseModalities: ['AUDIO'], temperature: 0 },
      inputAudioTranscription: {},
      systemInstruction: {
        parts: [{
          text: 'Você é um gravador silencioso. NUNCA responda, NUNCA comente, NUNCA gere áudio. Permaneça em silêncio absoluto sempre.'
        }]
      }
    }
  })
}

export function buildAudioFrame(pcm16: Int16Array): string {
  const bytes = new Uint8Array(pcm16.buffer, pcm16.byteOffset, pcm16.byteLength)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return JSON.stringify({
    realtimeInput: { audio: { mimeType: 'audio/pcm;rate=16000', data: btoa(binary) } }
  })
}

export function buildStreamEndFrame(): string {
  return JSON.stringify({ realtimeInput: { audioStreamEnd: true } })
}

interface ServerFrame {
  serverContent?: {
    inputTranscription?: { text?: string }
    speechState?: string
    turnComplete?: boolean
  }
  setupComplete?: unknown
}

function parseFrame(data: unknown): ServerFrame | null {
  try {
    if (typeof data === 'string') return JSON.parse(data) as ServerFrame
    if (data instanceof Uint8Array) return JSON.parse(new TextDecoder().decode(data)) as ServerFrame
    if (typeof data === 'object' && data !== null) return data as ServerFrame
  } catch {
    // Quadro inválido não derruba a sessão: o ditado continua com o que já veio.
  }
  return null
}

/**
 * Só `inputTranscription` conta.
 *
 * É a transcrição do que o usuário FALOU. O que o modelo eventualmente responde
 * viria noutro campo, e colar a resposta dele no documento da pessoa seria o
 * pior defeito possível deste motor.
 */
export function extractTranscript(frame: ServerFrame): string {
  return frame.serverContent?.inputTranscription?.text ?? ''
}

/** O sinal de que a fala acabou e não vem mais texto. */
export function isSpeechFinished(frame: ServerFrame): boolean {
  const content = frame.serverContent
  if (content === undefined) return false
  return content.speechState === 'NON_SPEECH' || content.turnComplete === true
}

export function createGeminiEngine(options: GeminiOptions = {}): EngineDefinition {
  const model = options.model ?? DEFAULT_MODEL
  const openTimeoutMs = options.openTimeoutMs ?? DEFAULT_OPEN_TIMEOUT_MS
  const finishTimeoutMs = options.finishTimeoutMs ?? DEFAULT_FINISH_TIMEOUT_MS

  function makeInstance(apiKey: string): StreamingEngine {
    let socket: SocketLike | null = null
    let transcript = ''
    let finished: (() => void) | null = null
    let failure: Error | null = null

    async function open(_context: TranscribeContext): Promise<void> {
      const factory = options.createSocket ?? defaultSocketFactory
      const live = factory(`${ENDPOINT}?key=${encodeURIComponent(apiKey)}`)
      socket = live

      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`o Google não respondeu em ${Math.round(openTimeoutMs / 1000)}s`)),
          openTimeoutMs
        )

        live.onopen = () => {
          clearTimeout(timer)
          live.send(buildSetupMessage(model))
          resolve()
        }
        live.onerror = () => {
          clearTimeout(timer)
          const error = new Error('a conexão com o Google falhou')
          failure = error
          reject(error)
        }
        live.onmessage = (event) => {
          const frame = parseFrame(event.data)
          if (frame === null) return
          transcript += extractTranscript(frame)
          if (isSpeechFinished(frame)) finished?.()
        }
        live.onclose = () => {
          // Fechar antes do fim da fala não é erro: é o que acontece quando o
          // usuário conclui o ditado. Quem espera resolve pelo timeout.
          finished?.()
        }
      })
    }

    function push(pcm16: Int16Array): void {
      // Sem `await` e sem lançar: isto roda ~4x por segundo enquanto a pessoa
      // fala. Um erro aqui não pode interromper a captação — o webm de segurança
      // continua sendo gravado e o fallback local cobre.
      try {
        socket?.send(buildAudioFrame(pcm16))
      } catch {
        /* quadro perdido: o ditado continua */
      }
    }

    async function close(): Promise<TranscriptionResult> {
      if (failure !== null) throw failure
      const live = socket
      if (live === null) return { text: transcript.trim(), engineId: GEMINI_ENGINE_ID }

      live.send(buildStreamEndFrame())

      // Espera o sinal de fim, com teto. Sem o teto, um servidor que aceita o
      // fim e nunca responde deixaria o ditado pendurado — e o usuário só veria
      // o app parado.
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, finishTimeoutMs)
        finished = () => {
          clearTimeout(timer)
          resolve()
        }
      })

      return { text: transcript.trim(), engineId: GEMINI_ENGINE_ID }
    }

    async function dispose(): Promise<void> {
      finished = null
      try {
        socket?.close()
      } catch {
        /* já fechado */
      }
      socket = null
    }

    return { mode: 'streaming', open, push, close, dispose }
  }

  return {
    id: GEMINI_ENGINE_ID,
    name: 'Google Gemini',
    description: 'Responde quase na hora. Precisa de uma chave gratuita do Google.',
    mode: 'streaming',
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

function defaultSocketFactory(url: string): SocketLike {
  // `WebSocket` global existe no Node 22. Manter a criação aqui, e não no topo do
  // módulo, evita que só importar este arquivo exija a API disponível.
  return new WebSocket(url) as unknown as SocketLike
}
