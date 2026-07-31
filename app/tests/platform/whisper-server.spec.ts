import { describe, expect, it } from 'vitest'
import {
  availableBackends,
  BACKEND_ORDER,
  buildArgs,
  startWhisperServer,
  WhisperStartError,
  type BackendName,
  type WhisperDeps
} from '../../src/platform/whisper-server'

const OPCOES = { modelPath: '/modelos/large-v3.bin', bootTimeoutMs: 2000 }

interface Ajustes {
  presentes?: BackendName[]
  respondem?: BackendName[]
  morrem?: BackendName[]
  modeloOk?: boolean
  portaLivre?: boolean
}

function montar(ajustes: Ajustes = {}) {
  const presentes = new Set(ajustes.presentes ?? BACKEND_ORDER)
  const respondem = new Set(ajustes.respondem ?? BACKEND_ORDER)
  const morrem = new Set(ajustes.morrem ?? [])

  const spawns: Array<{ binary: string; args: readonly string[]; windowsHide: boolean }> = []
  const mortos: string[] = []
  let atual: BackendName | null = null
  let tempo = 0

  const deps: WhisperDeps = {
    binaryFor: (backend) => `/bin/${backend}/whisper-server.exe`,
    exists: (path) => [...presentes].some((b) => path.includes(`/${b}/`)),
    modelReadable: () => ajustes.modeloOk ?? true,
    portFree: async () => ajustes.portaLivre ?? true,
    spawn: (binary, args, options) => {
      const backend = BACKEND_ORDER.find((b) => binary.includes(`/${b}/`)) ?? null
      atual = backend
      spawns.push({ binary, args, windowsHide: options.windowsHide })
      return {
        kill: () => { mortos.push(binary) },
        get exitCode() {
          return backend !== null && morrem.has(backend) ? 1 : null
        }
      }
    },
    ping: async () => atual !== null && respondem.has(atual),
    // O relógio anda com o sleep: sem isso o laço de espera nunca vence o prazo.
    sleep: async (ms) => { tempo += ms },
    now: () => tempo
  }

  return { deps, spawns, mortos, backendsTentados: () => spawns.map((s) => s.binary) }
}

describe('seleção de backend', () => {
  it('a ordem é do mais rápido para o que roda em qualquer máquina', () => {
    expect(BACKEND_ORDER).toEqual(['vulkan', 'blas', 'cpu'])
  })

  it('só entra o que existe no disco', () => {
    const { deps } = montar({ presentes: ['blas', 'cpu'] })
    expect(availableBackends(deps).map((c) => c.name)).toEqual(['blas', 'cpu'])
  })

  it('preserva a ordem de preferência mesmo com buracos', () => {
    const { deps } = montar({ presentes: ['cpu', 'vulkan'] })
    expect(availableBackends(deps).map((c) => c.name)).toEqual(['vulkan', 'cpu'])
  })
})

describe('argumentos do processo', () => {
  it('passa modelo, porta e idioma', () => {
    const args = buildArgs({ ...OPCOES, language: 'en' }, 9000)
    expect(args).toContain('/modelos/large-v3.bin')
    expect(args).toContain('9000')
    expect(args).toContain('en')
  })

  it('só escuta em 127.0.0.1 — não expõe na rede', () => {
    expect(buildArgs(OPCOES, 9000)).toContain('127.0.0.1')
  })

  it('prompt de viés vale em TODO segmento, não só no primeiro', () => {
    // Sem `carry-initial-prompt`, num ditado longo os termos do usuário param de
    // valer no meio da fala.
    const args = buildArgs({ ...OPCOES, prompt: 'Termos: Supabase.' }, 9000)
    expect(args).toContain('--carry-initial-prompt')
    expect(args).toContain('Termos: Supabase.')
  })

  it('prompt vazio não vira argumento', () => {
    const args = buildArgs({ ...OPCOES, prompt: '   ' }, 9000)
    expect(args).not.toContain('--prompt')
    expect(args).not.toContain('--carry-initial-prompt')
  })

  it('suprime o ruído que o modelo inventa no silêncio', () => {
    expect(buildArgs(OPCOES, 9000)).toContain('--suppress-nst')
  })
})

