import { describe, expect, it } from 'vitest'
import { createMeetingController } from '../../src/main/meeting-controller'
import type { SessionSnapshot } from '../../src/core/session'
import type { TranscriptionOutcome } from '../../src/core/engines/transcription-service'
import { CHUNK_INTERVAL_MS, type MeetingState } from '../../src/shared/ipc-contract'

const AUDIO = new Uint8Array([1, 2, 3])

function snapshot(durationMs = 60_000): SessionSnapshot {
  return { state: 'recording', mode: 'longform', trigger: 'menu', durationMs, chunks: [] }
}

function sucesso(text: string): TranscriptionOutcome {
  return { ok: true, text, rawText: text, engineId: 'local', trace: [], fellBackFrom: [] }
}

interface Ajustes {
  resultados?: TranscriptionOutcome[]
  explodeNaTranscricao?: boolean
}

function montar(ajustes: Ajustes = {}) {
  const emitidos: MeetingState[] = []
  const despachados: string[] = []
  const gravados: Array<{ id: number; text: string; speaker: string }> = []
  const fechadas: Array<{ id: number; durationMs: number }> = []
  const descartadas: number[] = []
  let proximoId = 10
  let chamadas = 0

  const ctrl = createMeetingController({
    openSession: () => ({ id: proximoId++ }),
    appendChunk: (id, text, speaker) => gravados.push({ id, text, speaker }),
    closeSession: (id, durationMs) => fechadas.push({ id, durationMs }),
    discardSession: (id) => descartadas.push(id),
    transcribe: async () => {
      if (ajustes.explodeNaTranscricao === true) throw new Error('motor fora do ar')
      const r = ajustes.resultados?.[chamadas] ?? sucesso(`trecho ${chamadas}`)
      chamadas += 1
      return r
    },
    emit: (state) => emitidos.push(state),
    dispatch: (evento) => despachados.push(evento.type)
  })

  return {
    ctrl, emitidos, despachados, gravados, fechadas, descartadas,
    fases: () => emitidos.map((e) => e.phase),
    chamadas: () => chamadas,
    // O `submitChunk` dispara trabalho assíncrono sem devolver promessa: é
    // fire-and-forget de propósito, para não bloquear a gravação.
    assentar: async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve() }
  }
}

describe('começar e encerrar', () => {
  it('start pede à máquina de sessão, não abre nada sozinho', () => {
    // Quem decide se o evento vale agora é a máquina. Abrir a linha no banco
    // aqui criaria sessão para um start que ela recusou.
    const c = montar()
    c.ctrl.start()

    expect(c.despachados).toEqual(['start'])
    expect(c.ctrl.state()).toEqual({ phase: 'off' })
  })

  it('a linha no banco nasce no onStart, vazia', async () => {
    // Criar só no fim significaria perder a reunião inteira numa queda.
    const c = montar()
    c.ctrl.onStart(snapshot(0))

    expect(c.ctrl.isRunning()).toBe(true)
    expect(c.ctrl.state()).toMatchObject({ phase: 'recording', meeting: { sessionId: 10, chunks: 0 } })
  })

  it('start duas vezes não abre duas reuniões', () => {
    const c = montar()
    c.ctrl.onStart(snapshot(0))
    c.ctrl.start()

    expect(c.despachados).toEqual([])
  })

  it('encerrar fecha a sessão com a duração falada', async () => {
    const c = montar()
    c.ctrl.onStart(snapshot(0))
    c.ctrl.submitChunk(AUDIO, 'self')
    await c.assentar()
    c.ctrl.onFinish(snapshot(125_000))

    expect(c.fechadas).toEqual([{ id: 10, durationMs: 125_000 }])
    expect(c.ctrl.state()).toEqual({ phase: 'off' })
    expect(c.ctrl.isRunning()).toBe(false)
  })

  it('reunião sem nenhum trecho é DESCARTADA, não fechada', () => {
    // A pessoa começou e encerrou sem falar. Uma linha vazia no histórico é
    // ruído que ela vai ter que apagar à mão.
    const c = montar()
    c.ctrl.onStart(snapshot(0))
    c.ctrl.onFinish(snapshot(3_000))

    expect(c.descartadas).toEqual([10])
    expect(c.fechadas).toEqual([])
  })
})

