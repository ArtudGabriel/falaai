import { describe, expect, it, vi } from 'vitest'
import { superviseProcess, type ChildLike } from '../../src/platform/process-supervisor'

/** Dublê de ChildProcess. Precisa emitir de verdade: é o que está sob teste. */
function filhoFalso() {
  const handlers: Record<string, Array<(...args: never[]) => void>> = {}
  const stdoutHandlers: Array<(chunk: unknown) => void> = []
  const escritos: string[] = []
  let morto = false

  const child: ChildLike = {
    stdout: { on: (_e, handler) => { stdoutHandlers.push(handler) } },
    stdin: {
      write: (data) => {
        if (morto) throw new Error('processo morto')
        escritos.push(data)
      }
    },
    on: (event, handler) => {
      handlers[event] = handlers[event] ?? []
      handlers[event].push(handler as (...args: never[]) => void)
    },
    kill: () => { morto = true }
  }

  return {
    child,
    escritos,
    estaMorto: () => morto,
    emitirLinha: (texto: string) => { for (const h of stdoutHandlers) h(texto) },
    sair: (code: number | null = 1) => {
      for (const h of handlers['exit'] ?? []) (h as (c: number | null, s: string | null) => void)(code, null)
    },
    falhar: (mensagem: string) => {
      for (const h of handlers['error'] ?? []) (h as (e: Error) => void)(new Error(mensagem))
    }
  }
}

/** Agendador controlado: o backoff é a regra, e esperar 4s de verdade é inútil. */
function agendador() {
  let fila: Array<{ fn: () => void; ms: number }> = []
  return {
    schedule: (fn: () => void, ms: number) => { fila.push({ fn, ms }) },
    esperas: () => fila.map((t) => t.ms),
    disparar: () => { const q = fila; fila = []; for (const t of q) t.fn() }
  }
}

function montar(eventos: Parameters<typeof superviseProcess>[0] extends infer T ? Partial<T> : never = {}) {
  const filhos: ReturnType<typeof filhoFalso>[] = []
  const relogio = agendador()
  let tempo = 0

  const spawn = vi.fn(() => {
    const f = filhoFalso()
    filhos.push(f)
    return f.child
  })

  const supervisor = superviseProcess({
    spawn,
    schedule: relogio.schedule,
    now: () => tempo,
    ...eventos
  })

  return {
    supervisor,
    spawn,
    filhos,
    relogio,
    ultimo: () => filhos[filhos.length - 1]!,
    avancar: (ms: number) => { tempo += ms }
  }
}

describe('ciclo básico', () => {
  it('sobe o processo na criação', () => {
    const c = montar()
    expect(c.spawn).toHaveBeenCalledOnce()
    expect(c.supervisor.alive()).toBe(true)
  })

  it('avisa quando sobe, com o número da tentativa', () => {
    const onUp = vi.fn()
    const c = montar({ onUp })
    expect(onUp).toHaveBeenCalledWith(0)

    c.ultimo().sair()
    c.relogio.disparar()
    expect(onUp).toHaveBeenLastCalledWith(1)
  })

  it('reinicia quando morre', () => {
    const c = montar()
    c.ultimo().sair()
    expect(c.supervisor.alive()).toBe(false)

    c.relogio.disparar()
    expect(c.spawn).toHaveBeenCalledTimes(2)
    expect(c.supervisor.alive()).toBe(true)
  })
})

