import { describe, expect, it } from 'vitest'
import {
  BACKOFF_MS,
  createWhisperLifecycle,
  HEALTH_INTERVAL_MS,
  type WhisperState
} from '../../src/main/whisper-lifecycle'
import type { WhisperDeps, WhisperOptions } from '../../src/platform/whisper-server'

const OPCOES: WhisperOptions = { modelPath: 'C:/modelo.bin', bootTimeoutMs: 1000 }

interface Ajustes {
  temBackend?: boolean
  modeloPronto?: boolean
  /** Quais backends existem no disco. */
  binariosExistentes?: string[]
  /** Quantas subidas falham antes de a primeira funcionar. */
  falhasAteSubir?: number
  portaLivre?: boolean
}

function montar(ajustes: Ajustes = {}) {
  const estados: WhisperState[] = []
  const agendados: Array<{ fn: () => void; ms: number }> = []
  const mortos: string[] = []
  let subidas = 0
  let respondendo = true
  let relogio = 0

  const existentes = ajustes.binariosExistentes ?? ['vulkan', 'blas', 'cpu']

  const whisper: WhisperDeps = {
    binaryFor: (backend) => `C:/whisper/${backend}/whisper-server.exe`,
    exists: (caminho) => existentes.some((b) => caminho.includes(`/${b}/`)),
    modelReadable: () => ajustes.modeloPronto ?? true,
    portFree: async () => ajustes.portaLivre ?? true,
    spawn: (binario) => {
      subidas += 1
      const falha = subidas <= (ajustes.falhasAteSubir ?? 0)
      return {
        kill: () => mortos.push(binario),
        // `exitCode` não-nulo faz o laço de boot desistir deste backend na hora.
        exitCode: falha ? 1 : null
      }
    },
    ping: async () => respondendo && subidas > (ajustes.falhasAteSubir ?? 0),
    sleep: async () => { relogio += 100 },
    now: () => (relogio += 10)
  }

  const ciclo = createWhisperLifecycle({
    whisper,
    options: () => OPCOES,
    modelReady: () => ajustes.modeloPronto ?? true,
    hasBackend: () => ajustes.temBackend ?? true,
    onState: (estado) => estados.push(estado),
    schedule: (fn, ms) => {
      const item = { fn, ms }
      agendados.push(item)
      return () => {
        const i = agendados.indexOf(item)
        if (i >= 0) agendados.splice(i, 1)
      }
    }
  })

  return {
    ciclo,
    estados,
    agendados,
    mortos,
    subidas: () => subidas,
    tipos: () => estados.map((e) => e.kind),
    pararDeResponder: () => { respondendo = false },
    voltarAResponder: () => { respondendo = true },
    dispararAgendado: async () => {
      const item = agendados.shift()
      item?.fn()
      // Os agendamentos disparam trabalho assíncrono; deixar o laço girar.
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    }
  }
}

describe('subida', () => {
  it('vai de starting a running', async () => {
    const c = montar()
    await c.ciclo.start()

    expect(c.tipos()).toEqual(['starting', 'running'])
    expect(c.ciclo.state()).toMatchObject({ kind: 'running', port: 8971 })
  })

  it('escolhe o primeiro backend que existe no disco', async () => {
    // A ordem é vulkan → blas → cpu. Sem vulkan instalado, blas é o primeiro.
    const c = montar({ binariosExistentes: ['blas', 'cpu'] })
    await c.ciclo.start()

    expect(c.ciclo.state()).toMatchObject({ kind: 'running', backend: 'blas' })
  })

  it('cai para o próximo quando o preferido morre ao subir', async () => {
    const c = montar({ binariosExistentes: ['blas', 'cpu'], falhasAteSubir: 1 })
    await c.ciclo.start()

    expect(c.ciclo.state()).toMatchObject({ kind: 'running', backend: 'cpu' })
  })

  it('chamar start duas vezes não sobe dois servidores', async () => {
    // Dois processos disputando a porta: o segundo falharia com "porta
    // ocupada", um motivo que não tem nada a ver com a causa.
    const c = montar()
    await Promise.all([c.ciclo.start(), c.ciclo.start()])

    expect(c.subidas()).toBe(1)
  })
})