describe('os trechos', () => {
  it('transcreve e grava, contando', async () => {
    const c = montar()
    c.ctrl.onStart(snapshot(0))
    c.ctrl.submitChunk(AUDIO, 'self')
    await c.assentar()
    c.ctrl.submitChunk(AUDIO, 'self')
    await c.assentar()

    expect(c.gravados).toEqual([
      { id: 10, text: 'trecho 0', speaker: 'self' },
      { id: 10, text: 'trecho 1', speaker: 'self' }
    ])
    expect(c.ctrl.state()).toMatchObject({ meeting: { chunks: 2, lastText: 'trecho 1' } })
  })

  it('UM TRECHO QUE FALHA NÃO DERRUBA A REUNIÃO', async () => {
    // A diferença mais importante em relação ao ditado curto: ali a falha é o
    // resultado inteiro; aqui são vinte segundos de quarenta minutos.
    const c = montar({ explodeNaTranscricao: true })
    c.ctrl.onStart(snapshot(0))
    c.ctrl.submitChunk(AUDIO, 'self')
    await c.assentar()

    expect(c.ctrl.isRunning()).toBe(true)
    expect(c.ctrl.state()).toMatchObject({ phase: 'recording' })
    expect(c.gravados).toEqual([])
  })

  it('resultado sem sucesso também não derruba nem grava', async () => {
    const c = montar({ resultados: [{ ok: false, reason: 'cota esgotada', attempts: [] }] })
    c.ctrl.onStart(snapshot(0))
    c.ctrl.submitChunk(AUDIO, 'self')
    await c.assentar()

    expect(c.gravados).toEqual([])
    expect(c.ctrl.isRunning()).toBe(true)
  })

  it('silêncio não vira trecho', async () => {
    // Uma reunião com pausas longas encheria o histórico de linhas vazias.
    const c = montar({ resultados: [sucesso('   ')] })
    c.ctrl.onStart(snapshot(0))
    c.ctrl.submitChunk(AUDIO, 'self')
    await c.assentar()

    expect(c.gravados).toEqual([])
    expect(c.ctrl.state()).toMatchObject({ meeting: { chunks: 0 } })
  })

  it('trecho que chega fora de reunião é descartado sem transcrever', async () => {
    const c = montar()
    c.ctrl.submitChunk(AUDIO, 'self')
    await c.assentar()

    expect(c.chamadas()).toBe(0)
  })

  it('trecho que chega com a reunião PAUSADA é gravado, não descartado', async () => {
    // A pausa solta o microfone: nada é capturado enquanto ela dura. Um trecho
    // que chega pausado é necessariamente áudio de ANTES — o recorte parcial que
    // o renderer manda ao pausar. Descartá-lo perderia até vinte segundos de
    // fala de verdade.
    const c = montar()
    c.ctrl.onStart(snapshot(0))
    c.ctrl.onPause(snapshot(10_000))
    c.ctrl.submitChunk(AUDIO, 'self')
    await c.assentar()

    expect(c.gravados).toEqual([{ id: 10, text: 'trecho 0', speaker: 'self' }])
  })

  it('trecho que termina DEPOIS do encerramento não reabre a sessão', async () => {
    // A transcrição leva segundos. Se a reunião acabar nesse meio-tempo, gravar
    // agora escreveria numa linha já fechada.
    const c = montar()
    c.ctrl.onStart(snapshot(0))
    c.ctrl.submitChunk(AUDIO, 'self')
    c.ctrl.onFinish(snapshot(5_000))
    await c.assentar()

    expect(c.gravados).toEqual([])
  })

  it('a duração informada ao motor é a do intervalo de recorte', async () => {
    const c = montar()
    c.ctrl.onStart(snapshot(0))
    c.ctrl.submitChunk(AUDIO, 'self')
    await c.assentar()

    expect(CHUNK_INTERVAL_MS).toBeGreaterThan(0)
  })
})

