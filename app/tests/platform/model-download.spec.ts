import { describe, expect, it, vi } from 'vitest'
import {
  ensureModel,
  ModelDownloadError,
  PARTIAL_SUFFIX,
  type DownloadProgress,
  type ModelDeps
} from '../../src/platform/model-download'

const DESTINO = '/dados/models/large-v3.bin'
const PARCIAL = DESTINO + PARTIAL_SUFFIX
const OPCOES = { url: 'https://exemplo/modelo.bin', targetPath: DESTINO, directory: '/dados/models' }

interface Ajustes {
  chunks?: Uint8Array[]
  contentLength?: string | null
  status?: number
  semCorpo?: boolean
  falhaDeRede?: boolean
  erroNoMeio?: boolean
  jaExiste?: string[]
}

function montar(ajustes: Ajustes = {}) {
  const arquivos = new Set(ajustes.jaExiste ?? [])
  const escritos: Record<string, number> = {}
  const removidos: string[] = []
  const renomeados: Array<[string, string]> = []
  const fechados: string[] = []
  const chunks = ajustes.chunks ?? [new Uint8Array(400), new Uint8Array(600)]

  function corpo(): ReadableStream<Uint8Array> {
    let i = 0
    return new ReadableStream<Uint8Array>({
      pull(controller) {
        if (ajustes.erroNoMeio === true && i === 1) {
          controller.error(new Error('conexão caiu'))
          return
        }
        if (i >= chunks.length) {
          controller.close()
          return
        }
        controller.enqueue(chunks[i]!)
        i += 1
      }
    })
  }

  const deps: ModelDeps = {
    exists: (path) => arquivos.has(path),
    ensureDir: async () => {},
    openWrite: async (path) => {
      escritos[path] = 0
      arquivos.add(path)
      return {
        write: async (chunk) => { escritos[path] = (escritos[path] ?? 0) + chunk.byteLength },
        close: async () => { fechados.push(path) }
      }
    },
    rename: async (from, to) => {
      renomeados.push([from, to])
      arquivos.delete(from)
      arquivos.add(to)
    },
    remove: async (path) => {
      removidos.push(path)
      arquivos.delete(path)
    },
    fetch: (async () => {
      if (ajustes.falhaDeRede === true) throw new Error('ENOTFOUND')
      const headers = new Headers()
      const length = ajustes.contentLength === undefined
        ? String(chunks.reduce((n, c) => n + c.byteLength, 0))
        : ajustes.contentLength
      if (length !== null) headers.set('content-length', length)
      return new Response(ajustes.semCorpo === true ? null : corpo(), {
        status: ajustes.status ?? 200,
        headers
      })
    }) as unknown as typeof fetch
  }

  return { deps, escritos, removidos, renomeados, fechados, arquivos }
}

describe('o arquivo .part — a proteção contra o modelo pela metade', () => {
  it('escreve no parcial e só renomeia no fim', async () => {
    const c = montar()
    await ensureModel(c.deps, OPCOES)

    expect(c.escritos[PARCIAL]).toBe(1000)
    expect(c.escritos[DESTINO]).toBeUndefined()
    expect(c.renomeados).toEqual([[PARCIAL, DESTINO]])
  })

  it('o nome final só existe com o conteúdo completo', async () => {
    const c = montar()
    expect(c.arquivos.has(DESTINO)).toBe(false)
    await ensureModel(c.deps, OPCOES)
    expect(c.arquivos.has(DESTINO)).toBe(true)
  })

  it('queda no meio APAGA o parcial e não renomeia', async () => {
    // Sem isso, na próxima abertura o app acharia o arquivo, concluiria que já
    // baixou, e o whisper falharia carregando um modelo truncado.
    const c = montar({ erroNoMeio: true })
    await expect(ensureModel(c.deps, OPCOES)).rejects.toThrow(ModelDownloadError)

    expect(c.removidos).toContain(PARCIAL)
    expect(c.renomeados).toEqual([])
    expect(c.arquivos.has(DESTINO)).toBe(false)
  })

  it('conexão que fecha limpa no meio TAMBÉM é pega', async () => {
    // Este é o caso traiçoeiro: o laço termina sem erro, `done` chega normal.
    // Só a conferência de tamanho separa isso de um download completo.
    const c = montar({ chunks: [new Uint8Array(400)], contentLength: '1000' })
    await expect(ensureModel(c.deps, OPCOES)).rejects.toThrow(/incompleto: 400 de 1000/)

    expect(c.removidos).toContain(PARCIAL)
    expect(c.renomeados).toEqual([])
  })

  it('parcial de tentativa anterior é apagado antes de recomeçar', async () => {
    // Começar por cima produziria um arquivo de dois downloads intercalados.
    const c = montar({ jaExiste: [PARCIAL] })
    await ensureModel(c.deps, OPCOES)
    expect(c.removidos[0]).toBe(PARCIAL)
  })

  it('o arquivo é fechado mesmo quando o download falha', async () => {
    const c = montar({ erroNoMeio: true })
    await ensureModel(c.deps, OPCOES).catch(() => {})
    expect(c.fechados).toContain(PARCIAL)
  })
})

