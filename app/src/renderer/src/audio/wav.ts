// Monta um WAV PCM 16 bits mono a partir de amostras em ponto flutuante.
//
// POR QUE ISTO EXISTE EM VEZ DE UM FFMPEG
//
// O whisper.cpp quer WAV 16 kHz mono; o `MediaRecorder` entrega webm/opus. O
// caminho óbvio é chamar o ffmpeg — e ele custa um binário de dezenas de MB no
// instalador, um processo novo a cada ditado, e um arquivo temporário no disco
// com o áudio da pessoa.
//
// O renderer já tem o decodificador de webm e o reamostrador do Chromium, que
// são os mesmos que o ffmpeg usaria. O que falta é só empacotar as amostras no
// formato WAV, e isso são quarenta e quatro bytes de cabeçalho.
//
// Estas funções são PURAS de propósito: nada de `AudioContext` aqui. É o que
// permite conferir byte a byte o cabeçalho na suíte, sem navegador.

/** Tudo que o whisper.cpp aceita sem reamostrar de novo por conta própria. */
export const TARGET_SAMPLE_RATE = 16_000

export const WAV_HEADER_BYTES = 44

/**
 * Mistura os canais em um só.
 *
 * Média e não só o canal esquerdo: num microfone que grava em estéreo com um
 * lado mais fraco, pegar um canal só joga fora metade do sinal — e o whisper
 * transcreve pior um áudio mais baixo.
 */
export function mixToMono(channels: readonly Float32Array[]): Float32Array {
  if (channels.length === 0) return new Float32Array(0)
  const primeiro = channels[0]
  if (primeiro === undefined) return new Float32Array(0)
  if (channels.length === 1) return primeiro

  const saida = new Float32Array(primeiro.length)
  for (let i = 0; i < saida.length; i += 1) {
    let soma = 0
    for (const canal of channels) soma += canal[i] ?? 0
    saida[i] = soma / channels.length
  }
  return saida
}

/**
 * Amostras em ponto flutuante viram um arquivo WAV completo.
 *
 * A conversão para 16 bits usa escalas DIFERENTES para positivo e negativo:
 * o inteiro de 16 bits com sinal vai de -32768 a +32767, e multiplicar tudo por
 * 32768 estoura o lado positivo — o -1 vira o +32767 por transbordo, o que soa
 * como um estalo em cada pico do áudio.
 */
/**
 * Devolve o `ArrayBuffer`, não uma view sobre ele.
 *
 * `Uint8Array.buffer` é tipado como `ArrayBufferLike` — pode ser um
 * `SharedArrayBuffer` — e o IPC estruturado não aceita memória compartilhada.
 * Devolver o buffer que esta função já alocou resolve isso sem cast e sem cópia.
 */
export function encodeWav(samples: Float32Array, sampleRate: number): ArrayBuffer {
  const bytesDeDados = samples.length * 2
  const buffer = new ArrayBuffer(WAV_HEADER_BYTES + bytesDeDados)
  const view = new DataView(buffer)

  const texto = (offset: number, valor: string): void => {
    for (let i = 0; i < valor.length; i += 1) view.setUint8(offset + i, valor.charCodeAt(i))
  }

  // Todos os campos numéricos do WAV são little-endian — daí o `true`.
  texto(0, 'RIFF')
  view.setUint32(4, 36 + bytesDeDados, true)
  texto(8, 'WAVE')

  texto(12, 'fmt ')
  view.setUint32(16, 16, true)          // tamanho do bloco fmt
  view.setUint16(20, 1, true)           // 1 = PCM sem compressão
  view.setUint16(22, 1, true)           // mono
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true) // bytes por segundo: taxa x 1 canal x 2 bytes
  view.setUint16(32, 2, true)           // alinhamento de bloco
  view.setUint16(34, 16, true)          // bits por amostra

  texto(36, 'data')
  view.setUint32(40, bytesDeDados, true)

  let offset = WAV_HEADER_BYTES
  for (const amostra of samples) {
    // Cortar antes de escalar. Um decodificador pode devolver valor fora de
    // [-1, 1], e sem o corte ele daria a volta e viraria o pico oposto.
    const cortada = Math.max(-1, Math.min(1, amostra))
    view.setInt16(offset, cortada < 0 ? cortada * 0x8000 : cortada * 0x7fff, true)
    offset += 2
  }

  return buffer
}