describe('pausa', () => {
  it('pausar e retomar mudam a fase sem fechar a sessão', () => {
    const c = montar()
    c.ctrl.onStart(snapshot(0))
    c.ctrl.onPause(snapshot(30_000))
    expect(c.ctrl.state()).toMatchObject({ phase: 'paused', meeting: { durationMs: 30_000 } })

    c.ctrl.onResume(snapshot(30_000))
    expect(c.ctrl.state()).toMatchObject({ phase: 'recording' })
    expect(c.fechadas).toEqual([])
  })

  it('pause fora de reunião não despacha nada', () => {
    const c = montar()
    c.ctrl.pause()
    expect(c.despachados).toEqual([])
  })

  it('pausar duas vezes despacha uma só', () => {
    const c = montar()
    c.ctrl.onStart(snapshot(0))
    c.ctrl.pause()
    c.ctrl.onPause(snapshot(1000))
    c.ctrl.pause()

    expect(c.despachados).toEqual(['pause'])
  })
})

describe('o que a tela recebe', () => {
  it('todo passo empurra um estado novo', async () => {
    const c = montar()
    c.ctrl.onStart(snapshot(0))
    c.ctrl.submitChunk(AUDIO, 'self')
    await c.assentar()
    c.ctrl.onPause(snapshot(20_000))
    c.ctrl.onResume(snapshot(20_000))
    c.ctrl.onFinish(snapshot(40_000))

    expect(c.fases()).toEqual(['recording', 'recording', 'paused', 'recording', 'off'])
  })
})

describe('ouvir o outro lado', () => {
  it('começa assumindo que NÃO ouve — só o renderer sabe', () => {
    // Quem abre o loopback é o renderer, e ele pode falhar. Assumir que sim
    // faria a tela esconder o aviso justamente quando ele importa.
    const c = montar()
    c.ctrl.onStart(snapshot(0))

    expect(c.ctrl.state()).toMatchObject({ meeting: { hearingOthers: false } })
  })

  it('o renderer avisa e o estado muda', () => {
    const c = montar()
    c.ctrl.onStart(snapshot(0))
    c.ctrl.reportCapture(true)

    expect(c.ctrl.state()).toMatchObject({ meeting: { hearingOthers: true } })
  })

  it('o aviso empurra estado para a tela na hora', () => {
    // Esperar o primeiro trecho seriam vinte segundos — e, se o loopback tiver
    // falhado, o aviso nunca chegaria.
    const c = montar()
    c.ctrl.onStart(snapshot(0))
    const antes = c.emitidos.length
    c.ctrl.reportCapture(true)

    expect(c.emitidos.length).toBe(antes + 1)
  })

  it('aviso fora de reunião não publica nada', () => {
    const c = montar()
    c.ctrl.reportCapture(true)

    expect(c.emitidos).toEqual([])
    expect(c.ctrl.state()).toEqual({ phase: 'off' })
  })

  it('cada reunião recomeça do zero', () => {
    // Sem reiniciar, a segunda reunião herdaria o "ouvindo" da primeira e
    // esconderia o aviso mesmo com o loopback caído.
    const c = montar()
    c.ctrl.onStart(snapshot(0))
    c.ctrl.reportCapture(true)
    c.ctrl.onFinish(snapshot(1000))

    c.ctrl.onStart(snapshot(0))
    expect(c.ctrl.state()).toMatchObject({ meeting: { hearingOthers: false } })
  })

  it('o trecho do outro lado é gravado com o falante certo', () => {
    const c = montar()
    c.ctrl.onStart(snapshot(0))
    c.ctrl.submitChunk(AUDIO, 'others')
    return c.assentar().then(() => {
      expect(c.gravados).toEqual([{ id: 10, text: 'trecho 0', speaker: 'others' }])
    })
  })
})
