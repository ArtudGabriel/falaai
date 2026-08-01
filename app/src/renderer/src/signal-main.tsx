import { StrictMode, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Signal, type SignalPhase } from './components/signal'
import { startCapture, type Capture } from './audio/capture'
import { CHUNK_INTERVAL_MS, type SessionLength } from '../../shared/ipc-contract'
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

/** Só existe para o compilador reclamar de um comando não tratado. */
function verificarExaustividade(_comando: never): void {}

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
  // Modo da gravação em curso. Em reunião o áudio sai em fatias periódicas; no
  // ditado curto sai inteiro, no fim.
  const modo = useRef<SessionLength>('dictation')
  const recorte = useRef<ReturnType<typeof setInterval> | null>(null)

  function pararRecorte(): void {
    if (recorte.current !== null) clearInterval(recorte.current)
    recorte.current = null
  }

  function soltar(): void {
    pararRecorte()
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
      nova = await startCapture({ captureSystemAudio: modo.current === 'longform' })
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

    // REUNIÃO: o áudio sai a cada poucos segundos em vez de esperar o fim. Uma
    // reunião de quarenta minutos num bloco só seria um arquivo de mais de
    // 100 MB, e o texto só apareceria quando ela acabasse.
    if (modo.current === 'longform') {
      // ANTES do primeiro recorte: é este aviso que faz a tela dizer "estou
      // ouvindo só você" enquanto ainda dá tempo de corrigir.
      window.fala.signal.reportCapture(nova.others !== null)

      recorte.current = setInterval(() => {
        const viva = captura.current
        if (viva === null) return
        // Uma fatia POR FAIXA. `takeWav` esvazia, então a próxima começa onde
        // esta terminou, sem repetir nem pular — e as duas seguem em paralelo.
        window.fala.signal.sendAudioChunk(viva.self.takeWav(), 'self')
        if (viva.others !== null) window.fala.signal.sendAudioChunk(viva.others.takeWav(), 'others')
      }, CHUNK_INTERVAL_MS)
    }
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

    pararRecorte()
    const eraReuniao = modo.current === 'longform'
    const wav = atual.self.takeWav()
    const wavOutros = atual.others?.takeWav() ?? null
    captura.current = null
    setAnalyser(null)
    void atual.stop()

    // WAV de zero amostra segue adiante de propósito: quem decide que silêncio é
    // sucesso é o serviço de transcrição, e engolir aqui esconderia dele um caso
    // que ele já trata.
    //
    // Numa reunião o resto vai pelo MESMO canal das fatias anteriores. Mandá-lo
    // por `sendAudio` faria o main tratar os últimos segundos como se fossem um
    // ditado curto — colando o texto no campo de quem estava só gravando.
    if (eraReuniao) {
      window.fala.signal.sendAudioChunk(wav, 'self')
      if (wavOutros !== null) window.fala.signal.sendAudioChunk(wavOutros, 'others')
    } else {
      window.fala.signal.sendAudio(wav)
    }
  }

  useEffect(() => {
    const cancelar = window.fala.signal.onCommand((command) => {
      switch (command.type) {
        case 'start':
          modo.current = command.mode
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

        case 'paused':
          // A pausa SOLTA o microfone. Manter a captação aberta acenderia o
          // indicador do Windows durante uma pausa que pode durar meia hora — e
          // acumularia 64 kB por segundo de áudio que ninguém vai usar.
          //
          // O recorte parcial vai junto: são segundos de fala de verdade, e
          // descartá-los abriria um buraco no texto da reunião.
          pararEEnviar()
          setPhase('paused')
          return

        case 'resumed':
          setPhase('recording')
          void gravar()
          return

        case 'close':
          soltar()
          setPhase('idle')
          setText(undefined)
          setPasted(undefined)
          setReason(undefined)
          return

        default:
          // EXAUSTIVIDADE. Um comando novo no contrato que ninguém tratasse aqui
          // seria ignorado em silêncio — o `switch` compila sem reclamar porque
          // todo caso dá `return`. Esta linha faz o TypeScript recusar a
          // compilação até o caso existir.
          verificarExaustividade(command)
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
        undo: () => window.fala.signal.undo(),
        resume: () => { void window.fala.sessions.resumeMeeting() }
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
