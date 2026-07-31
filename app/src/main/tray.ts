import { Menu, Tray, nativeImage } from 'electron'

// Ícone da bandeja.
//
// É a única presença permanente do Fala.AI na tela — a janela do sinal aparece e
// some, e as Preferências ficam fechadas quase o tempo todo. Se o ícone some ou
// não responde, a pessoa não tem por onde chegar no app.

export interface TrayHandlers {
  onOpenPreferences(): void
  onQuit(): void
}

export interface TrayController {
  /** Reflete se os atalhos estão funcionando. */
  setHealthy(healthy: boolean): void
  destroy(): void
}

export function createTray(iconPath: string, handlers: TrayHandlers): TrayController {
  const icon = nativeImage.createFromPath(iconPath)
  const tray = new Tray(icon)

  function render(healthy: boolean): void {
    tray.setToolTip(healthy ? 'Fala.AI' : 'Fala.AI — os atalhos pararam')
    tray.setContextMenu(Menu.buildFromTemplate([
      // O estado ruim aparece no MENU, não só na dica de ferramenta: ninguém
      // passa o mouse por cima de um ícone para conferir se está tudo bem.
      ...(healthy
        ? []
        : [
            { label: 'Os atalhos pararam de funcionar', enabled: false },
            { label: 'Feche e abra o Fala.AI para retomar', enabled: false },
            { type: 'separator' as const }
          ]),
      { label: 'Preferências…', click: () => handlers.onOpenPreferences() },
      { type: 'separator' as const },
      { label: 'Sair', click: () => handlers.onQuit() }
    ]))
  }

  render(true)

  // Clique esquerdo abre as Preferências. No Windows o padrão do Electron é só o
  // menu de contexto no botão direito, e clicar com o esquerdo não faz nada —
  // que é exatamente o que a pessoa tenta primeiro.
  tray.on('click', () => handlers.onOpenPreferences())

  return {
    setHealthy: (healthy) => render(healthy),
    destroy: () => tray.destroy()
  }
}
