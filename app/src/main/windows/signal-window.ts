import { BrowserWindow, screen } from 'electron'
import {
  SIGNAL_SIZE,
  SIGNAL_TALL_SIZE,
  SIGNAL_WINDOW_OPTIONS,
  signalPosition,
  webPreferences,
  type WindowGeometry
} from './window-options'
import { SIGNAL_COMMAND_CHANNEL, type SignalCommand } from '../../shared/ipc-contract'

// Janela do sinal de gravação.
//
// FINA DE PROPÓSITO. Toda decisão está em `window-options.ts`, como dado
// testável — aqui só se chama o Electron. As quatro escolhas que quebram sem
// dar erro nenhum (transparência, cantos, foco, fundo) têm teste lá.

export interface SignalWindow {
  send(command: SignalCommand): void
  showAt(display?: Electron.Display): void
  hide(): void
  /** O estado "não pôde colar" precisa de mais altura para o texto. */
  resize(tall: boolean): void
  destroy(): void
  isVisible(): boolean
}

export interface SignalWindowConfig {
  readonly preloadPath: string
  readonly url: string
}

export function createSignalWindow(config: SignalWindowConfig): SignalWindow {
  const window = new BrowserWindow({
    ...SIGNAL_WINDOW_OPTIONS,
    webPreferences: webPreferences(config.preloadPath)
  })

  // Fica acima inclusive de janelas em tela cheia. Sem isto, ditar dentro de um
  // aplicativo maximizado esconde o sinal, e a pessoa não vê que está gravando.
  window.setAlwaysOnTop(true, 'screen-saver')
  window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })

  void window.loadURL(config.url)

  function place(size: WindowGeometry, display?: Electron.Display): void {
    const target = display ?? screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    const { x, y } = signalPosition(target.workArea, size)
    window.setBounds({ x, y, width: size.width, height: size.height })
  }

  return {
    send: (command) => {
      if (!window.isDestroyed()) window.webContents.send(SIGNAL_COMMAND_CHANNEL, command)
    },

    showAt: (display) => {
      if (window.isDestroyed()) return
      place(SIGNAL_SIZE, display)
      // `showInactive` e NÃO `show`: mostrar ativando roubaria o foco do
      // aplicativo onde a pessoa está ditando, que é justamente o que a janela
      // não-focável existe para evitar.
      window.showInactive()
    },

    hide: () => {
      if (!window.isDestroyed()) window.hide()
    },

    resize: (tall) => {
      if (!window.isDestroyed()) place(tall ? SIGNAL_TALL_SIZE : SIGNAL_SIZE)
    },

    destroy: () => {
      if (!window.isDestroyed()) window.destroy()
    },

    isVisible: () => !window.isDestroyed() && window.isVisible()
  }
}
