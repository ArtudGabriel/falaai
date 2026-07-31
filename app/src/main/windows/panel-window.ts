import { BrowserWindow } from 'electron'
import { PANEL_WINDOW_OPTIONS, webPreferences } from './window-options'

// Janela de Preferências.
//
// Uma só, reaproveitada. Abrir a segunda instância é o caso comum — a pessoa
// clica no ícone da bandeja de novo — e criar outra janela deixaria duas cópias
// da mesma tela com estados diferentes.

export interface PanelWindow {
  open(): void
  close(): void
  isOpen(): boolean
}

export interface PanelWindowConfig {
  readonly preloadPath: string
  readonly url: string
}

export function createPanelWindowController(config: PanelWindowConfig): PanelWindow {
  let window: BrowserWindow | null = null

  function build(): BrowserWindow {
    const created = new BrowserWindow({
      ...PANEL_WINDOW_OPTIONS,
      webPreferences: webPreferences(config.preloadPath)
    })

    // Mostrar só quando a primeira pintura estiver pronta: exibir antes disso
    // pisca um retângulo branco antes do tema escuro aparecer.
    created.once('ready-to-show', () => created.show())

    // Fechar apenas ESCONDE seria tentador para reabrir rápido, mas manteria a
    // tela viva consumindo memória e com dados velhos. Destruir e recriar é mais
    // honesto: a próxima abertura mostra o estado atual.
    created.on('closed', () => { window = null })

    void created.loadURL(config.url)
    return created
  }

  return {
    open: () => {
      if (window !== null && !window.isDestroyed()) {
        // Já existe: traz para frente em vez de abrir outra. `restore` é
        // necessário porque uma janela minimizada não responde a `focus`.
        if (window.isMinimized()) window.restore()
        window.focus()
        return
      }
      window = build()
    },

    close: () => {
      if (window !== null && !window.isDestroyed()) window.close()
    },

    isOpen: () => window !== null && !window.isDestroyed()
  }
}