describe('subida com fallback', () => {
  it('usa o primeiro backend que responde', async () => {
    const c = montar()
    const server = await startWhisperServer(c.deps, OPCOES)
    expect(server.backend).toBe('vulkan')
    expect(c.spawns).toHaveLength(1)
  })

  it('backend que morre ao subir cede lugar ao próximo', async () => {
    const c = montar({ morrem: ['vulkan'] })
    const server = await startWhisperServer(c.deps, OPCOES)
    expect(server.backend).toBe('blas')
    expect(c.backendsTentados()).toHaveLength(2)
  })

  it('backend que sobe mas nunca responde é abandonado no prazo', async () => {
    const c = montar({ respondem: ['cpu'] })
    const server = await startWhisperServer(c.deps, OPCOES)
    expect(server.backend).toBe('cpu')
  })

  it('o processo abandonado é encerrado, não fica órfão', async () => {
    const c = montar({ respondem: ['cpu'] })
    await startWhisperServer(c.deps, OPCOES)
    expect(c.mortos.some((m) => m.includes('/vulkan/'))).toBe(true)
    expect(c.mortos.some((m) => m.includes('/blas/'))).toBe(true)
  })

  it('SEMPRE com windowsHide — senão o usuário ganha uma janela de prompt', async () => {
    const c = montar()
    await startWhisperServer(c.deps, OPCOES)
    expect(c.spawns.every((s) => s.windowsHide === true)).toBe(true)
  })

  it('stop encerra o servidor que subiu', async () => {
    const c = montar()
    const server = await startWhisperServer(c.deps, OPCOES)
    server.stop()
    expect(c.mortos).toHaveLength(1)
  })
})

describe('falhas que NÃO são do backend', () => {
  // Insistir na próxima variante só gastaria o prazo de novo, e o usuário veria
  // "nenhum backend funciona" quando o problema era outro.

  it('modelo ausente falha na hora, sem tentar nada', async () => {
    const c = montar({ modeloOk: false })
    await expect(startWhisperServer(c.deps, OPCOES)).rejects.toThrow(/modelo/)
    expect(c.spawns).toHaveLength(0)
  })

  it('porta ocupada falha na hora, sem tentar nada', async () => {
    const c = montar({ portaLivre: false })
    await expect(startWhisperServer(c.deps, OPCOES)).rejects.toThrow(/porta/)
    expect(c.spawns).toHaveLength(0)
  })

  it('as duas dizem explicitamente que trocar de backend não resolve', async () => {
    for (const ajuste of [{ modeloOk: false }, { portaLivre: false }]) {
      const c = montar(ajuste)
      await expect(startWhisperServer(c.deps, OPCOES)).rejects.toThrow(/não resolve isso/)
    }
  })
})

describe('quando nada sobe', () => {
  it('nenhum binário no disco é dito com clareza', async () => {
    const c = montar({ presentes: [] })
    await expect(startWhisperServer(c.deps, OPCOES)).rejects.toThrow(/nenhum backend .* encontrado/)
  })

  it('todos falharem devolve o motivo de cada um', async () => {
    const c = montar({ respondem: [] })
    const erro = await startWhisperServer(c.deps, OPCOES).catch((e: unknown) => e)

    expect(erro).toBeInstanceOf(WhisperStartError)
    if (erro instanceof WhisperStartError) {
      expect(erro.attempts.map((a) => a.backend)).toEqual(['vulkan', 'blas', 'cpu'])
      expect(erro.attempts[0]?.reason).toContain('não respondeu')
    }
  })

  it('distingue morreu-ao-subir de não-respondeu', async () => {
    const c = montar({ respondem: [], morrem: ['vulkan'] })
    const erro = await startWhisperServer(c.deps, OPCOES).catch((e: unknown) => e)
    if (erro instanceof WhisperStartError) {
      expect(erro.attempts[0]?.reason).toContain('morreu ao subir')
      expect(erro.attempts[1]?.reason).toContain('não respondeu')
    }
  })

  it('nenhum processo fica para trás quando tudo falha', async () => {
    const c = montar({ respondem: [] })
    await startWhisperServer(c.deps, OPCOES).catch(() => {})
    expect(c.mortos).toHaveLength(3)
  })
})
