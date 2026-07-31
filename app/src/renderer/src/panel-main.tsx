import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Panel } from './components/panel'
import './styles/tokens.css'

// A janela de Preferências. Não tem estado próprio nenhum: tudo que ela mostra
// vem do main por IPC, e o `Panel` já cuida de carregar.

const raiz = document.getElementById('root')
if (raiz === null) throw new Error('o elemento #root não existe em panel.html')

createRoot(raiz).render(
  <StrictMode>
    <Panel />
  </StrictMode>
)
