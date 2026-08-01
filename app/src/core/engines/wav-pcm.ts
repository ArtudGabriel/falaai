// Extrai as amostras de um WAV PCM 16 bits.
//
// POR QUE ISTO EXISTE
//
// O áudio que circula no app é WAV — é o que o whisper.cpp quer, e é o que o
// renderer produz. Um motor de STREAMING quer amostras cruas, sem cabeçalho: o
// Gemini Live recebe `audio/pcm;rate=16000`, e mandar o WAV inteiro faria os 44
// bytes de cabeçalho virarem um estalo no começo de cada ditado.
//
// A parte que engana: o cabeçalho NÃO tem 44 bytes sempre. Essa é a forma
// mínima. Um WAV gravado por outro programa pode trazer blocos extras (`LIST`
// com metadados, `fact`, alinhamento) antes do `data`. Pular 44 fixos leria
// metadados como se fossem som.

/** Onde os dados de áudio começam e quanto medem. */
export interface WavPayload {
  readonly samples: Int16Array
  readonly sampleRate: number
}

const RIFF = 0x46464952 // "RIFF" em little-endian
const WAVE = 0x45564157 // "WAVE"
const FMT = 0x20746d66 // "fmt "
const DATA = 0x61746164 // "data"

/**
 * Devolve as amostras, ou `null` quando o arquivo não é um WAV PCM 16 mono/estéreo
 * que saibamos ler.
 *
 * `null` em vez de lançar: quem chama decide se isso é falha do ditado ou motivo
 * para tentar outro motor, e uma exceção aqui atravessaria o caminho de áudio.
 */
export function pcm16FromWav(wav: Uint8Array): WavPayload | null {
  // 12 bytes é o mínimo para saber se é RIFF/WAVE.
  if (wav.byteLength < 12) return null

  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength)
  if (view.getUint32(0, true) !== RIFF) return null
  if (view.getUint32(8, true) !== WAVE) return null

  let sampleRate = 0
  let bitsPerSample = 0
  let formato = 0

  // Percorre os blocos em vez de assumir posições. Cada um traz id (4 bytes) e
  // tamanho (4 bytes), e os blocos são alinhados em 2 — um de tamanho ímpar
  // carrega um byte de preenchimento que não conta no tamanho declarado.
  let offset = 12
  while (offset + 8 <= wav.byteLength) {
    const id = view.getUint32(offset, true)
    const tamanho = view.getUint32(offset + 4, true)
    const corpo = offset + 8

    if (id === FMT && corpo + 16 <= wav.byteLength) {
      formato = view.getUint16(corpo, true)
      sampleRate = view.getUint32(corpo + 4, true)
      bitsPerSample = view.getUint16(corpo + 14, true)
    }

    if (id === DATA) {
      // O tamanho declarado pode passar do arquivo se ele foi truncado. Confiar
      // nele produziria uma leitura fora dos limites.
      const disponivel = Math.max(0, wav.byteLength - corpo)
      const bytes = Math.min(tamanho, disponivel)

      if (formato !== 1 || bitsPerSample !== 16) return null
      if (sampleRate <= 0) return null

      // `Int16Array` exige alinhamento de 2 bytes no buffer de origem. Um bloco
      // extra de tamanho ímpar antes do `data` deixa o offset em posição ímpar,
      // e a construção direta lançaria — daí a cópia quando não está alinhado.
      const inicio = wav.byteOffset + corpo
      const amostras = Math.floor(bytes / 2)
      const samples = inicio % 2 === 0
        ? new Int16Array(wav.buffer, inicio, amostras)
        : new Int16Array(wav.slice(corpo, corpo + amostras * 2).buffer)

      return { samples, sampleRate }
    }

    offset = corpo + tamanho + (tamanho % 2)
  }

  return null
}

/**
 * Reparte as amostras em quadros do tamanho pedido.
 *
 * O Gemini Live aceita o áudio de uma vez, mas um ditado de meio minuto é meio
 * milhão de amostras — mandar num quadro só arrisca esbarrar no limite de tamanho
 * de mensagem do WebSocket, que devolve uma desconexão sem explicação.
 */
export function* frames(samples: Int16Array, frameSize: number): Generator<Int16Array> {
  if (frameSize <= 0) return
  for (let i = 0; i < samples.length; i += frameSize) {
    yield samples.subarray(i, Math.min(i + frameSize, samples.length))
  }
}
