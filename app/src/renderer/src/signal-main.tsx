import { StrictMode, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Signal, type SignalPhase } from './components/signal'
import { webmToWav } from './audio/to-wav'
import './styles/tokens.css'

// A janela do sinal. É ela que segura o microfone.
//
// POR QUE A CAPTAÇÃO MORA NO RENDERER E NÃO NO MAIN
//
// `getUserMedia` e `MediaRecorder` são APIs do Chromium; no processo main elas
// simplesmente não existem. O main manda comandos, o renderer grava e devolve o
// áudio pronto. É por isso que `SignalCommand` tem `stop` e `close`: pelo atalho
// de teclado quem descobre que o ditado acabou é o main, e sem avisar daqui o
// gravador ficaria ligado para sempre.

/** Codec da gravação. Vira WAV 16 kHz mono antes de sair daqui. */
const MIME_PREFERIDO = 'audio/webm;codecs=opus'

interface Captura {
  readonly stream: MediaStream
  readonly context: AudioContext
  readonly analyser: AnalyserNode
  readonly recorder: MediaRecorder
}

function escolherMime(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined
  if (MediaRecorder.isTypeSupported(MIME_PREFERIDO)) return MIME_PREFERIDO
  if (MediaRecorder.isTypeSupported('audio/webm')) return 'audio/webm'
  // Deixar o navegador escolher é melhor que recusar a gravar: seja qual for o
  // contêiner, o `decodeAudioData` do Chromium abre e a conversão para WAV é a
  // mesma.
  return undefined
}

