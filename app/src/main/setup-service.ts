// O estado da primeira execução: o modelo está no disco, está baixando, ou falhou.
//
// Mora aqui e não no `index.ts` porque tem regra de verdade — controle de
// concorrência, limite de vazão do progresso, e o que fazer quando o mesmo botão
// é apertado duas vezes. Com as dependências entrando por porta, dá para
// exercitar tudo isso sem rede e sem disco.

import type { ModelProgress, SetupStatus } from '../shared/ipc-contract'

/**
 * Tamanho esperado do modelo, para a tela dizer quanto vai baixar ANTES de
 * começar. Não é usado para validar nada: quem manda no total real é o
 * `Content-Length` da resposta, e o `ensureModel` é quem confere.
 */
export const MODEL_SIZE_BYTES = 1_624_555_275

export const MODEL_URL =
  'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin'

/**
 * Intervalo mínimo entre dois avisos de progresso.
 *
 * O download entrega pedaços de dezenas de KB: são dezenas de milhares de
 * eventos em 1,6 GB. Empurrar cada um pelo IPC entope a fila do renderer com
 * mensagens que a tela nem consegue pintar — e a barra fica MAIS travada, não
 * menos. Quatro por segundo é mais do que o olho distingue.
 */
export const PROGRESS_THROTTLE_MS = 250

export interface SetupPorts {
  /** O modelo final já está no disco? */
  modelExists(): boolean
  /** Baixa. Deve rejeitar se o `signal` for abortado. */
  download(options: {
    onProgress(progress: ModelProgress): void
    signal: AbortSignal
  }): Promise<void>
  /** Empurra o estado para a janela de Preferências. */
  emit(status: SetupStatus): void
  now(): number
}

export interface SetupService {
  status(): SetupStatus
  start(): Promise<void>
  cancel(): void
}

export function createSetupService(ports: SetupPorts): SetupService {
  let atual: SetupStatus | null = null
  let emAndamento: AbortController | null = null

  function status(): SetupStatus {
    // O disco manda sobre o que está em memória: o arquivo pode ter aparecido
    // por fora (cópia manual, segunda instância) e insistir num "missing" em
    // cache faria a tela pedir 1,6 GB que já estão lá.
    if (emAndamento === null && ports.modelExists()) return { phase: 'ready' }
    return atual ?? { phase: 'missing', sizeBytes: MODEL_SIZE_BYTES }
  }

  function publicar(novo: SetupStatus): void {
    atual = novo
    ports.emit(novo)
  }

  async function start(): Promise<void> {
    // Já baixando: o segundo clique não abre um segundo download. Dois streams
    // escrevendo no mesmo `.part` produziriam um arquivo intercalado que passa
    // pela checagem de tamanho e falha só na hora de carregar o modelo.
    if (emAndamento !== null) return
    if (ports.modelExists()) {
      publicar({ phase: 'ready' })
      return
    }

    const controller = new AbortController()
    emAndamento = controller

    let ultimoAviso = 0
    publicar({
      phase: 'downloading',
      progress: { receivedBytes: 0, totalBytes: null, percent: null }
    })

    try {
      await ports.download({
        signal: controller.signal,
        onProgress: (progress) => {
          const agora = ports.now()
          // O 100% passa SEMPRE, custe o que custar: é o único quadro que a
          // pessoa realmente espera ver, e engoli-lo por causa do intervalo
          // deixaria a barra parada em 98% até o próximo estado.
          const fim = progress.percent === 100
          if (!fim && agora - ultimoAviso < PROGRESS_THROTTLE_MS) return
          ultimoAviso = agora
          publicar({ phase: 'downloading', progress })
        }
      })
      publicar({ phase: 'ready' })
    } catch (thrown) {
      if (controller.signal.aborted) {
        // Cancelamento é escolha da pessoa, não falha. Mostrar "erro" aqui
        // culparia o app por algo que ela pediu.
        publicar({ phase: 'missing', sizeBytes: MODEL_SIZE_BYTES })
      } else {
        publicar({ phase: 'failed', reason: motivo(thrown) })
      }
    } finally {
      emAndamento = null
    }
  }

  function cancel(): void {
    emAndamento?.abort()
  }

  return { status, start, cancel }
}

function motivo(thrown: unknown): string {
  // `String(new Error(''))` devolve a palavra "Error", que na tela não diz nada.
  if (thrown instanceof Error && thrown.message.trim() !== '') return thrown.message
  return 'o download não pôde ser concluído'
}
