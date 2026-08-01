// Orquestra um ditado do começo ao fim.
//
// Recebe áudio, escolhe o motor, cai para o próximo quando o escolhido falha,
// passa o texto pelo pipeline e devolve o que deve ir para o campo do usuário.
//
// TUDO ENTRA POR PARÂMETRO. Nada aqui conhece banco, rede ou Electron — as
// dependências são portas declaradas neste arquivo. É o que permite testar
// fallback, cota e pipeline com motores falsos, sem áudio, sem chave de API e
// sem esperar rede.

import { processTranscript, type Snippet, type TraceEntry } from '../text/pipeline'
import type { VocabularyTerm } from '../text/vocabulary'
import { buildVocabularyPrompt } from '../text/vocabulary'
import type { EngineConfig, EngineRegistry, TranscribeContext } from './engine-registry'
import type { QuotaState } from './quota'
import { frames, pcm16FromWav } from './wav-pcm'

export type DictationMode = 'dictation' | 'longform'

export interface TranscriptionRequest {
  /** Áudio completo, para motores em lote. */
  readonly audio: Uint8Array
  /** Tempo FALADO, já sem as pausas. */
  readonly durationMs: number
  readonly mode?: DictationMode
  /** Aplicativo em foco quando o ditado terminou. */
  readonly targetApp?: string
}

export interface TranscriptionSuccess {
  readonly ok: true
  readonly text: string
  readonly rawText: string
  readonly engineId: string
  readonly trace: TraceEntry[]
  /** Motores que falharam antes deste, na ordem em que foram tentados. */
  readonly fellBackFrom: readonly string[]
}

export interface AttemptFailure {
  readonly engineId: string
  readonly reason: string
}

export interface TranscriptionFailure {
  readonly ok: false
  readonly reason: string
  readonly attempts: readonly AttemptFailure[]
}

export type TranscriptionOutcome = TranscriptionSuccess | TranscriptionFailure

// ─────────────────────────────────────────────────────────────────────────────
// Portas: o que o serviço precisa do mundo, declarado por ele.

export interface TranscriptionPorts {
  readonly registry: EngineRegistry
  /** Motor escolhido pelo usuário. */
  selectedEngineId(): string
  /** Credenciais e opções já resolvidas para o motor. */
  configFor(engineId: string): EngineConfig
  /** `null` quando o motor não tem política de cota. */
  quotaFor(engineId: string): QuotaState | null
  /** Chamado só quando o motor entregou texto. */
  recordUsage(engineId: string): void
  vocabulary(): VocabularyTerm[]
  snippets(): Snippet[]
  language(): string
  voiceCommandsEnabled(): boolean
  /** Persiste o ditado. Devolve o id, ou nada se não houver o que gravar. */
  save(entry: {
    text: string
    rawText: string
    engineId: string
    mode: DictationMode
    durationMs: number
    targetApp?: string
  }): void
}

/**
 * Motivo legível a partir de qualquer coisa lançada.
 *
 * O `instanceof Error` decide sozinho: para um Error sem mensagem, cair no
 * `String(thrown)` produziria a palavra "Error" — que é pior que a frase
 * genérica, porque parece informação e não é.
 */
function describe(thrown: unknown): string {
  if (thrown instanceof Error) {
    const message = thrown.message.trim()
    return message === '' ? 'falha sem mensagem' : message
  }
  const text = String(thrown ?? '').trim()
  return text === '' ? 'falha sem mensagem' : text
}

/**
 * Amostras por quadro ao alimentar um motor de streaming.
 *
 * 4096 a 16 kHz são ~256 ms. Mandar o ditado inteiro num quadro só arrisca o
 * limite de tamanho de mensagem do WebSocket, que devolve uma desconexão sem
 * explicação; quadros muito pequenos multiplicam o custo por mensagem sem ganho.
 */
const STREAM_FRAME_SAMPLES = 4096

