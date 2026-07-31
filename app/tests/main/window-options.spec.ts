import { describe, expect, it } from 'vitest'
import {
  PANEL_WINDOW_OPTIONS,
  SIGNAL_SIZE,
  SIGNAL_WINDOW_OPTIONS,
  signalPosition,
  webPreferences
} from '../../src/main/windows/window-options'

// Estas quatro decisões não dão erro nenhum quando quebram — a janela só passa a
// se comportar errado, e só um humano rodando o app perceberia. Por isso elas
// vivem como dado testável em vez de argumento literal de `new BrowserWindow`.

describe('janela do sinal — o que não pode mudar', () => {
  it('NÃO é focável: roubar foco tira o cursor do campo de destino', () => {
    // Se ela ganhar foco, o app onde a pessoa dita perde o cursor no meio da
    // frase e o texto não tem onde ser colado.
    expect(SIGNAL_WINDOW_OPTIONS.focusable).toBe(false)
  })

  it('é transparente E com fundo #00000000', () => {
    // O Windows 11 desenha um fundo opaco atrás de janela sem moldura quando o
    // backgroundColor não é explicitamente transparente.
    expect(SIGNAL_WINDOW_OPTIONS.transparent).toBe(true)
    expect(SIGNAL_WINDOW_OPTIONS.backgroundColor).toBe('#00000000')
  })

  it('sem cantos arredondados do sistema', () => {
    // O Windows 11 arredonda e pinta o canto; com transparência isso vira
    // artefato visível em volta do desenho.
    expect(SIGNAL_WINDOW_OPTIONS.roundedCorners).toBe(false)
  })

  it('sem moldura e fora da barra de tarefas', () => {
    expect(SIGNAL_WINDOW_OPTIONS.frame).toBe(false)
    expect(SIGNAL_WINDOW_OPTIONS.skipTaskbar).toBe(true)
  })

  it('sempre por cima — é a razão de ela existir', () => {
    expect(SIGNAL_WINDOW_OPTIONS.alwaysOnTop).toBe(true)
  })

  it('nasce escondida: aparecer antes de desenhar pisca na tela', () => {
    expect(SIGNAL_WINDOW_OPTIONS.show).toBe(false)
  })

  it('tem o tamanho que o desenho assume', () => {
    expect(SIGNAL_WINDOW_OPTIONS.width).toBe(SIGNAL_SIZE.width)
    expect(SIGNAL_WINDOW_OPTIONS.height).toBe(SIGNAL_SIZE.height)
  })
})

describe('janela de Preferências', () => {
  it('usa moldura NATIVA', () => {
    // O app já tem uma superfície que quebra convenção. A de configurações não é
    // lugar para isso: moldura nativa dá minimizar/fechar corretos de graça.
    expect(PANEL_WINDOW_OPTIONS.frame).toBe(true)
  })

  it('tem tamanho mínimo — o layout de duas colunas quebra abaixo dele', () => {
    expect(PANEL_WINDOW_OPTIONS.minWidth).toBeLessThan(PANEL_WINDOW_OPTIONS.width)
    expect(PANEL_WINDOW_OPTIONS.minWidth).toBeGreaterThanOrEqual(720)
  })
})

describe('webPreferences — a barreira entre os processos', () => {
  const prefs = webPreferences('/caminho/preload.js')

  it('contextIsolation ligado e nodeIntegration desligado', () => {
    // Com integração de Node no renderer, qualquer script carregado ali teria
    // acesso a `fs` e ao banco — inclusive conteúdo injetado por um bug de
    // escape numa transcrição.
    expect(prefs.contextIsolation).toBe(true)
    expect(prefs.nodeIntegration).toBe(false)
  })

  it('aponta para o preload informado', () => {
    expect(prefs.preload).toBe('/caminho/preload.js')
  })
})

describe('posição do sinal', () => {
  const area = { x: 0, y: 0, width: 1920, height: 1040 }

  it('centraliza na horizontal', () => {
    const { x } = signalPosition(area)
    expect(x).toBe(Math.round((1920 - SIGNAL_SIZE.width) / 2))
  })

  it('fica acima da borda inferior da área de trabalho', () => {
    const { y } = signalPosition(area)
    expect(y).toBeLessThan(area.height - SIGNAL_SIZE.height)
    expect(y).toBeGreaterThan(0)
  })

  it('usa a ÁREA DE TRABALHO, não a resolução da tela', () => {
    // Com a barra de tarefas na lateral, a área de trabalho começa deslocada.
    // Calcular pela resolução colocaria a janela parcialmente fora da vista.
    const comBarraNaEsquerda = { x: 80, y: 0, width: 1840, height: 1080 }
    const { x } = signalPosition(comBarraNaEsquerda)
    expect(x).toBeGreaterThanOrEqual(80)
  })

  it('monitor pequeno não empurra a janela para fora', () => {
    const pequeno = { x: 0, y: 0, width: 1280, height: 720 }
    const { x, y } = signalPosition(pequeno)
    expect(x).toBeGreaterThanOrEqual(0)
    expect(y).toBeGreaterThanOrEqual(0)
    expect(x + SIGNAL_SIZE.width).toBeLessThanOrEqual(pequeno.width)
  })
})
