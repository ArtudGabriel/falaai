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
  /**
   * Empurra um evento para a tela, se ela estiver aberta.
   *
   * Silencioso quando não está: o progresso do download continua no main mesmo
   * com a janela fechada, e é justamente por isso que a tela pergunta o estado
   * ao abrir em vez de depender só do que foi empurrado.
   */
  send(channel: string, payload: unknown): void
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

    isOpen: () => window !== null && !window.isDestroyed(),

    send: (channel, payload) => {
      if (window === null || window.isDestroyed()) return
      // `isLoading` importa: entre `loadURL` e a primeira pintura o renderer
      // ainda não assinou nada, e um `send` aqui some sem deixar rastro.
      if (window.webContents.isLoading()) return
      window.webContents.send(channel, payload)
    }
  }
}
