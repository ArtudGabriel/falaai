import { describe, expect, it } from 'vitest'
import { createPaster, CLIPBOARD_RESTORE_DELAY_MS, type PasteDeps } from '../../src/platform/paste'

interface Ajustes {
  clipboardInicial?: string
  codigoDoHelper?: number
  helperExplode?: boolean
  escritaExplode?: boolean
  leituraExplode?: boolean
}

function montar(ajustes: Ajustes = {}) {
  let clipboard = ajustes.clipboardInicial ?? ''
  const agendados: Array<{ fn: () => void; ms: number }> = []
  const chamadas: string[][] = []

  const deps: PasteDeps = {
    readClipboard: () => {
      if (ajustes.leituraExplode === true) throw new Error('clipboard ocupado')
      return clipboard
    },
    writeClipboard: (text) => {
      if (ajustes.escritaExplode === true) throw new Error('clipboard travado')
      clipboard = text
    },
    runHelper: async (args) => {
      chamadas.push([...args])
      if (ajustes.helperExplode === true) throw new Error('ENOENT')
      return ajustes.codigoDoHelper ?? 0
    },
    schedule: (fn, ms) => agendados.push({ fn, ms })
  }

  return {
    paste: createPaster(deps),
    chamadas,
    agendados,
    clipboard: () => clipboard,
    definirClipboard: (v: string) => { clipboard = v },
    dispararAgendados: () => { for (const t of agendados.splice(0)) t.fn() }
  }
}

describe('caminho feliz', () => {
  it('põe o texto no clipboard e manda o helper colar', async () => {
    const c = montar()
    expect(await c.paste('bom dia')).toBe(true)
    expect(c.chamadas).toEqual([['paste']])
  })

  it('texto vazio não faz nada e não é falha', async () => {
    const c = montar()
    expect(await c.paste('')).toBe(true)
    expect(c.chamadas).toEqual([])
  })
})

describe('a área de transferência do usuário é devolvida', () => {
  it('restaura o conteúdo anterior depois do intervalo', async () => {
    const c = montar({ clipboardInicial: 'algo importante do usuário' })
    await c.paste('bom dia')

    // Ainda não: restaurar na hora faria a colagem pegar o conteúdo ANTIGO,
    // porque o SendInput retorna antes de o destino processar a tecla.
    expect(c.clipboard()).toBe('bom dia')

    c.dispararAgendados()
    expect(c.clipboard()).toBe('algo importante do usuário')
  })

  it('o intervalo é o declarado', async () => {
    const c = montar({ clipboardInicial: 'x' })
    await c.paste('y')
    expect(c.agendados[0]?.ms).toBe(CLIPBOARD_RESTORE_DELAY_MS)
  })

  it('NÃO restaura se a pessoa copiou outra coisa nesse meio-tempo', async () => {
    // Sobrescrever o que ela acabou de copiar seria pior que não restaurar.
    const c = montar({ clipboardInicial: 'antigo' })
    await c.paste('ditado')

    c.definirClipboard('a pessoa copiou isto agora')
    c.dispararAgendados()

    expect(c.clipboard()).toBe('a pessoa copiou isto agora')
  })

  it('clipboard vazio antes não vira restauração de vazio', async () => {
    const c = montar({ clipboardInicial: '' })
    await c.paste('ditado')
    c.dispararAgendados()
    expect(c.clipboard()).toBe('ditado')
  })
})

describe('quando a colagem não acontece', () => {
  it('helper com saída != 0 devolve false', async () => {
    // Quase sempre UIPI: processo sem elevação não envia entrada para janela
    // elevada.
    const c = montar({ codigoDoHelper: 1 })
    expect(await c.paste('bom dia')).toBe(false)
  })

  it('helper ausente devolve false em vez de explodir', async () => {
    const c = montar({ helperExplode: true })
    expect(await c.paste('bom dia')).toBe(false)
  })

  it('o texto FICA no clipboard quando a colagem falha', async () => {
    // É a única cópia do que a pessoa acabou de ditar. Restaurar o conteúdo
    // antigo aqui a tiraria dela.
    const c = montar({ clipboardInicial: 'antigo', codigoDoHelper: 1 })
    await c.paste('o ditado')

    expect(c.clipboard()).toBe('o ditado')
    expect(c.agendados).toHaveLength(0)
  })

  it('clipboard que recusa escrita devolve false sem chamar o helper', async () => {
    const c = montar({ escritaExplode: true })
    expect(await c.paste('bom dia')).toBe(false)
    expect(c.chamadas).toEqual([])
  })

  it('leitura do clipboard que falha não impede a colagem', async () => {
    // Não conseguir LER o conteúdo anterior só significa que não há o que
    // restaurar — não é motivo para não colar.
    const c = montar({ leituraExplode: true })
    expect(await c.paste('bom dia')).toBe(true)
  })
})
