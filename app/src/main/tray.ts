import { Menu, Tray, nativeImage } from 'electron'

// Ícone da bandeja.
//
// É a única presença permanente do Fala.AI na tela — a janela do sinal aparece e
// some, e as Preferências ficam fechadas quase o tempo todo. Se o ícone some ou
// não responde, a pessoa não tem por onde chegar no app.

export interface TrayHandlers {
  onOpenPreferences(): void
  /** Começa a reunião, ou encerra a que está em curso. */
  onToggleMeeting(): void
  onQuit(): void
}

export interface TrayController {
  /** Reflete se os atalhos estão funcionando. */
  setHealthy(healthy: boolean): void
  /** Troca o rótulo entre começar e encerrar. */
  setMeetingRunning(running: boolean): void
  destroy(): void
}

export function createTray(iconPath: string, handlers: TrayHandlers): TrayController {
  const icon = nativeImage.createFromPath(iconPath)
  const tray = new Tray(icon)

  // Guardados em variável porque o menu é reconstruído INTEIRO a cada mudança: o
  // Electron não permite alterar um item já montado, e remontar sem lembrar do
  // outro estado apagaria o aviso de atalho quebrado ao começar uma reunião.
  let saudavel = true
  let emReuniao = false

  function render(): void {
    tray.setToolTip(
      emReuniao
        ? 'Fala.AI — gravando reunião'
        : saudavel ? 'Fala.AI' : 'Fala.AI — os atalhos pararam'
    )

    tray.setContextMenu(Menu.buildFromTemplate([
      // O estado ruim aparece no MENU, não só na dica de ferramenta: ninguém
      // passa o mouse por cima de um ícone para conferir se está tudo bem.
      ...(saudavel
        ? []
        : [
            { label: 'Os atalhos pararam de funcionar', enabled: false },
            { label: 'Feche e abra o Fala.AI para retomar', enabled: false },
            { type: 'separator' as const }
          ]),

      // A reunião começa AQUI e não por atalho global: é um gesto deliberado,
      // ninguém abre uma reunião no meio de uma frase. Um atalho a mais só
      // somaria uma combinação para conflitar com outro programa.
      ...(emReuniao
        ? [
            { label: 'Gravando reunião…', enabled: false },
            { label: 'Encerrar reunião', click: () => handlers.onToggleMeeting() }
          ]
        : [{ label: 'Gravar uma reunião', click: () => handlers.onToggleMeeting() }]),

      { type: 'separator' as const },
      { label: 'Preferências…', click: () => handlers.onOpenPreferences() },
      { type: 'separator' as const },
      { label: 'Sair', click: () => handlers.onQuit() }
    ]))
  }

  render()

  // Clique esquerdo abre as Preferências. No Windows o padrão do Electron é só o
  // menu de contexto no botão direito, e clicar com o esquerdo não faz nada —
  // que é exatamente o que a pessoa tenta primeiro.
  tray.on('click', () => handlers.onOpenPreferences())

  return {
    setHealthy: (healthy) => { saudavel = healthy; render() },
    setMeetingRunning: (running) => { emReuniao = running; render() },
    destroy: () => tray.destroy()
  }
}
