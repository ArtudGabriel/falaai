import { describe, expect, it } from 'vitest'
import { createPcmBuffer } from '../../src/renderer/src/audio/pcm-buffer'
import { TARGET_SAMPLE_RATE } from '../../src/renderer/src/audio/wav'

describe('acumulação', () => {
  it('devolve os quadros na ORDEM em que chegaram', () => {
    // Trocar a ordem embaralha o áudio, e o whisper transcreve isso como outra
    // coisa — sem erro em lugar nenhum.
    const b = createPcmBuffer(TARGET_SAMPLE_RATE)
    b.push(new Float32Array([1, 2]))
    b.push(new Float32Array([3]))
    b.push(new Float32Array([4, 5, 6]))

    expect([...b.take()]).toEqual([1, 2, 3, 4, 5, 6])
  })

  it('nenhuma amostra se perde no meio', () => {
    const b = createPcmBuffer(TARGET_SAMPLE_RATE)
    let esperado = 0
    for (let i = 0; i < 200; i += 1) {
      const quadro = new Float32Array(2048).fill(i / 200)
      b.push(quadro)
      esperado += quadro.length
    }

    expect(b.size()).toBe(esperado)
    expect(b.take()).toHaveLength(esperado)
  })

  it('quadro vazio é ignorado sem virar item na lista', () => {
    // Acontece entre criar o nó e conectar a fonte.
    const b = createPcmBuffer(TARGET_SAMPLE_RATE)
    b.push(new Float32Array(0))
    b.push(new Float32Array([7]))

    expect([...b.take()]).toEqual([7])
  })
})

describe('duração', () => {
  it('um segundo de amostras é um segundo', () => {
    const b = createPcmBuffer(TARGET_SAMPLE_RATE)
    b.push(new Float32Array(TARGET_SAMPLE_RATE))

    expect(b.durationMs()).toBe(1000)
  })

  it('vazio é zero, não NaN', () => {
    expect(createPcmBuffer(TARGET_SAMPLE_RATE).durationMs()).toBe(0)
  })

  it('taxa inválida devolve zero em vez de infinito', () => {
    // Uma taxa zero vinda de um contexto que não abriu produziria `Infinity`, e
    // o modo reunião cortaria uma fatia a cada quadro.
    const b = createPcmBuffer(0)
    b.push(new Float32Array(100))
    expect(b.durationMs()).toBe(0)
  })
})

describe('esvaziamento', () => {
  it('take ESVAZIA — a fatia seguinte não repete a anterior', () => {
    // Em modo reunião a mesma instância serve fatia após fatia. Sem esvaziar, a
    // segunda fatia carregaria a primeira inteira de novo, e o texto sairia
    // duplicado.
    const b = createPcmBuffer(TARGET_SAMPLE_RATE)
    b.push(new Float32Array([1, 2, 3]))
    expect([...b.take()]).toEqual([1, 2, 3])

    b.push(new Float32Array([4]))
    expect([...b.take()]).toEqual([4])
  })

  it('take de buffer vazio devolve vazio, não explode', () => {
    // O ditado de silêncio total chega aqui.
    const b = createPcmBuffer(TARGET_SAMPLE_RATE)
    expect(b.take()).toHaveLength(0)
    expect(b.size()).toBe(0)
  })

  it('clear descarta sem produzir nada', () => {
    const b = createPcmBuffer(TARGET_SAMPLE_RATE)
    b.push(new Float32Array([1, 2, 3]))
    b.clear()

    expect(b.size()).toBe(0)
    expect(b.take()).toHaveLength(0)
  })

  it('o que saiu do take não muda quando novos quadros chegam', () => {
    // Se o `take` devolvesse uma view sobre a lista interna, o conteúdo já
    // entregue mudaria por baixo de quem o está enviando.
    const b = createPcmBuffer(TARGET_SAMPLE_RATE)
    b.push(new Float32Array([1, 2]))
    const primeiro = b.take()

    b.push(new Float32Array([9, 9]))
    b.take()

    expect([...primeiro]).toEqual([1, 2])
  })
})