export function createTranscriptionService(ports: TranscriptionPorts) {
  /**
   * Contexto que o motor recebe: idioma e o prompt de viés montado a partir do
   * vocabulário do usuário. O prompt só ajuda motores locais — os remotos
   * ignoram — mas montá-lo aqui mantém os adaptadores burros.
   */
  function contextFor(): TranscribeContext {
    return {
      language: ports.language(),
      prompt: buildVocabularyPrompt(ports.vocabulary(), { language: ports.language() === 'en' ? 'en' : 'pt' })
    }
  }

  async function runEngine(engineId: string, request: TranscriptionRequest): Promise<string> {
    const definition = ports.registry.get(engineId)
    const instance = definition.create(ports.configFor(engineId))

    try {
      if (instance.mode === 'batch') {
        const result = await instance.transcribe(request.audio, contextFor())
        return result.text
      }
      // MOTOR DE STREAMING NO CAMINHO DE LOTE.
      //
      // Este é o único caminho que existe hoje: o renderer entrega o ditado
      // inteiro de uma vez, não alimenta o motor durante a fala.
      //
      // A primeira versão abria e fechava sem mandar nada, com um comentário
      // dizendo que os adaptadores reais alimentariam o streaming — o que nunca
      // acontecia. O resultado era transcrição VAZIA, vazio conta como sucesso, e
      // o ditado sumia sem erro e sem cair para o motor seguinte. Escolher o
      // Gemini simplesmente fazia nada aparecer.
      await instance.open(contextFor())

      const pcm = pcm16FromWav(request.audio)
      if (pcm === null) {
        throw new Error('o áudio não está em WAV PCM 16 bits — este motor não consegue lê-lo')
      }
      for (const frame of frames(pcm.samples, STREAM_FRAME_SAMPLES)) instance.push(frame)

      const result = await instance.close()
      return result.text
    } finally {
      await instance.dispose?.()
    }
  }

  /**
   * Motivo para NÃO tentar um motor, antes de gastar áudio nele.
   * `null` significa que ele pode ser tentado.
   */
  function blockedReason(engineId: string): string | null {
    const definition = ports.registry.get(engineId)

    const missing = (definition.fields ?? []).filter((field) => field.required === true)
    if (missing.length > 0) {
      const config = ports.configFor(engineId)
      const empty = missing.filter((field) => (config[field.key] ?? '').trim() === '')
      if (empty.length > 0) {
        return `falta preencher: ${empty.map((field) => field.label).join(', ')}`
      }
    }

    const quota = ports.quotaFor(engineId)
    if (quota !== null && quota.exhausted) {
      return `cota esgotada (${quota.used}/${quota.limit})`
    }

    return null
  }

  async function transcribe(request: TranscriptionRequest): Promise<TranscriptionOutcome> {
    const chain = ports.registry.fallbackChain(ports.selectedEngineId())
    const attempts: AttemptFailure[] = []

    for (const engineId of chain) {
      const blocked = blockedReason(engineId)
      if (blocked !== null) {
        attempts.push({ engineId, reason: blocked })
        continue
      }

      let rawText: string
      try {
        rawText = await runEngine(engineId, request)
      } catch (thrown) {
        attempts.push({ engineId, reason: describe(thrown) })
        continue
      }

      // A cota conta a CHAMADA que respondeu, mesmo que o texto seja vazio: o
      // provedor cobrou de qualquer jeito. Contar só quando há texto faria o
      // contador local divergir do real justamente em quem fala pouco.
      ports.recordUsage(engineId)

      const processed = processTranscript(rawText, {
        vocabulary: ports.vocabulary(),
        snippets: ports.snippets(),
        stages: { commands: ports.voiceCommandsEnabled() }
      })

      // Texto vazio é SUCESSO, não falha: a pessoa apertou o atalho e não falou,
      // ou falou só ruído. Cair para o próximo motor aqui gastaria segundos
      // transcrevendo silêncio de novo, e o segundo diria a mesma coisa.
      if (processed.text !== '') {
        ports.save({
          text: processed.text,
          rawText,
          engineId,
          mode: request.mode ?? 'dictation',
          durationMs: request.durationMs,
          ...(request.targetApp === undefined ? {} : { targetApp: request.targetApp })
        })
      }

      return {
        ok: true,
        text: processed.text,
        rawText,
        engineId,
        trace: processed.trace,
        fellBackFrom: attempts.map((attempt) => attempt.engineId)
      }
    }

    return {
      ok: false,
      reason:
        attempts.length === 0
          ? 'nenhum motor disponível'
          : `nenhum motor conseguiu transcrever (${attempts.length} tentativa${attempts.length === 1 ? '' : 's'})`,
      attempts
    }
  }

  return { transcribe, blockedReason }
}

export type TranscriptionService = ReturnType<typeof createTranscriptionService>
