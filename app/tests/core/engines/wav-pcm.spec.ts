import { describe, expect, it } from 'vitest'
import { frames, pcm16FromWav } from '../../../src/core/engines/wav-pcm'

/** Monta um WAV mínimo, com blocos extras opcionais antes do `data`. */
function montarWav(
  amostras: number[],
  opcoes: { sampleRate?: number; bits?: number; formato?: number; extra?: { id: string; bytes: number } } = {}
): Uint8Array {
  const { sampleRate = 16000, bits = 16, formato = 1, extra } = opcoes
  const dados = amostras.length * 2
  const extraBytes = extra === undefined ? 0 : 8 + extra.bytes + (extra.bytes % 2)
  const total = 12 + 24 + extraBytes + 8 + dados

  const buffer = new ArrayBuffer(total)
  const view = new DataView(buffer)
  const u8 = new Uint8Array(buffer)
  const texto = (off: number, s: string): void => {
    for (let i = 0; i < s.length; i += 1) view.setUint8(off + i, s.charCodeAt(i))
  }

  texto(0, 'RIFF'); view.setUint32(4, total - 8, true); texto(8, 'WAVE')
  texto(12, 'fmt '); view.setUint32(16, 16, true)
  view.setUint16(20, formato, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, bits, true)

  let off = 36
  if (extra !== undefined) {
    texto(off, extra.id)
    view.setUint32(off + 4, extra.bytes, true)
    off += 8 + extra.bytes + (extra.bytes % 2)
  }

  texto(off, 'data'); view.setUint32(off + 4, dados, true)
  off += 8
  for (const a of amostras) { view.setInt16(off, a, true); off += 2 }

  return u8
}

describe('leitura de um WAV normal', () => {
  it('devolve as amostras na ordem e a taxa declarada', () => {
    const r = pcm16FromWav(montarWav([100, -200, 300]))
    expect(r).not.toBeNull()
    expect([...(r?.samples ?? [])]).toEqual([100, -200, 300])
    expect(r?.sampleRate).toBe(16000)
  })

  it('WAV sem amostra nenhuma é válido, com zero amostras', () => {
    // O ditado de silêncio total chega aqui.
    const r = pcm16FromWav(montarWav([]))
    expect(r?.samples).toHaveLength(0)
  })

  it('os extremos de 16 bits sobrevivem', () => {
    const r = pcm16FromWav(montarWav([32767, -32768]))
    expect([...(r?.samples ?? [])]).toEqual([32767, -32768])
  })
})

describe('o cabeçalho NÃO tem 44 bytes sempre', () => {
  it('bloco extra antes do data é pulado, não lido como som', () => {
    // Um WAV de outro programa pode trazer `LIST` com metadados. Pular 44 fixos
    // leria o nome do software como se fosse áudio.
    const r = pcm16FromWav(montarWav([7, 8], { extra: { id: 'LIST', bytes: 10 } }))
    expect([...(r?.samples ?? [])]).toEqual([7, 8])
  })

  it('bloco extra de tamanho ÍMPAR também', () => {
    // Blocos são alinhados em 2: um de tamanho ímpar carrega um byte de
    // preenchimento que não conta no tamanho declarado. Ignorar isso desloca
    // tudo em um byte e o áudio sai como ruído.
    const r = pcm16FromWav(montarWav([11, 22, 33], { extra: { id: 'fact', bytes: 5 } }))
    expect([...(r?.samples ?? [])]).toEqual([11, 22, 33])
  })
})

describe('o que é recusado', () => {
  it('arquivo curto demais', () => {
    expect(pcm16FromWav(new Uint8Array(4))).toBeNull()
  })

  it('não é RIFF', () => {
    const wav = montarWav([1])
    wav[0] = 0x58
    expect(pcm16FromWav(wav)).toBeNull()
  })

  it('não é WAVE', () => {
    const wav = montarWav([1])
    wav[8] = 0x58
    expect(pcm16FromWav(wav)).toBeNull()
  })

  it('compressão diferente de PCM', () => {
    // Mandar bytes comprimidos como se fossem amostras produz ruído branco, e o
    // motor transcreve isso como palavra.
    expect(pcm16FromWav(montarWav([1, 2], { formato: 3 }))).toBeNull()
  })

  it('profundidade diferente de 16 bits', () => {
    expect(pcm16FromWav(montarWav([1, 2], { bits: 8 }))).toBeNull()
  })

  it('sem bloco data', () => {
    // Só o cabeçalho, sem áudio nenhum.
    const so = montarWav([1]).slice(0, 36)
    expect(pcm16FromWav(so)).toBeNull()
  })
})

describe('arquivo truncado', () => {
  it('lê o que existe em vez de estourar os limites', () => {
    // O tamanho declarado no bloco `data` pode passar do arquivo se ele foi
    // cortado. Confiar nele produziria leitura fora do buffer.
    const cheio = montarWav([1, 2, 3, 4, 5])
    const cortado = cheio.slice(0, cheio.length - 4)

    const r = pcm16FromWav(cortado)
    expect(r).not.toBeNull()
    expect(r?.samples.length).toBe(3)
  })
})

describe('repartição em quadros', () => {
  it('cobre todas as amostras, sem repetir nem pular', () => {
    const todas = Int16Array.from({ length: 10 }, (_, i) => i)
    const juntas = [...frames(todas, 4)].flatMap((f) => [...f])
    expect(juntas).toEqual([...todas])
  })

  it('o último quadro é o resto, não é preenchido', () => {
    // Preencher com zeros somaria silêncio ao fim de cada ditado.
    const lista = [...frames(Int16Array.from({ length: 10 }, (_, i) => i), 4)]
    expect(lista.map((f) => f.length)).toEqual([4, 4, 2])
  })

  it('vazio não produz quadro', () => {
    expect([...frames(new Int16Array(0), 4)]).toHaveLength(0)
  })

  it('tamanho zero não trava num laço infinito', () => {
    expect([...frames(Int16Array.from([1, 2]), 0)]).toHaveLength(0)
  })
})
