// Motor local: whisper.cpp rodando como servidor HTTP em 127.0.0.1.
//
// Este arquivo é só o CLIENTE. Subir o processo, escolher o backend e vigiar a
// saúde dele é outra responsabilidade — separá-las é o que permite testar a
// conversa HTTP inteira contra um servidor falso, sem binário nenhum.
//
// `fetch` entra por parâmetro pelo mesmo motivo.

import type {
  BatchEngine,
  EngineDefinition,
  TranscribeContext,
  TranscriptionResult
} from '../../core/engines/engine-registry'

export const LOCAL_ENGINE_ID = 'local'
const DEFAULT_PORT = 8971
const DEFAULT_TIMEOUT_MS = 120_000

export interface WhisperSegment {
  readonly text?: string
}

export interface WhisperResponse {
  readonly text?: string
  readonly segments?: readonly WhisperSegment[]
}

/**
 * Junta os segmentos CRUS, sem separador.
 *
 * O whisper corta segmento por token, não por palavra: "automatizar" volta como
 * "...automat" + "izar". Cada segmento já traz o espaço inicial quando ele
 * existe, então concatenar direto reconstrói a palavra.
 *
 * Foi daqui que vinham "cancel amento" e "automat izar": o campo `.text` junta os
 * segmentos com `\n`, e transformar esse `\n` em espaço planta um espaço no meio
 * da palavra. Por isso preferimos `segments` e só caímos em `.text` quando o
 * servidor não os manda.
 */
export function joinSegments(response: WhisperResponse): string {
  const segments = response.segments
  if (Array.isArray(segments) && segments.length > 0) {
    return segments.map((segment) => segment.text ?? '').join('').trim()
  }
  return String(response.text ?? '').trim()
}

export interface LocalEngineOptions {
  readonly host?: string
  readonly port?: number
  /** Injetável para o teste apontar para um servidor falso. */
  readonly fetchImpl?: typeof fetch
  readonly timeoutMs?: number
}

export function createLocalEngine(options: LocalEngineOptions = {}): EngineDefinition {
  const host = options.host ?? '127.0.0.1'
  const port = options.port ?? DEFAULT_PORT
  const doFetch = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS

  async function transcribe(audio: Uint8Array, context: TranscribeContext): Promise<TranscriptionResult> {
    // O áudio JÁ chega como WAV 16 kHz mono. Quem converte é o renderer, com o
    // decodificador do Chromium — ver `renderer/src/audio/to-wav.ts`. Não há
    // conversão aqui de propósito: o processo main não tem decodificador de
    // webm, e trazer um ffmpeg só para isso custaria dezenas de MB no
    // instalador e um processo novo a cada ditado.
    const form = new FormData()
    form.append('file', new Blob([audio as BlobPart]), 'audio.wav')
    // `verbose_json` é o que traz `segments`. Sem ele só vem `.text`, e volta o
    // problema da palavra quebrada no meio.
    form.append('response_format', 'verbose_json')
    form.append('language', context.language)
    if (context.prompt.trim() !== '') form.append('prompt', context.prompt)

    // AbortController e não só um timeout de fetch: sem abortar, um servidor que
    // aceitou a conexão e travou deixaria o ditado pendurado para sempre, e o
    // usuário não teria como saber que precisa reabrir o app.
    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(), timeoutMs)

    try {
      const response = await doFetch(`http://${host}:${port}/inference`, {
        method: 'POST',
        body: form,
        signal: abort.signal
      })

      if (!response.ok) {
        throw new Error(`o motor local respondeu HTTP ${response.status}`)
      }

      const parsed = (await response.json()) as WhisperResponse
      return { text: joinSegments(parsed), engineId: LOCAL_ENGINE_ID }
    } catch (thrown) {
      if (thrown instanceof Error && thrown.name === 'AbortError') {
        throw new Error(`o motor local não respondeu em ${Math.round(timeoutMs / 1000)}s`)
      }
      throw thrown
    } finally {
      clearTimeout(timer)
    }
  }

  const instance: BatchEngine = { mode: 'batch', transcribe }

  return {
    id: LOCAL_ENGINE_ID,
    name: 'No seu computador',
    description: 'Funciona sem internet. Leva alguns segundos por ditado.',
    mode: 'batch',
    // O áudio vai para 127.0.0.1: um processo na mesma máquina, não a rede.
    leavesMachine: false,
    create: () => instance
  }
}
