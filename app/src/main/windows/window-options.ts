// Configuração das janelas, como DADO puro.
//
// POR QUE ISTO É UM ARQUIVO SEPARADO E SEM `electron`
//
// As opções da janela do sinal carregam quatro decisões que custaram caro para
// descobrir e que não dão erro nenhum quando quebram — a janela só passa a se
// comportar errado. Mantendo-as como dado, elas podem ser testadas; dentro de um
// `new BrowserWindow(...)` só um humano rodando o app perceberia a regressão.

export interface WindowGeometry {
  readonly width: number
  readonly height: number
}

/** Tamanho da janela do sinal. Fixo: o desenho conta com ele. */
export const SIGNAL_SIZE: WindowGeometry = { width: 214, height: 40 }

/** Tamanho que a janela do sinal assume no único estado alto (não pôde colar). */
export const SIGNAL_TALL_SIZE: WindowGeometry = { width: 214, height: 96 }

export const PANEL_SIZE: WindowGeometry = { width: 880, height: 640 }
export const PANEL_MIN_SIZE: WindowGeometry = { width: 720, height: 520 }

export interface SignalWindowOptions {
  readonly width: number
  readonly height: number
  readonly frame: false
  readonly transparent: true
  /** Windows 11 desenha um fundo opaco atrás de janela sem moldura sem isto. */
  readonly backgroundColor: '#00000000'
  /** Windows 11 arredonda e pinta o canto; com transparência isso vira artefato. */
  readonly roundedCorners: false
  readonly resizable: false
  readonly movable: false
  readonly minimizable: false
  readonly maximizable: false
  readonly skipTaskbar: true
  readonly alwaysOnTop: true
  /**
   * O CAMPO MAIS IMPORTANTE DESTE ARQUIVO.
   *
   * A janela não pode roubar o foco: se roubar, o aplicativo onde a pessoa está
   * ditando perde o cursor no meio da frase e o texto não tem onde ser colado.
   *
   * O efeito colateral é o `WS_EX_NOACTIVATE` no Windows, que faz o Chromium
   * responder `MA_NOACTIVATEANDEAT` ao `WM_MOUSEACTIVATE` e DESCARTAR o
   * mouse-down. Por isso os botões do sinal reagem a `onMouseUp` — ver o
   * comentário em `signal.tsx`.
   */
  readonly focusable: false
  readonly show: false
}

export const SIGNAL_WINDOW_OPTIONS: SignalWindowOptions = {
  width: SIGNAL_SIZE.width,
  height: SIGNAL_SIZE.height,
  frame: false,
  transparent: true,
  backgroundColor: '#00000000',
  roundedCorners: false,
  resizable: false,
  movable: false,
  minimizable: false,
  maximizable: false,
  skipTaskbar: true,
  alwaysOnTop: true,
  focusable: false,
  show: false
}

export interface PanelWindowOptions {
  readonly width: number
  readonly height: number
  readonly minWidth: number
  readonly minHeight: number
  /** Moldura NATIVA: minimizar/fechar corretos, sem uma linha de código nossa. */
  readonly frame: true
  readonly show: false
  readonly autoHideMenuBar: true
}

export const PANEL_WINDOW_OPTIONS: PanelWindowOptions = {
  width: PANEL_SIZE.width,
  height: PANEL_SIZE.height,
  minWidth: PANEL_MIN_SIZE.width,
  minHeight: PANEL_MIN_SIZE.height,
  frame: true,
  show: false,
  autoHideMenuBar: true
}

/**
 * `webPreferences` das duas janelas.
 *
 * `contextIsolation` ligado e `nodeIntegration` desligado é o que faz o
 * `contextBridge` ser a ÚNICA porta entre os processos. Com integração de Node no
 * renderer, qualquer script carregado ali teria acesso a `fs` e ao banco —
 * inclusive um conteúdo injetado por um bug de escape numa transcrição.
 */
export interface SecureWebPreferences {
  readonly contextIsolation: true
  readonly nodeIntegration: false
  readonly sandbox: false
  readonly preload: string
}

export function webPreferences(preloadPath: string): SecureWebPreferences {
  return {
    contextIsolation: true,
    nodeIntegration: false,
    // `sandbox: false` porque o preload precisa de `require` para o bridge; a
    // barreira que importa é o contextIsolation.
    sandbox: false,
    preload: preloadPath
  }
}

/**
 * Onde a janela do sinal aparece.
 *
 * Centralizada na horizontal, acima da barra de tarefas. Usa a área DE TRABALHO
 * e não a resolução da tela: com a barra na lateral ou com escala diferente de
 * 100%, o cálculo pela resolução coloca a janela parcialmente fora da vista.
 */
export function signalPosition(
  workArea: { x: number; y: number; width: number; height: number },
  size: WindowGeometry = SIGNAL_SIZE,
  bottomMargin = 96
): { x: number; y: number } {
  return {
    x: Math.round(workArea.x + (workArea.width - size.width) / 2),
    y: Math.round(workArea.y + workArea.height - size.height - bottomMargin)
  }
}
