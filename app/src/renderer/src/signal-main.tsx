import { StrictMode, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Signal, type SignalPhase } from './components/signal'
import { startCapture, type Capture } from './audio/capture'
import './styles/tokens.css'

// A janela do sinal. É ela que segura o microfone.
//
// POR QUE A CAPTAÇÃO MORA NO RENDERER E NÃO NO MAIN
//
// `getUserMedia` e o Web Audio são APIs do Chromium; no processo main elas
// simplesmente não existem. O main manda comandos, o renderer grava e devolve o
// áudio pronto — já como WAV 16 kHz mono, que é o que o whisper.cpp quer.
//
// É por isso que `SignalCommand` tem `stop` e `close`: pelo atalho de teclado
// quem descobre que o ditado acabou é o main, e sem avisar daqui o microfone
// ficaria aberto para sempre.

function SignalApp(): JSX.Element {
  const [phase, setPhase] = useState<SignalPhase>('idle')
  const [analyser, setAnalyser] = useState<AnalyserNode | null>(null)
  const [session, setSession] = useState(0)
  const [text, setText] = useState<string | undefined>(undefined)
  const [pasted, setPasted] = useState<boolean | undefined>(undefined)
  const [reason, setReason] = useState<string | undefined>(undefined)

  // Em ref, não em estado: os comandos chegam por IPC fora do ciclo do React e
  // precisam do valor de AGORA, não do valor do último render.
  const captura = useRef<Capture | null>(null)
  // `stop` pode chegar antes de a captação ter começado (atalho encostado). Sem
  // esta marca, o `await` de `getUserMedia` terminaria depois e deixaria um
  // microfone aberto que ninguém mais desliga.
  const querendoGravar = useRef(false)

  function soltar(): void {
    const atual = captura.current
    captura.current = null
    querendoGravar.current = false
    setAnalyser(null)
    void atual?.stop()
  }

  async function gravar(): Promise<void> {
    querendoGravar.current = true

    let nova: Capture
    try {
      nova = await startCapture()
    } catch {
      // Microfone negado, em uso exclusivo por outro programa, ou o worklet não
      // carregou. Quem mostra o recado é o main, que é quem sabe se o ditado
      // ainda faz sentido.
      querendoGravar.current = false
      window.fala.signal.cancel()
      return
    }

    // O comando de parar chegou enquanto a permissão estava sendo resolvida.
    if (!querendoGravar.current) {
      void nova.stop()
      return
    }

    captura.current = nova
    setAnalyser(nova.analyser)
  }

  /**
   * Empacota o que foi gravado e manda para o main.
   *
   * O áudio é retirado ANTES de soltar o microfone: `stop()` fecha o contexto de
   * áudio, e um `takeWav` depois disso perderia os últimos quadros.
   */
  function pararEEnviar(): void {
    querendoGravar.current = false
    const atual = captura.current
    if (atual === null) return

    const wav = atual.takeWav()
    captura.current = null
    setAnalyser(null)
    void atual.stop()

    // WAV de zero amostra segue adiante de propósito: quem decide que silêncio é
    // sucesso é o serviço de transcrição, e engolir aqui esconderia dele um caso
    // que ele já trata.
    window.fala.signal.sendAudio(wav)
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
          soltar()
          setReason(command.reason)
          setPhase('error')
          return

        case 'cancel':
          soltar()
          setPhase('cancelled')
          return

        case 'close':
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