describe('quando não dá para subir', () => {
  it('sem binário nenhum, diz isso em vez de tentar', async () => {
    const c = montar({ temBackend: false })
    await c.ciclo.start()

    expect(c.subidas()).toBe(0)
    expect(c.ciclo.state()).toEqual({
      kind: 'failed',
      reason: 'os componentes de transcrição não estão instalados'
    })
  })

  it('sem o modelo NÃO é falha — é a primeira execução', async () => {
    // A tela de setup já está pedindo o download. Marcar erro aqui acenderia um
    // alarme para algo esperado.
    const c = montar({ modeloPronto: false })
    await c.ciclo.start()

    expect(c.ciclo.state()).toEqual({ kind: 'off' })
    expect(c.tipos()).not.toContain('failed')
  })

  it('o motivo carrega o que cada backend respondeu', async () => {
    // "vulkan: morreu ao subir" e "cpu: não respondeu em 60s" são problemas
    // diferentes. A frase de resumo sozinha não distingue.
    const c = montar({ binariosExistentes: ['cpu'], falhasAteSubir: 99 })
    await c.ciclo.start()

    const estado = c.ciclo.state()
    expect(estado.kind).toBe('failed')
    expect(estado.kind === 'failed' && estado.reason).toContain('cpu:')
  })

  it('porta ocupada falha na hora, sem tentar backend nenhum', async () => {
    const c = montar({ portaLivre: false })
    await c.ciclo.start()

    expect(c.subidas()).toBe(0)
    const estado = c.ciclo.state()
    expect(estado.kind === 'failed' && estado.reason).toContain('ocupada')
  })
})

describe('nova tentativa depois de falhar', () => {
  it('espera cada vez mais, na ordem declarada', async () => {
    const c = montar({ binariosExistentes: ['cpu'], falhasAteSubir: 99 })
    await c.ciclo.start()

    expect(c.agendados[0]?.ms).toBe(BACKOFF_MS[0])
    await c.dispararAgendado()
    expect(c.agendados[0]?.ms).toBe(BACKOFF_MS[1])
  })

  it('desiste depois da última espera em vez de tentar para sempre', async () => {
    // Insistir sem fim esconderia um problema de configuração atrás de um app
    // que parece só lento — e cada tentativa recarrega 1,6 GB do disco.
    const c = montar({ binariosExistentes: ['cpu'], falhasAteSubir: 999 })
    await c.ciclo.start()
    for (let i = 0; i < BACKOFF_MS.length; i += 1) await c.dispararAgendado()

    expect(c.agendados).toHaveLength(0)
    expect(c.ciclo.state().kind).toBe('failed')
  })
})

describe('vigilância', () => {
  it('depois de subir, agenda a verificação de saúde', async () => {
    const c = montar()
    await c.ciclo.start()

    expect(c.agendados[0]?.ms).toBe(HEALTH_INTERVAL_MS)
  })

  it('servidor que responde continua sendo vigiado', async () => {
    const c = montar()
    await c.ciclo.start()
    await c.dispararAgendado()

    expect(c.agendados[0]?.ms).toBe(HEALTH_INTERVAL_MS)
    expect(c.subidas()).toBe(1)
  })

  it('servidor VIVO que parou de responder é morto e reposto', async () => {
    // O caso que um `on("exit")` não pegaria: o processo continua lá, sem
    // memória ou com o modelo pela metade, e nunca responde.
    const c = montar()
    await c.ciclo.start()
    c.pararDeResponder()

    await c.dispararAgendado()

    expect(c.mortos).toHaveLength(1)
    expect(c.subidas()).toBe(2)
  })
})

describe('encerramento', () => {
  it('mata o servidor e cancela o que estava agendado', async () => {
    const c = montar()
    await c.ciclo.start()
    c.ciclo.stop()

    expect(c.mortos).toHaveLength(1)
    expect(c.agendados).toHaveLength(0)
    expect(c.ciclo.state()).toEqual({ kind: 'off' })
  })

  it('encerrar DURANTE a subida não deixa processo órfão', async () => {
    // Um whisper-server órfão segura a porta e 1,6 GB de memória depois de o
    // app fechar — e só some no reinício da máquina.
    const c = montar()
    const subindo = c.ciclo.start()
    c.ciclo.stop()
    await subindo

    expect(c.mortos.length).toBeGreaterThanOrEqual(1)
    expect(c.ciclo.state()).toEqual({ kind: 'off' })
  })

  it('depois de encerrado, start não sobe nada', async () => {
    const c = montar()
    c.ciclo.stop()
    await c.ciclo.start()

    expect(c.subidas()).toBe(0)
  })
})
