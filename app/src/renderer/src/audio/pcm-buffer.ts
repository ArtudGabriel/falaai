// Junta os quadros que chegam do worklet.
//
// Separado da parte que fala com o Web Audio porque é a única metade que tem
// como ser conferida na suíte: ordem, contagem e esvaziamento são aritmética, e
// errar qualquer um dos três produz áudio embaralhado ou cortado — que o whisper
// transcreve como outra coisa, sem erro nenhum.

/** Guarda os quadros em ordem e entrega tudo de uma vez. */
export interface PcmBuffer {
  push(frame: Float32Array): void
  /** Quantas amostras estão guardadas. */
  size(): number
  /** Duração do que está guardado, em milissegundos. */
  durationMs(): number
  /**
   * Devolve tudo em um bloco só e ESVAZIA.
   *
   * Esvaziar faz parte da operação de propósito: em modo reunião a mesma
   * instância serve fatia após fatia, e um `take` que deixasse o conteúdo para
   * trás faria a segunda fatia repetir a primeira inteira.
   */
  take(): Float32Array
  /** Descarta o que está guardado sem produzir nada. */
  clear(): void
}

export function createPcmBuffer(sampleRate: number): PcmBuffer {
  // Lista de quadros em vez de um buffer que cresce: concatenar só no `take`
  // evita copiar tudo a cada 2048 amostras, que numa reunião de 40 minutos
  // seriam milhares de cópias de um bloco cada vez maior.
  let quadros: Float32Array[] = []
  let amostras = 0

  return {
    push: (frame) => {
      // Quadro vazio não é erro — acontece quando a fonte ainda não conectou.
      // Guardá-lo só somaria um item inútil à lista.
      if (frame.length === 0) return
      quadros.push(frame)
      amostras += frame.length
    },

    size: () => amostras,

    durationMs: () => (sampleRate <= 0 ? 0 : (amostras / sampleRate) * 1000),

    take: () => {
      const saida = new Float32Array(amostras)
      let offset = 0
      for (const quadro of quadros) {
        saida.set(quadro, offset)
        offset += quadro.length
      }
      quadros = []
      amostras = 0
      return saida
    },

    clear: () => {
      quadros = []
      amostras = 0
    }
  }
}