describe('não baixa de novo', () => {
  it('modelo já presente devolve o caminho sem tocar na rede', async () => {
    const c = montar({ jaExiste: [DESTINO] })
    const buscar = vi.spyOn(c.deps, 'fetch' as never)

    expect(await ensureModel(c.deps, OPCOES)).toBe(DESTINO)
    expect(buscar).not.toHaveBeenCalled()
    expect(c.escritos[PARCIAL]).toBeUndefined()
  })
})

describe('progresso', () => {
  it('reporta do zero até o fim, com percentual', async () => {
    const eventos: DownloadProgress[] = []
    const c = montar()
    await ensureModel(c.deps, { ...OPCOES, onProgress: (p) => eventos.push(p) })

    expect(eventos[0]).toEqual({ receivedBytes: 0, totalBytes: 1000, percent: 0 })
    expect(eventos.at(-1)).toEqual({ receivedBytes: 1000, totalBytes: 1000, percent: 100 })
  })

  it('percentual arredonda para BAIXO', async () => {
    // Mostrar 100% com bytes faltando faria a pessoa achar que travou no fim.
    const eventos: DownloadProgress[] = []
    const c = montar({ chunks: [new Uint8Array(999), new Uint8Array(1)], contentLength: '1000' })
    await ensureModel(c.deps, { ...OPCOES, onProgress: (p) => eventos.push(p) })

    expect(eventos[1]?.percent).toBe(99)
  })

  it('sem Content-Length o percentual é null, não NaN', async () => {
    const eventos: DownloadProgress[] = []
    const c = montar({ contentLength: null })
    await ensureModel(c.deps, { ...OPCOES, onProgress: (p) => eventos.push(p) })

    expect(eventos.every((e) => e.percent === null)).toBe(true)
    expect(eventos.at(-1)?.receivedBytes).toBe(1000)
  })

  it('Content-Length inválido não vira percentual maluco', async () => {
    const eventos: DownloadProgress[] = []
    const c = montar({ contentLength: 'abc' })
    await ensureModel(c.deps, { ...OPCOES, onProgress: (p) => eventos.push(p) })
    expect(eventos.every((e) => e.percent === null)).toBe(true)
  })
})

describe('falhas viram mensagem legível', () => {
  it.each([
    ['rede fora', { falhaDeRede: true }, /não consegui alcançar/],
    ['HTTP de erro', { status: 404 }, /HTTP 404/],
    ['resposta sem corpo', { semCorpo: true }, /sem conteúdo/]
  ])('%s', async (_rotulo, ajustes, esperado) => {
    const c = montar(ajustes)
    await expect(ensureModel(c.deps, OPCOES)).rejects.toThrow(esperado)
  })

  it('a causa original é preservada para diagnóstico', async () => {
    const c = montar({ falhaDeRede: true })
    const erro = await ensureModel(c.deps, OPCOES).catch((e: unknown) => e)
    expect(erro).toBeInstanceOf(ModelDownloadError)
    if (erro instanceof ModelDownloadError) {
      expect((erro.cause as Error).message).toBe('ENOTFOUND')
    }
  })

  it('falha antes de escrever não deixa parcial para trás', async () => {
    const c = montar({ status: 500 })
    await ensureModel(c.deps, OPCOES).catch(() => {})
    expect(c.arquivos.has(PARCIAL)).toBe(false)
  })
})
