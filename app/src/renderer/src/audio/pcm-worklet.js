// Roda na THREAD DE ÁUDIO, não na do documento.
//
// Arquivo `.js` solto e não `.ts` de propósito: um AudioWorklet é carregado por
// URL num escopo global próprio — sem `window`, sem `document`, sem módulos do
// bundle. O vite o emite como recurso via `?url`, o que também mantém a origem
// do script igual à da página e satisfaz o `script-src 'self'` do CSP.
//
// POR QUE UM WORKLET E NÃO UM MediaRecorder
//
// O MediaRecorder entrega webm, e webm não se fatia: o segundo pedaço em diante
// não tem cabeçalho e não decodifica sozinho. Numa reunião de 40 minutos isso
// significaria um arquivo único de mais de 100 MB, com o texto aparecendo só no
// final. Aqui sai PCM cru, que se corta em qualquer ponto.
//
// A REGRA DESTE ARQUIVO: nunca alocar em `process()`.
//
// Ele é chamado a cada 128 amostras — 128 vezes por segundo a 16 kHz — numa
// thread de tempo real. Um `new` a cada chamada acorda o coletor de lixo dentro
// do caminho de áudio, e o sintoma é um estalo na gravação. Por isso os quadros
// vão para um buffer pré-alocado, e só o envio periódico aloca.

/** Quantas amostras juntar antes de mandar para o documento. */
const LOTE = 2048

class CapturaPcm extends AudioWorkletProcessor {
  constructor() {
    super()
    this._buffer = new Float32Array(LOTE)
    this._usado = 0
  }

  process(inputs) {
    const entrada = inputs[0]
    // Sem entrada acontece entre a criação do nó e a conexão da fonte. Devolver
    // `true` mantém o processador vivo esperando.
    if (entrada === undefined || entrada.length === 0) return true

    const canal = entrada[0]
    if (canal === undefined) return true

    for (let i = 0; i < canal.length; i += 1) {
      this._buffer[this._usado] = canal[i]
      this._usado += 1

      if (this._usado === LOTE) {
        // `slice` copia: o buffer é reaproveitado no quadro seguinte, e mandar
        // uma view sobre ele entregaria dados já sobrescritos do outro lado.
        this.port.postMessage(this._buffer.slice(0, LOTE))
        this._usado = 0
      }
    }

    return true
  }
}

registerProcessor('captura-pcm', CapturaPcm)