describe('backoff', () => {
  it('espera mais a cada queda seguida', () => {
    const c = montar()
    const esperas: Array<number | undefined> = []
    for (let i = 0; i < 5; i++) {
      c.ultimo().sair()
      esperas.push(c.relogio.esperas()[0])
      c.relogio.disparar()
    }
    expect(esperas).toEqual([250, 500, 1000, 2000, 4000])
  })

  it('desiste depois de esgotar e AVISA', () => {
    const onGaveUp = vi.fn()
    const c = montar({ onGaveUp })
    for (let i = 0; i < 5; i++) { c.ultimo().sair(); c.relogio.disparar() }
    expect(onGaveUp).not.toHaveBeenCalled()

    c.ultimo().sair()
    expect(onGaveUp).toHaveBeenCalledOnce()
    expect(onGaveUp.mock.calls[0]?.[1]).toBe(5)
    // Silêncio é o que estamos consertando: nada de reiniciar para sempre calado.
    expect(c.relogio.esperas()).toEqual([])
  })

  it('processo estável zera o contador', () => {
    const c = montar()
    c.ultimo().sair()
    c.relogio.disparar()
    expect(c.supervisor.attempts()).toBe(1)

    c.avancar(30_000)
    c.ultimo().sair()
    expect(c.relogio.esperas()[0]).toBe(250)
    expect(c.supervisor.attempts()).toBe(1)
  })
})

describe('as duas mortes chegam pelo mesmo caminho', () => {
  it("'error' não derruba o processo principal", () => {
    // Sem ouvinte, um 'error' de child_process é exceção não tratada.
    const c = montar()
    expect(() => c.ultimo().falhar('ENOENT')).not.toThrow()
  })

  it("'error' e 'exit' da MESMA morte gastam UMA tentativa", () => {
    const c = montar()
    const f = c.ultimo()
    f.falhar('ENOENT')
    f.sair(null)
    expect(c.relogio.esperas()).toHaveLength(1)
    expect(c.supervisor.attempts()).toBe(1)
  })

  it('o motivo distingue não-executou de morreu-depois', () => {
    const onDown = vi.fn()
    const a = montar({ onDown })
    a.ultimo().falhar('ENOENT')
    expect(onDown.mock.calls[0]?.[0]).toContain('não consegui executar')

    const b = montar({ onDown })
    b.ultimo().sair(3)
    expect(onDown.mock.calls.at(-1)?.[0]).toContain('código 3')
  })
})

describe('linhas do stdout', () => {
  it('entrega linha completa, não pedaço', () => {
    const onLine = vi.fn()
    const c = montar({ onLine })
    c.ultimo().emitirLinha('{"event":"rea')
    expect(onLine).not.toHaveBeenCalled()

    c.ultimo().emitirLinha('dy"}\n')
    expect(onLine).toHaveBeenCalledWith('{"event":"ready"}')
  })

  it('várias linhas num chunk só saem separadas', () => {
    const onLine = vi.fn()
    const c = montar({ onLine })
    c.ultimo().emitirLinha('um\ndois\ntres\n')
    expect(onLine.mock.calls.map((call) => call[0])).toEqual(['um', 'dois', 'tres'])
  })

  it('linha vazia é descartada', () => {
    const onLine = vi.fn()
    const c = montar({ onLine })
    c.ultimo().emitirLinha('\n\n  \n')
    expect(onLine).not.toHaveBeenCalled()
  })

  it('o processo reiniciado continua entregando', () => {
    const onLine = vi.fn()
    const c = montar({ onLine })
    c.ultimo().sair()
    c.relogio.disparar()
    c.ultimo().emitirLinha('depois do reinício\n')
    expect(onLine).toHaveBeenCalledWith('depois do reinício')
  })
})

describe('stop e write', () => {
  it('stop encerra de vez e NÃO reinicia', () => {
    const c = montar()
    c.supervisor.stop()
    expect(c.supervisor.alive()).toBe(false)
    expect(c.ultimo().estaMorto()).toBe(true)

    c.ultimo().sair()
    c.relogio.disparar()
    expect(c.spawn).toHaveBeenCalledOnce()
  })

  it('write chega no processo atual', () => {
    const c = montar()
    c.supervisor.write('state on\n')
    expect(c.ultimo().escritos).toEqual(['state on\n'])
  })

  it('write em processo morto não lança', () => {
    const c = montar()
    c.ultimo().sair()
    expect(() => c.supervisor.write('nada')).not.toThrow()
  })

  it('stop durante o backoff cancela o reinício', () => {
    const c = montar()
    c.ultimo().sair()
    c.supervisor.stop()
    c.relogio.disparar()
    expect(c.spawn).toHaveBeenCalledOnce()
  })
})
