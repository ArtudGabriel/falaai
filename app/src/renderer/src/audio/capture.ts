import workletUrl from './pcm-worklet.js?url'
import { createPcmBuffer, type PcmBuffer } from './pcm-buffer'
import { encodeWav, TARGET_SAMPLE_RATE } from './wav'

// Microfone -> PCM 16 kHz -> WAV.
//
// POR QUE NÃO HÁ MAIS MediaRecorder NEM DECODIFICAÇÃO DE WEBM
//
// A versão anterior gravava webm/opus e depois decodificava com o
// `decodeAudioData` para voltar a ter amostras. Duas conversões para chegar onde
// já se estava — e webm ainda por cima não se fatia, o que inviabilizava o modo
// reunião.
//
// `new AudioContext({ sampleRate: 16000 })` faz o Chromium reamostrar a entrada
// do microfone para a taxa que o whisper.cpp quer, na origem. O worklet entrega
// os quadros já prontos. O caminho inteiro virou: capturar, juntar, empacotar.
//
// A parte com decisão é o `pcm-buffer.ts`, que tem teste. Aqui é plumbing do Web
// Audio, conferido no app empacotado.

export interface Capture {
  /** Para a onda na tela. */
  readonly analyser: AnalyserNode
  /** Quanto de áudio está acumulado agora. */
  durationMs(): number
  /**
   * Empacota o que foi capturado até aqui e ESVAZIA o acumulador.
   *
   * Esvaziar é o que permite chamar isto repetidamente no modo reunião sem a
   * fatia seguinte repetir a anterior.
   */
  takeWav(): ArrayBuffer
  /** Solta o microfone e o contexto. Idempotente. */
  stop(): Promise<void>
}

export interface CaptureOptions {
  /** Id do dispositivo escolhido nas Preferências. Vazio = o padrão do sistema. */
  readonly deviceId?: string
}

export async function startCapture(options: CaptureOptions = {}): Promise<Capture> {
  const deviceId = options.deviceId ?? ''

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      // O ganho automático do Windows sobe o ruído de fundo entre as frases, e o
      // whisper transcreve isso como palavra. O cancelamento de eco e o supressor
      // de ruído ficam ligados porque ajudam de verdade.
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: false,
      ...(deviceId === '' ? {} : { deviceId: { exact: deviceId } })
    }
  })

  // A TAXA É PEDIDA AQUI, não corrigida depois. O Chromium reamostra a entrada do
  // dispositivo (quase sempre 44,1 ou 48 kHz) para esta, usando o mesmo código
  // que um ffmpeg usaria.
  const context = new AudioContext({ sampleRate: TARGET_SAMPLE_RATE })

  // A partir daqui qualquer falha precisa soltar o microfone: sem isto o
  // indicador de microfone em uso do Windows fica aceso para sempre.
  try {
    await context.audioWorklet.addModule(workletUrl)

    const fonte = context.createMediaStreamSource(stream)

    const analyser = context.createAnalyser()
    // 1024 a 16 kHz dá ~64 ms de janela: rápido o bastante para a onda acompanhar
    // a fala sem tremer a cada estalo.
    analyser.fftSize = 1024
    analyser.smoothingTimeConstant = 0.6

    const captura = new AudioWorkletNode(context, 'captura-pcm')
    const buffer: PcmBuffer = createPcmBuffer(TARGET_SAMPLE_RATE)
    captura.port.onmessage = (evento: MessageEvent<Float32Array>) => buffer.push(evento.data)

    fonte.connect(analyser)
    fonte.connect(captura)
    // O nó do worklet NÃO é ligado ao destino de propósito: conectá-lo tocaria a
    // voz da pessoa de volta nos alto-falantes. Um AudioWorkletNode roda mesmo
    // sem saída conectada, desde que tenha entrada.

    let parado = false

    return {
      analyser,
      durationMs: () => buffer.durationMs(),
      takeWav: () => encodeWav(buffer.take(), TARGET_SAMPLE_RATE),
      stop: async () => {
        if (parado) return
        parado = true
        captura.port.onmessage = null
        captura.disconnect()
        fonte.disconnect()
        for (const track of stream.getTracks()) track.stop()
        await context.close().catch(() => {})
      }
    }
  } catch (thrown) {
    for (const track of stream.getTracks()) track.stop()
    await context.close().catch(() => {})
    throw thrown
  }
}
