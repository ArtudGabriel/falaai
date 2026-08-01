import workletUrl from './pcm-worklet.js?url'
import { createPcmBuffer, type PcmBuffer } from './pcm-buffer'
import { encodeWav, TARGET_SAMPLE_RATE } from './wav'

// Microfone e áudio do sistema -> PCM 16 kHz -> WAV.
//
// DUAS FONTES, DUAS FAIXAS
//
// Numa reunião o microfone traz só você. O que as outras pessoas dizem sai pelos
// alto-falantes, e para capturar isso é preciso o loopback do sistema —
// `getDisplayMedia` com `audio: 'loopback'`, que o processo main autoriza. Sem
// ele a transcrição de reunião ouve metade da conversa.
//
// As faixas ficam SEPARADAS e não somadas. Somar é mais simples e produz um
// monólogo em que ninguém sabe quem assumiu qual pendência — que é justamente a
// informação que a estruturação por tópicos precisa ter.
//
// `new AudioContext({ sampleRate: 16000 })` faz o Chromium reamostrar as duas
// entradas para a taxa que o whisper.cpp quer, na origem.

export interface Track {
  /** Quanto de áudio está acumulado agora. */
  durationMs(): number
  /**
   * Empacota o que foi capturado até aqui e ESVAZIA o acumulador.
   *
   * Esvaziar é o que permite chamar isto repetidamente no modo reunião sem a
   * fatia seguinte repetir a anterior.
   */
  takeWav(): ArrayBuffer
}

export interface Capture {
  /** Para a onda na tela. Vem do microfone: é a voz de quem está olhando. */
  readonly analyser: AnalyserNode
  /** O microfone. Sempre existe. */
  readonly self: Track
  /**
   * O áudio do sistema.
   *
   * `null` quando o loopback não pôde ser aberto — o app continua gravando o
   * microfone, e quem chama decide o que dizer. Falhar a reunião inteira porque
   * uma das fontes não abriu seria pior que gravar metade.
   */
  readonly others: Track | null
  stop(): Promise<void>
}

export interface CaptureOptions {
  /** Id do microfone escolhido nas Preferências. Vazio = o padrão do sistema. */
  readonly deviceId?: string
  /** Só a reunião pede o áudio do sistema; o ditado curto não. */
  readonly captureSystemAudio?: boolean
}

interface Fonte {
  readonly node: MediaStreamAudioSourceNode
  readonly worklet: AudioWorkletNode
  readonly track: Track
  readonly stream: MediaStream
}

/**
 * Liga uma fonte ao worklet e devolve a faixa.
 *
 * O nó do worklet NÃO é ligado ao destino de propósito: conectá-lo tocaria o
 * áudio de volta nos alto-falantes — no caso do loopback, isso seria uma
 * realimentação que só cresce.
 */
function ligar(context: AudioContext, stream: MediaStream): Fonte {
  const node = context.createMediaStreamSource(stream)
  const worklet = new AudioWorkletNode(context, 'captura-pcm')
  const buffer: PcmBuffer = createPcmBuffer(TARGET_SAMPLE_RATE)

  worklet.port.onmessage = (evento: MessageEvent<Float32Array>) => buffer.push(evento.data)
  node.connect(worklet)

  return {
    node,
    worklet,
    stream,
    track: {
      durationMs: () => buffer.durationMs(),
      takeWav: () => encodeWav(buffer.take(), TARGET_SAMPLE_RATE)
    }
  }
}

/**
 * Abre o áudio do sistema, ou devolve `null`.
 *
 * O pedido leva `video: true` porque o `getDisplayMedia` do Chromium recusa um
 * pedido sem vídeo. Quem decide o que entregar é o processo main, pelo
 * `setDisplayMediaRequestHandler`; a faixa de vídeo é descartada aqui mesmo, na
 * hora, para não manter uma captura de tela viva durante a reunião inteira.
 */
async function abrirSistema(): Promise<MediaStream | null> {
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true })

    for (const video of stream.getVideoTracks()) {
      video.stop()
      stream.removeTrack(video)
    }

    // Sem faixa de áudio o loopback não veio — provavelmente o handler do main
    // não foi registrado, ou o Windows recusou.
    if (stream.getAudioTracks().length === 0) {
      for (const t of stream.getTracks()) t.stop()
      return null
    }

    return stream
  } catch {
    // Recusado, indisponível, ou fora do Windows. A reunião segue com o
    // microfone só.
    return null
  }
}

export async function startCapture(options: CaptureOptions = {}): Promise<Capture> {
  const deviceId = options.deviceId ?? ''

  const microfone = await navigator.mediaDevices.getUserMedia({
    audio: {
      // O ganho automático do Windows sobe o ruído de fundo entre as frases, e o
      // whisper transcreve isso como palavra.
      //
      // O cancelamento de eco fica LIGADO e isso importa em reunião: sem ele o
      // microfone capta os alto-falantes, e a fala das outras pessoas apareceria
      // nas DUAS faixas — duplicada no texto final.
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: false,
      ...(deviceId === '' ? {} : { deviceId: { exact: deviceId } })
    }
  })

  const sistema = options.captureSystemAudio === true ? await abrirSistema() : null

  // A TAXA É PEDIDA AQUI, não corrigida depois. O Chromium reamostra as entradas
  // (quase sempre 44,1 ou 48 kHz) usando o mesmo código que um ffmpeg usaria.
  const context = new AudioContext({ sampleRate: TARGET_SAMPLE_RATE })

  const soltarTudo = (): void => {
    for (const t of microfone.getTracks()) t.stop()
    for (const t of sistema?.getTracks() ?? []) t.stop()
  }

  // A partir daqui qualquer falha precisa soltar as fontes: sem isto o indicador
  // de microfone em uso do Windows fica aceso para sempre.
  try {
    await context.audioWorklet.addModule(workletUrl)

    const fonteMic = ligar(context, microfone)
    const fonteSistema = sistema === null ? null : ligar(context, sistema)

    const analyser = context.createAnalyser()
    // 1024 a 16 kHz dá ~64 ms de janela: rápido o bastante para a onda acompanhar
    // a fala sem tremer a cada estalo.
    analyser.fftSize = 1024
    analyser.smoothingTimeConstant = 0.6
    fonteMic.node.connect(analyser)

    let parado = false

    return {
      analyser,
      self: fonteMic.track,
      others: fonteSistema?.track ?? null,
      stop: async () => {
        if (parado) return
        parado = true
        for (const fonte of [fonteMic, fonteSistema]) {
          if (fonte === null) continue
          fonte.worklet.port.onmessage = null
          fonte.worklet.disconnect()
          fonte.node.disconnect()
        }
        soltarTudo()
        await context.close().catch(() => {})
      }
    }
  } catch (thrown) {
    soltarTudo()
    await context.close().catch(() => {})
    throw thrown
  }
}
