import { useEffect, useRef } from 'react'

// A onda é o produto inteiro numa forma só.
//
// POR QUE UMA LINHA E NÃO BARRAS
//
// O equalizador de barras é a forma padrão da categoria — Wispr Flow,
// Superwhisper e o Dita Aí desenham todos o mesmo widget. Uma linha reta que se
// deforma com a voz diz a mesma coisa ("estou ouvindo") sem parecer um controle
// de áudio: no silêncio ela é uma reta, que é exatamente a informação correta, e
// não um conjunto de barrinhas paradas fingindo atividade.
//
// A envoltória afunila nas pontas (`Math.sin(π·t)`), então a linha nasce e morre
// reta nas bordas. Isso é o que faz ela ler como "uma linha sendo perturbada" em
// vez de "um gráfico dentro de uma caixa" — e é o que dispensa qualquer moldura.

/**
 * A COR É FIXA NOS DOIS TEMAS, de propósito.
 *
 * Este desenho fica por cima de aplicativo de terceiro e não tem como saber o
 * fundo. `#2580c1` foi escolhido por varredura da rampa cobalto como o único
 * ponto que passa de 3:1 contra branco, contra o cinza do Windows e contra
 * editor escuro (4.25 / 3.83 / 3.92). Trocar por `var(--brand)` faria o sinal
 * sumir metade das vezes.
 */
const SIGNAL_COLOR = '#2580c1'

const SAMPLE_COUNT = 48
/** Fração da altura que a onda ocupa em amplitude máxima, para cada lado. */
const AMPLITUDE_RATIO = 0.36
/** Suavização exponencial: 1 = sem inércia, 0 = congelado. */
const SMOOTHING = 0.35
/** Quadros por segundo do modo de movimento reduzido. */
const REDUCED_MOTION_INTERVAL_MS = 200

export type WaveformPhase = 'recording' | 'processing'

export interface WaveformProps {
  /** `null` desenha a linha reta — é o que aparece antes do microfone abrir. */
  readonly analyser: AnalyserNode | null
  /** Muda a cada gravação para re-armar o desenho. */
  readonly session: number
  readonly phase: WaveformPhase
  readonly reducedMotion?: boolean
}

export function Waveform({ analyser, session, phase, reducedMotion = false }: WaveformProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (canvas === null) return

    const context = canvas.getContext('2d')
    if (context === null) return

    const spectrum = analyser === null ? null : new Uint8Array(analyser.frequencyBinCount)
    if (analyser !== null) analyser.smoothingTimeConstant = 0.8

    const levels = new Float32Array(SAMPLE_COUNT)
    let width = 0
    let height = 0
    let pulsePosition = 0
    let frameHandle: number | null = null
    let timerHandle: ReturnType<typeof setInterval> | null = null

    // O canvas pode não ter layout no primeiro quadro. Medir a cada volta e só
    // desenhar quando houver largura evita travar em zero para sempre.
    function measure(): boolean {
      const ratio = window.devicePixelRatio || 1
      const nextWidth = Math.round(canvas!.clientWidth * ratio)
      const nextHeight = Math.round(canvas!.clientHeight * ratio)
      if (nextWidth !== width || nextHeight !== height) {
        width = nextWidth
        height = nextHeight
        canvas!.width = width
        canvas!.height = height
      }
      return width > 0 && height > 0
    }

    function readLevels(): Float32Array {
      if (spectrum === null || analyser === null) return levels.fill(0)
      analyser.getByteFrequencyData(spectrum)
      for (let i = 0; i < SAMPLE_COUNT; i++) {
        // Concentra nos bins graves/médios, onde a voz vive. Ir até o topo do
        // espectro faria a linha reagir a chiado de ventoinha.
        const bin = Math.min(spectrum.length - 1, 1 + Math.floor((i / SAMPLE_COUNT) * 22))
        const raw = Math.pow((spectrum[bin] ?? 0) / 255, 1.5)
        levels[i] = (levels[i] ?? 0) + (raw - (levels[i] ?? 0)) * SMOOTHING
      }
      return levels
    }

    function draw(): void {
      if (!measure()) return
      const ratio = window.devicePixelRatio || 1
      const middle = height / 2
      const maxAmplitude = height * AMPLITUDE_RATIO
      const amplitudes = phase === 'recording' ? readLevels() : levels.fill(0)

      context!.clearRect(0, 0, width, height)
      context!.strokeStyle = SIGNAL_COLOR
      context!.lineWidth = 2 * ratio
      context!.lineCap = 'round'
      context!.lineJoin = 'round'
      context!.beginPath()

      for (let i = 0; i < SAMPLE_COUNT; i++) {
        const t = i / (SAMPLE_COUNT - 1)
        // Afunilamento nas pontas: a linha chega reta na borda.
        const envelope = Math.sin(Math.PI * t)
        let offset = (amplitudes[i] ?? 0) * maxAmplitude * envelope
        // Alterna o lado para virar onda, e não uma corcova só.
        if (i % 2 === 1) offset = -offset

        if (phase === 'processing') {
          // Sem microfone, mas ainda vivo: um pulso viaja pela linha. Continua
          // sem palavra nenhuma — no modo remoto esta fase dura frações de
          // segundo e um "Transcrevendo…" seria só um flash.
          const distance = Math.abs(t - pulsePosition)
          offset = Math.exp(-(distance * distance) / 0.006) * maxAmplitude * 0.55 * (i % 2 === 1 ? -1 : 1)
        }

        const x = t * width
        const y = middle + offset
        if (i === 0) context!.moveTo(x, y)
        else context!.lineTo(x, y)
      }
      context!.stroke()
    }

    if (reducedMotion) {
      // Alternativa real para prefers-reduced-motion: em vez de 60fps, a linha
      // atualiza 5x por segundo. Continua sendo o mesmo dado, sem o movimento
      // contínuo que dispara enxaqueca vestibular.
      draw()
      timerHandle = setInterval(() => {
        pulsePosition = (pulsePosition + 0.2) % 1
        draw()
      }, REDUCED_MOTION_INTERVAL_MS)
      return () => {
        if (timerHandle !== null) clearInterval(timerHandle)
      }
    }

    const loop = (): void => {
      frameHandle = requestAnimationFrame(loop)
      pulsePosition = (pulsePosition + 0.012) % 1
      draw()
    }
    loop()
    return () => {
      if (frameHandle !== null) cancelAnimationFrame(frameHandle)
    }
  }, [analyser, session, phase, reducedMotion])

  return <canvas ref={canvasRef} aria-hidden="true" />
}
