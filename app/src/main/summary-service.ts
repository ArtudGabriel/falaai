// Estruturar uma reunião: transcrição + preset -> texto organizado.
//
// A REGRA QUE ATRAVESSA TUDO: o resumo é DERIVADO. A transcrição crua nunca é
// tocada, nem substituída, nem "melhorada". Se o modelo inventar, o registro
// original continua lá para conferir — e é ele que vale.
//
// Uma de cada vez, e não uma fila: estruturar leva segundos e a pessoa está
// olhando para a tela esperando. Enfileirar pedidos faria o segundo clique
// parecer travado.

import { blockedReason, buildSummaryPrompt } from '../core/summary'

export type SummaryState =
  | { readonly phase: 'idle' }
  | { readonly phase: 'working'; readonly sessionId: number }
  | { readonly phase: 'failed'; readonly sessionId: number; readonly reason: string }

export interface SummaryPorts {
  /** A transcrição da reunião, já como diálogo. */
  transcriptOf(sessionId: number): string
  /** Nome da reunião, quando tem. */
  titleOf(sessionId: number): string | null
  /** As instruções do preset, ou `null` se ele sumiu. */
  presetById(presetId: number): { name: string; instructions: string } | null
  /** Chama o modelo. */
  ask(prompt: string): Promise<string>
  saveSummary(sessionId: number, presetName: string, text: string): void
  emit(state: SummaryState): void
}

export interface SummaryService {
  /** Devolve quando terminou. O estado conta o que aconteceu. */
  run(sessionId: number, presetId: number): Promise<void>
  state(): SummaryState
}

export function createSummaryService(ports: SummaryPorts): SummaryService {
  let atual: SummaryState = { phase: 'idle' }
  let emAndamento = false

  function publicar(estado: SummaryState): void {
    atual = estado
    ports.emit(estado)
  }

  function falhar(sessionId: number, reason: string): void {
    publicar({ phase: 'failed', sessionId, reason })
  }

  return {
    run: async (sessionId, presetId) => {
      // Já rodando: o segundo clique não dispara uma segunda chamada. Duas
      // respostas gravando na mesma linha deixariam a última a chegar vencer, e
      // qual chega por último é sorte.
      if (emAndamento) return

      const preset = ports.presetById(presetId)
      if (preset === null) {
        falhar(sessionId, 'este preset foi apagado. Escolha outro.')
        return
      }

      const transcript = ports.transcriptOf(sessionId)
      const bloqueio = blockedReason(transcript)
      if (bloqueio !== null) {
        // Falhar ANTES de gastar cota, com a razão que a pessoa entende.
        falhar(sessionId, bloqueio)
        return
      }

      emAndamento = true
      publicar({ phase: 'working', sessionId })

      try {
        const titulo = ports.titleOf(sessionId)
        const texto = await ports.ask(buildSummaryPrompt({
          instructions: preset.instructions,
          transcript,
          ...(titulo === null ? {} : { title: titulo })
        }))

        if (texto.trim() === '') {
          // Vazio aqui não é silêncio legítimo como no ditado: pedimos uma
          // estruturação e não veio nada. Gravar isso apagaria um resumo anterior
          // bom e deixaria a tela sem nada e sem explicação.
          falhar(sessionId, 'o modelo respondeu sem conteúdo. Tente de novo.')
          return
        }

        ports.saveSummary(sessionId, preset.name, texto)
        publicar({ phase: 'idle' })
      } catch (thrown) {
        falhar(sessionId, motivo(thrown))
      } finally {
        emAndamento = false
      }
    },

    state: () => atual
  }
}

function motivo(thrown: unknown): string {
  // `String(new Error(''))` devolve a palavra "Error", que na tela não diz nada.
  if (thrown instanceof Error && thrown.message.trim() !== '') return thrown.message
  return 'não consegui organizar esta reunião'
}
