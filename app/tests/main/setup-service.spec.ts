import { describe, expect, it } from 'vitest'
import {
  createSetupService,
  MODEL_SIZE_BYTES,
  PROGRESS_THROTTLE_MS
} from '../../src/main/setup-service'
import type { ModelProgress, SetupStatus } from '../../src/shared/ipc-contract'

function progresso(recebidos: number, total = 1000): ModelProgress {
  return {
    receivedBytes: recebidos,
    totalBytes: total,
    percent: Math.min(100, Math.floor((recebidos / total) * 100))
  }
}

interface Ajustes {
  existeNoInicio?: boolean
  /** Pedaços entregues pelo download, em bytes acumulados. */
  pedacos?: number[]
  falhaCom?: Error
  /** Quanto o relógio avança entre um pedaço e o outro. */
  passoDoRelogioMs?: number
}

function montar(ajustes: Ajustes = {}) {
  const emitidos: SetupStatus[] = []
  let existe = ajustes.existeNoInicio ?? false
  let relogio = 0
  let abortou = false
  let downloads = 0

  const servico = createSetupService({
    modelExists: () => existe,
    emit: (status) => emitidos.push(status),
    now: () => relogio,
    download: async ({ onProgress, signal }) => {
      downloads += 1
      for (const acumulado of ajustes.pedacos ?? []) {
        // Cede o controle a cada pedaço. Sem isto o laço inteiro roda numa só
        // volta do event loop e um `cancel()` de fora nunca consegue entrar —
        // o teste passaria por não haver janela para cancelar, não por o
        // cancelamento funcionar.
        await Promise.resolve()
        if (signal.aborted) {
          abortou = true
          throw new Error('abortado')
        }
        relogio += ajustes.passoDoRelogioMs ?? PROGRESS_THROTTLE_MS
        onProgress(progresso(acumulado))
      }
      if (ajustes.falhaCom !== undefined) throw ajustes.falhaCom
      existe = true
    }
  })

  return {
    servico,
    emitidos,
    fases: () => emitidos.map((e) => e.phase),
    downloads: () => downloads,
    criarArquivo: () => { existe = true },
    abortou: () => abortou
  }
}

describe('estado inicial', () => {
  it('sem o modelo no disco, pede o download e diz o tamanho', () => {
    const c = montar()
    expect(c.servico.status()).toEqual({ phase: 'missing', sizeBytes: MODEL_SIZE_BYTES })
  })

  it('com o modelo no disco, já está pronto', () => {
    const c = montar({ existeNoInicio: true })
    expect(c.servico.status()).toEqual({ phase: 'ready' })
  })

  it('o disco manda sobre o que está em memória', async () => {
    // O arquivo pode aparecer por fora: cópia manual, outra instância. Insistir
    // num "missing" em cache faria a tela pedir 1,6 GB que já estão lá.
    const c = montar()
    expect(c.servico.status().phase).toBe('missing')
    c.criarArquivo()
    expect(c.servico.status()).toEqual({ phase: 'ready' })
  })
})

describe('o download', () => {
  it('vai de downloading a ready', async () => {
    const c = montar({ pedacos: [500, 1000] })
    await c.servico.start()

    expect(c.fases().at(0)).toBe('downloading')
    expect(c.fases().at(-1)).toBe('ready')
    expect(c.servico.status()).toEqual({ phase: 'ready' })
  })

  it('não recomeça se o modelo já estiver lá', async () => {
    const c = montar({ existeNoInicio: true, pedacos: [500] })
    await c.servico.start()

    expect(c.fases()).toEqual(['ready'])
  })

  it('falha vira o motivo na tela, não um estado travado', async () => {
    const c = montar({ falhaCom: new Error('o servidor do modelo respondeu HTTP 503') })
    await c.servico.start()

    expect(c.servico.status()).toEqual({
      phase: 'failed',
      reason: 'o servidor do modelo respondeu HTTP 503'
    })
  })

  it('erro sem mensagem não mostra a palavra "Error" na tela', async () => {
    // `String(new Error(''))` devolve exatamente "Error", que não diz nada.
    const c = montar({ falhaCom: new Error('') })
    await c.servico.start()

    const estado = c.servico.status()
    expect(estado.phase).toBe('failed')
    expect(estado.phase === 'failed' && estado.reason).toBe('o download não pôde ser concluído')
  })
})

describe('a vazão do progresso', () => {
  it('segura os avisos que chegam rápido demais', async () => {
    // 1,6 GB em pedaços de dezenas de KB são dezenas de milhares de eventos.
    // Empurrar cada um pelo IPC entope a fila e a barra fica MAIS travada.
    const c = montar({ pedacos: [10, 20, 30, 40, 50, 60, 70, 80, 90], passoDoRelogioMs: 1 })
    await c.servico.start()

    const avisos = c.emitidos.filter((e) => e.phase === 'downloading')
    // O primeiro é o de abertura (0 bytes); nenhum dos nove pedaços passa,
    // porque todos chegaram dentro do mesmo intervalo.
    expect(avisos).toHaveLength(1)
  })

  it('deixa passar quando o intervalo se cumpriu', async () => {
    const c = montar({ pedacos: [100, 200, 300], passoDoRelogioMs: PROGRESS_THROTTLE_MS })
    await c.servico.start()

    expect(c.emitidos.filter((e) => e.phase === 'downloading')).toHaveLength(4)
  })

  it('o quadro de 100% passa SEMPRE, custe o que custar', async () => {
    // É o único que a pessoa realmente espera ver. Engoli-lo pelo intervalo
    // deixaria a barra parada em 99% até a fase mudar.
    const c = montar({ pedacos: [990, 1000], passoDoRelogioMs: 1 })
    await c.servico.start()

    const percentuais = c.emitidos
      .filter((e) => e.phase === 'downloading')
      .map((e) => (e.phase === 'downloading' ? e.progress.percent : null))

    expect(percentuais).toContain(100)
    expect(percentuais).not.toContain(99)
  })
})

describe('concorrência e cancelamento', () => {
  it('dois starts não abrem dois downloads', async () => {
    // Dois streams no mesmo `.part` produzem um arquivo intercalado que passa
    // pela checagem de tamanho e só falha ao carregar o modelo.
    const c = montar({ pedacos: [500, 1000] })
    const primeiro = c.servico.start()
    const segundo = c.servico.start()
    await Promise.all([primeiro, segundo])

    expect(c.downloads()).toBe(1)
    expect(c.fases().filter((f) => f === 'ready')).toHaveLength(1)
  })

  it('cancelar volta para "missing", não para "failed"', async () => {
    // Cancelamento é escolha da pessoa. Mostrar erro culparia o app por algo
    // que ela pediu.
    const c = montar({ pedacos: [100, 200, 300] })
    const rodando = c.servico.start()
    c.servico.cancel()
    await rodando

    expect(c.abortou()).toBe(true)
    expect(c.servico.status()).toEqual({ phase: 'missing', sizeBytes: MODEL_SIZE_BYTES })
  })

  it('depois de cancelar dá para começar de novo', async () => {
    const c = montar({ pedacos: [100, 200] })
    const rodando = c.servico.start()
    c.servico.cancel()
    await rodando

    await c.servico.start()
    expect(c.servico.status()).toEqual({ phase: 'ready' })
  })

  it('cancelar sem download em curso não explode', () => {
    const c = montar()
    expect(() => c.servico.cancel()).not.toThrow()
  })
})
