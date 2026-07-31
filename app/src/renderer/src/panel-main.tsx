import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Panel } from './components/panel'
import { Setup } from './components/setup'
import type { SetupStatus } from '../../shared/ipc-contract'
import './styles/tokens.css'

// A janela de Preferências mostra DUAS coisas conforme o estado do app: a tela
// de primeira execução, ou o painel normal.
//
// POR QUE NÃO UMA TERCEIRA JANELA
//
// Seria mais arrumado no papel e pior na prática: outra entrada no build, outro
// HTML, outro ciclo de vida — e, na hora que o download acabasse, a pessoa veria
// uma janela fechar e outra abrir no lugar. Trocar o conteúdo da mesma janela é
// o que ela espera.

function Shell(): JSX.Element | null {
  // `null` = ainda não sabemos. Mostrar o painel enquanto pergunta faria a tela
  // de setup aparecer por cima meio segundo depois, num salto.
  const [status, setStatus] = useState<SetupStatus | null>(null)

  useEffect(() => {
    let vivo = true
    void window.fala.setup.status().then((inicial) => {
      if (vivo) setStatus(inicial)
    })

    // A inscrição é feita ANTES de a resposta chegar, de propósito: entre a
    // pergunta e a resposta o download pode mudar de fase, e um aviso perdido
    // aí deixaria a barra congelada até o próximo.
    const cancelar = window.fala.setup.onStatus(setStatus)
    return () => { vivo = false; cancelar() }
  }, [])

  if (status === null) return null
  if (status.phase === 'ready') return <Panel />

  return (
    <Setup
      status={status}
      onStart={() => { void window.fala.setup.start() }}
      onCancel={() => { void window.fala.setup.cancel() }}
    />
  )
}

const raiz = document.getElementById('root')
if (raiz === null) throw new Error('o elemento #root não existe em panel.html')

createRoot(raiz).render(
  <StrictMode>
    <Shell />
  </StrictMode>
)