function SignalApp(): JSX.Element {
  const [phase, setPhase] = useState<SignalPhase>('idle')
  const [analyser, setAnalyser] = useState<AnalyserNode | null>(null)
  const [session, setSession] = useState(0)
  const [text, setText] = useState<string | undefined>(undefined)
  const [pasted, setPasted] = useState<boolean | undefined>(undefined)
  const [reason, setReason] = useState<string | undefined>(undefined)

  // Em ref, não em estado: os comandos chegam por IPC fora do ciclo do React e
  // precisam do valor de AGORA, não do valor do último render.
  const captura = useRef<Captura | null>(null)
  // `stop` pode chegar antes de a gravação ter começado (atalho encostado). Sem
  // esta marca o `await` de `getUserMedia` terminaria depois e deixaria um
  // microfone aberto que ninguém mais desliga.
  const querendoGravar = useRef(false)
  // O áudio sai no evento `stop` do gravador, que é assíncrono. Este sinalizador
  // diz se ele deve ser enviado ou jogado fora (cancelamento).
  const enviarAoParar = useRef(false)

  function soltar(): void {
    const atual = captura.current
    captura.current = null
    querendoGravar.current = false
    setAnalyser(null)
    if (atual === null) return

    if (atual.recorder.state !== 'inactive') atual.recorder.stop()
    for (const track of atual.stream.getTracks()) track.stop()
    void atual.context.close().catch(() => {})
  }

  async function gravar(): Promise<void> {
    querendoGravar.current = true
    enviarAoParar.current = true

    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        // O ganho automático do Windows sobe o ruído de fundo entre as frases e
        // o whisper transcreve isso como palavra. O cancelamento de eco e o
        // supressor de ruído ficam ligados porque ajudam de verdade.
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false }
      })
    } catch {
      // Microfone negado ou em uso exclusivo por outro programa. Quem mostra o
      // recado é o main, que é quem sabe se o ditado ainda faz sentido.
      querendoGravar.current = false
      window.fala.signal.cancel()
      return
    }

    // O comando de parar chegou enquanto a permissão estava sendo resolvida.
    if (!querendoGravar.current) {
      for (const track of stream.getTracks()) track.stop()
      return
    }

    const context = new AudioContext()
    const node = context.createAnalyser()
    // 1024 dá ~23ms de janela a 44.1kHz: rápido o bastante para a onda acompanhar
    // a fala sem tremer a cada estalo.
    node.fftSize = 1024
    node.smoothingTimeConstant = 0.6
    context.createMediaStreamSource(stream).connect(node)

    const mime = escolherMime()
    const recorder = new MediaRecorder(stream, mime === undefined ? {} : { mimeType: mime })
    const pedacos: Blob[] = []

    recorder.addEventListener('dataavailable', (event) => {
      if (event.data.size > 0) pedacos.push(event.data)
    })

    recorder.addEventListener('stop', () => {
      if (!enviarAoParar.current) return
      enviarAoParar.current = false
      const blob = new Blob(pedacos, mime === undefined ? {} : { type: mime })

      // A conversão para WAV 16 kHz acontece AQUI e não no main: o decodificador
      // de webm e o reamostrador são do Chromium, e o processo main não os tem.
      // É o que dispensa um ffmpeg de dezenas de MB no instalador.
      //
      // Blob vazio segue adiante de propósito: quem decide que silêncio é
      // sucesso é o serviço de transcrição, e engolir aqui esconderia dele um
      // caso que ele já trata.
      void blob.arrayBuffer()
        .then((buffer) => webmToWav(buffer))
        .then((wav) => window.fala.signal.sendAudio(wav))
        .catch(() => {
          // Áudio que não decodifica é ditado perdido, e o main precisa saber
          // para tirar a janela da tela em vez de esperar um áudio que nunca vem.
          window.fala.signal.cancel()
        })
    })

    recorder.start()
    captura.current = { stream, context, analyser: node, recorder }
    setAnalyser(node)
  }

  function pararEEnviar(): void {
    querendoGravar.current = false
    const atual = captura.current
    if (atual === null) return
    // `stop()` dispara o `dataavailable` final e depois o `stop`, que envia. O
    // stream e o contexto só podem morrer DEPOIS disso.
    if (atual.recorder.state !== 'inactive') atual.recorder.stop()
    for (const track of atual.stream.getTracks()) track.stop()
    void atual.context.close().catch(() => {})
    captura.current = null
    setAnalyser(null)
  }

  useEffect(() => {
    const cancelar = window.fala.signal.onCommand((command) => {
      switch (command.type) {
        case 'start':
          setText(undefined)
          setPasted(undefined)
          setReason(undefined)
          setSession((n) => n + 1)
          setPhase('recording')
          void gravar()
          return

        case 'stop':
          pararEEnviar()
          return

        case 'processing':
          setPhase('processing')
          return

        case 'result':
          setText(command.text)
          setPasted(command.pasted)
          setPhase('done')
          return

        case 'failed':
          enviarAoParar.current = false
          soltar()
          setReason(command.reason)
          setPhase('error')
          return

        case 'cancel':
          enviarAoParar.current = false
          soltar()
          setPhase('cancelled')
          return

        case 'close':
          enviarAoParar.current = false
          soltar()
          setPhase('idle')
          setText(undefined)
          setPasted(undefined)
          setReason(undefined)
          return
      }
    })

    return () => {
      cancelar()
      soltar()
    }
  }, [])

  return (
    <Signal
      phase={phase}
      analyser={analyser}
      session={session}
      {...(text === undefined ? {} : { text })}
      {...(pasted === undefined ? {} : { pasted })}
      {...(reason === undefined ? {} : { reason })}
      actions={{
        cancel: () => window.fala.signal.cancel(),
        finish: () => window.fala.signal.finish(),
        copy: (value) => { void navigator.clipboard.writeText(value) },
        dismiss: () => window.fala.signal.dismiss(),
        undo: () => window.fala.signal.undo()
      }}
    />
  )
}

const raiz = document.getElementById('root')
if (raiz === null) throw new Error('o elemento #root não existe em signal.html')

createRoot(raiz).render(
  <StrictMode>
    <SignalApp />
  </StrictMode>
)
