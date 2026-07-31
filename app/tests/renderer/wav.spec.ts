import { describe, expect, it } from 'vitest'
import {
  encodeWav,
  mixToMono,
  TARGET_SAMPLE_RATE,
  WAV_HEADER_BYTES
} from '../../src/renderer/src/audio/wav'

function ler(buffer: ArrayBuffer) {
  const wav = new Uint8Array(buffer)
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength)
  const texto = (offset: number, tamanho: number): string =>
    String.fromCharCode(...wav.slice(offset, offset + tamanho))
  return {
    riff: texto(0, 4),
    tamanhoRiff: view.getUint32(4, true),
    wave: texto(8, 4),
    fmt: texto(12, 4),
    tamanhoFmt: view.getUint32(16, true),
    formato: view.getUint16(20, true),
    canais: view.getUint16(22, true),
    taxa: view.getUint32(24, true),
    bytesPorSegundo: view.getUint32(28, true),
    alinhamento: view.getUint16(32, true),
    bits: view.getUint16(34, true),
    data: texto(36, 4),
    tamanhoDados: view.getUint32(40, true),
    amostra: (i: number): number => view.getInt16(WAV_HEADER_BYTES + i * 2, true)
  }
}

describe('o cabeçalho', () => {
  const wav = new Uint8Array(encodeWav(new Float32Array([0, 0, 0, 0]), TARGET_SAMPLE_RATE))
  const c = ler(wav.buffer)

  it('é um RIFF/WAVE válido', () => {
    expect(c.riff).toBe('RIFF')
    expect(c.wave).toBe('WAVE')
    expect(c.fmt).toBe('fmt ')
    expect(c.data).toBe('data')
  })

  it('declara PCM 16 bits mono na taxa pedida', () => {
    expect(c.formato).toBe(1)
    expect(c.canais).toBe(1)
    expect(c.bits).toBe(16)
    expect(c.taxa).toBe(TARGET_SAMPLE_RATE)
    expect(c.tamanhoFmt).toBe(16)
  })

  it('os campos derivados batem com os declarados', () => {
    // Um `byteRate` errado faz o player tocar em velocidade errada, e o whisper
    // transcreve um áudio acelerado como outra coisa — sem erro nenhum.
    expect(c.bytesPorSegundo).toBe(c.taxa * c.canais * (c.bits / 8))
    expect(c.alinhamento).toBe(c.canais * (c.bits / 8))
  })

  it('os tamanhos batem com o arquivo de verdade', () => {
    expect(c.tamanhoDados).toBe(4 * 2)
    expect(c.tamanhoRiff).toBe(wav.byteLength - 8)
    expect(wav.byteLength).toBe(WAV_HEADER_BYTES + c.tamanhoDados)
  })

  it('áudio vazio ainda produz um arquivo válido', () => {
    // O ditado de silêncio total chega aqui. Um arquivo truncado faria o
    // servidor devolver erro em vez de texto vazio, e "silêncio é sucesso"
    // deixaria de valer.
    const vazio = ler(encodeWav(new Float32Array(0), TARGET_SAMPLE_RATE))
    expect(vazio.riff).toBe('RIFF')
    expect(vazio.tamanhoDados).toBe(0)
  })
})

describe('a conversão para 16 bits', () => {
  it('usa escalas diferentes para os dois lados', () => {
    // -32768 a +32767. Multiplicar tudo por 32768 estoura o lado positivo: o
    // +1 daria a volta e viraria -32768, um estalo em cada pico.
    const c = ler(encodeWav(new Float32Array([1, -1, 0]), TARGET_SAMPLE_RATE))
    expect(c.amostra(0)).toBe(32767)
    expect(c.amostra(1)).toBe(-32768)
    expect(c.amostra(2)).toBe(0)
  })

  it('corta o que passa de [-1, 1] em vez de deixar dar a volta', () => {
    const c = ler(encodeWav(new Float32Array([2.5, -3.1]), TARGET_SAMPLE_RATE))
    expect(c.amostra(0)).toBe(32767)
    expect(c.amostra(1)).toBe(-32768)
  })

  it('meio caminho é meio caminho', () => {
    const c = ler(encodeWav(new Float32Array([0.5]), TARGET_SAMPLE_RATE))
    expect(c.amostra(0)).toBeCloseTo(16383, -1)
  })
})

describe('mistura de canais', () => {
  it('um canal só passa direto', () => {
    const canal = new Float32Array([0.1, 0.2])
    expect(mixToMono([canal])).toBe(canal)
  })

  it('dois canais viram a média', () => {
    // Pegar só o esquerdo jogaria fora metade do sinal num microfone com um
    // lado mais fraco, e o whisper transcreve pior um áudio mais baixo.
    const saida = mixToMono([new Float32Array([1, 0]), new Float32Array([0, 1])])
    expect([...saida]).toEqual([0.5, 0.5])
  })

  it('nenhum canal não explode', () => {
    expect(mixToMono([])).toHaveLength(0)
  })
})

describe('o arquivo inteiro', () => {
  it('um segundo de 16 kHz tem o tamanho esperado', () => {
    const wav = encodeWav(new Float32Array(TARGET_SAMPLE_RATE), TARGET_SAMPLE_RATE)
    expect(wav.byteLength).toBe(WAV_HEADER_BYTES + TARGET_SAMPLE_RATE * 2)
    // 32 kB por segundo. Um ditado de meio minuto é ~1 MB pelo IPC, que é o
    // custo de não ter ffmpeg no instalador.
    expect(wav.byteLength).toBeLessThan(33_000)
  })
})
