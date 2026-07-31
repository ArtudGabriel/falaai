import { encodeWav, mixToMono, TARGET_SAMPLE_RATE } from './wav'

// webm/opus do `MediaRecorder` -> WAV 16 kHz mono, que é o que o whisper.cpp quer.
//
// A parte que dispensa o ffmpeg está em UMA linha: `decodeAudioData` REAMOSTRA
// para a taxa do contexto. Criando o contexto a 16 kHz, a decodificação e a
// reamostragem acontecem juntas, no mesmo código nativo que o ffmpeg usaria.
//
// O contexto é `OfflineAudioContext` e não `AudioContext` de propósito: o online
// abre o dispositivo de áudio do sistema, o que acende o indicador do Windows e
// custa alguns milissegundos. Aqui não há nada para tocar.
//
// Este arquivo NÃO tem teste de unidade: é uma chamada ao motor de áudio do
// Chromium, e um teste com Web Audio falso só verificaria o falso. O que tem
// teste é o `wav.ts`, que é onde mora a decisão. Este é conferido no app
// empacotado.

/**
 * Contexto de decodificação.
 *
 * O comprimento `1` não limita nada: ele dimensiona a renderização, e aqui só
 * decodificamos. O `AudioBuffer` devolvido tem o tamanho real do áudio.
 */
function contexto(): OfflineAudioContext {
  return new OfflineAudioContext(1, 1, TARGET_SAMPLE_RATE)
}

export async function webmToWav(webm: ArrayBuffer): Promise<ArrayBuffer> {
  // Blob vazio: a pessoa apertou o atalho e soltou. Decodificar isso lança, e o
  // erro subiria como "não transcrevi" para algo que é só silêncio. Um WAV de
  // zero amostra é válido e o serviço já sabe tratar transcrição vazia.
  if (webm.byteLength === 0) return encodeWav(new Float32Array(0), TARGET_SAMPLE_RATE)

  const decodificado = await contexto().decodeAudioData(webm)

  // `decodeAudioData` preserva a contagem de canais da origem. Um microfone
  // estéreo devolve dois, e o whisper quer um.
  const canais: Float32Array[] = []
  for (let i = 0; i < decodificado.numberOfChannels; i += 1) {
    canais.push(decodificado.getChannelData(i))
  }

  return encodeWav(mixToMono(canais), TARGET_SAMPLE_RATE)
}
