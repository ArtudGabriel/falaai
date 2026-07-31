import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  registerHandlers,
  registerSignalHandlers,
  type HandlerDeps,
  type IpcHost,
  type SignalDeps
} from '../../src/main/ipc/register-handlers'
import { INVOKE_CHANNELS, SEND_CHANNELS } from '../../src/shared/ipc-contract'
import { createEngineRegistry, type EngineInstance } from '../../src/core/engines/engine-registry'
import { createDictationRepository } from '../../src/data/dictation-repository'
import { createVocabularyRepository } from '../../src/data/vocabulary-repository'
import { createSnippetRepository } from '../../src/data/snippet-repository'
import { createSessionRepository } from '../../src/data/session-repository'
import { createSettingsRepository } from '../../src/data/settings-repository'
import { createEngineUsageRepository } from '../../src/data/engine-usage-repository'
import { createTestDatabase } from '../helpers/test-database'

/** Dublê de `ipcMain`: guarda o que foi registrado e deixa invocar. */
function fakeIpc() {
  const handlers = new Map<string, (event: unknown, ...args: never[]) => unknown>()
  const listeners = new Map<string, (event: unknown, ...args: never[]) => void>()
  const host: IpcHost = {
    handle: (channel, listener) => {
      if (handlers.has(channel)) throw new Error(`canal registrado duas vezes: ${channel}`)
      handlers.set(channel, listener)
    },
    on: (channel, listener) => {
      listeners.set(channel, listener)
    }
  }
  return {
    host,
    channels: () => [...handlers.keys()],
    sendChannels: () => [...listeners.keys()],
    call: (channel: string, ...args: unknown[]): unknown => {
      const handler = handlers.get(channel)
      if (handler === undefined) throw new Error(`sem handler para ${channel}`)
      return handler(null, ...(args as never[]))
    },
    emit: (channel: string, ...args: unknown[]): void => {
      listeners.get(channel)?.(null, ...(args as never[]))
    }
  }
}

const stubInstance: EngineInstance = {
  mode: 'batch',
  transcribe: async () => ({ text: '', engineId: 'local' })
}

function makeDeps(): HandlerDeps & { configured: Set<string> } {
  const db = createTestDatabase()
  const engines = createEngineRegistry()
  engines.register({
    id: 'local', name: 'No seu computador', description: 'offline',
    mode: 'batch', leavesMachine: false, create: () => stubInstance
  })
  engines.register({
    id: 'gemini', name: 'Google Gemini', description: 'rápido',
    mode: 'streaming', leavesMachine: true,
    quota: { limit: 1500, period: 'day' },
    fields: [{ key: 'apiKey', label: 'Chave', kind: 'secret', required: true }],
    create: () => stubInstance
  })

  const configured = new Set<string>()
  return {
    configured,
    dictations: createDictationRepository(db),
    vocabulary: createVocabularyRepository(db),
    snippets: createSnippetRepository(db),
    sessions: createSessionRepository(db),
    settings: createSettingsRepository(db),
    usage: createEngineUsageRepository(db),
    engines,
    credentials: {
      save: () => ({ ok: true }),
      clear: () => { configured.clear() },
      configured: () => configured
    },
    clipboard: { writeText: vi.fn() },
    validateShortcut: (spec) =>
      spec === 'ctrl+alt+delete' ? { ok: false, reason: 'O Windows reserva essa combinação.' } : { ok: true }
  }
}

let deps: ReturnType<typeof makeDeps>
let ipc: ReturnType<typeof fakeIpc>

beforeEach(() => {
  deps = makeDeps()
  ipc = fakeIpc()
  registerHandlers(ipc.host, deps)
})

describe('cobertura do contrato — a guarda contra canal órfão', () => {
  // Um canal do contrato sem handler não dá erro em lugar nenhum: o invoke fica
  // pendurado para sempre e a tela carrega eternamente.
  it('todo canal de invoke tem handler', () => {
    const esperados = Object.values(INVOKE_CHANNELS).sort()
    expect(ipc.channels().sort()).toEqual(esperados)
  })

  it('nenhum canal é registrado duas vezes', () => {
    // O dublê explode se acontecer; registrar de novo prova a guarda.
    expect(() => registerHandlers(ipc.host, deps)).toThrow(/duas vezes/)
  })

  it('todo canal de send tem ouvinte', () => {
    const signal = fakeIpc()
    const stubs: SignalDeps = {
      finish: vi.fn(), cancel: vi.fn(), dismiss: vi.fn(),
      undo: vi.fn(), audioChunk: vi.fn(), audio: vi.fn()
    }
    registerSignalHandlers(signal.host, stubs)
    expect(signal.sendChannels().sort()).toEqual(Object.values(SEND_CHANNELS).sort())
  })
})

describe('handlers delegam sem regra de negócio própria', () => {
  it('histórico devolve página do repositório', () => {
    deps.dictations.save({ text: 'oi tudo bem', durationMs: 2000 })
    const page = ipc.call(INVOKE_CHANNELS['history.list']) as { total: number }
    expect(page.total).toBe(1)
  })

  it('copiar usa o clipboard injetado', () => {
    ipc.call(INVOKE_CHANNELS['history.copy'], 'texto copiado')
    expect(deps.clipboard.writeText).toHaveBeenCalledWith('texto copiado')
  })

  it('vocabulário propaga a recusa do domínio, não a esconde', () => {
    const r = ipc.call(INVOKE_CHANNELS['vocabulary.create'], { term: 'a', replacement: 'abc' })
    expect(r).toEqual({ ok: false, reason: expect.stringContaining('uma letra') })
  })

  it('ajustes devolvem os padrões quando nada foi gravado', () => {
    const s = ipc.call(INVOKE_CHANNELS['settings.all']) as Record<string, unknown>
    expect(s.toggleShortcut).toBe('ctrl+shift+space')
    expect(s.launchAtLogin).toBe(true)
    expect(s.engineId).toBe('local')
  })

  it('ajuste gravado ganha do padrão e avisa quem escuta', () => {
    const aviso = vi.fn()
    const ipc2 = fakeIpc()
    registerHandlers(ipc2.host, { ...deps, onSettingChanged: aviso })

    ipc2.call(INVOKE_CHANNELS['settings.set'], 'language', 'en')
    expect((ipc2.call(INVOKE_CHANNELS['settings.all']) as Record<string, unknown>).language).toBe('en')
    expect(aviso).toHaveBeenCalledWith('language', 'en')
  })

  it('validação de atalho vem do injetado', () => {
    expect(ipc.call(INVOKE_CHANNELS['settings.validateShortcut'], 'ctrl+alt+delete'))
      .toEqual({ ok: false, reason: expect.stringContaining('reserva') })
    expect(ipc.call(INVOKE_CHANNELS['settings.validateShortcut'], 'ctrl+shift+f')).toEqual({ ok: true })
  })
})

describe('motores', () => {
  it('a lista traz a etiqueta de privacidade de cada motor', () => {
    const list = ipc.call(INVOKE_CHANNELS['engines.list']) as Array<{ id: string; leavesMachine: boolean }>
    expect(list.map((e) => [e.id, e.leavesMachine])).toEqual([['local', false], ['gemini', true]])
  })

  it('motor com credencial pendente aparece como não pronto', () => {
    const antes = ipc.call(INVOKE_CHANNELS['engines.list']) as Array<{ id: string; ready: boolean }>
    expect(antes.find((e) => e.id === 'gemini')?.ready).toBe(false)

    deps.configured.add('gemini')
    const depois = ipc.call(INVOKE_CHANNELS['engines.list']) as Array<{ id: string; ready: boolean }>
    expect(depois.find((e) => e.id === 'gemini')?.ready).toBe(true)
  })

  it('selecionar motor inexistente é RECUSADO antes de gravar', () => {
    // Gravar um id inválido faria o próximo ditado falhar longe daqui.
    expect(() => ipc.call(INVOKE_CHANNELS['engines.select'], 'fantasma')).toThrow(/não registrado/)
    expect((ipc.call(INVOKE_CHANNELS['settings.all']) as Record<string, unknown>).engineId).toBe('local')
  })

  it('selecionar motor válido persiste', () => {
    ipc.call(INVOKE_CHANNELS['engines.select'], 'gemini')
    expect((ipc.call(INVOKE_CHANNELS['settings.all']) as Record<string, unknown>).engineId).toBe('gemini')
  })

  it('cota é null para motor sem política', () => {
    expect(ipc.call(INVOKE_CHANNELS['engines.quota'], 'local')).toBeNull()
  })

  it('cota do motor com política vem zerada e coerente', () => {
    const q = ipc.call(INVOKE_CHANNELS['engines.quota'], 'gemini') as { used: number; limit: number }
    expect(q.used).toBe(0)
    expect(q.limit).toBe(1500)
  })
})

describe('sinal de gravação', () => {
  it('cada gesto chega no callback certo', () => {
    const signal = fakeIpc()
    const stubs: SignalDeps = {
      finish: vi.fn(), cancel: vi.fn(), dismiss: vi.fn(),
      undo: vi.fn(), audioChunk: vi.fn(), audio: vi.fn()
    }
    registerSignalHandlers(signal.host, stubs)

    signal.emit(SEND_CHANNELS['signal.finish'])
    signal.emit(SEND_CHANNELS['signal.cancel'])
    signal.emit(SEND_CHANNELS['signal.undo'])
    expect(stubs.finish).toHaveBeenCalledOnce()
    expect(stubs.cancel).toHaveBeenCalledOnce()
    expect(stubs.undo).toHaveBeenCalledOnce()
  })

  it('áudio é repassado sem cópia nem conversão', () => {
    const signal = fakeIpc()
    const audioChunk = vi.fn()
    registerSignalHandlers(signal.host, {
      finish: vi.fn(), cancel: vi.fn(), dismiss: vi.fn(), undo: vi.fn(), audioChunk, audio: vi.fn()
    })
    const buffer = new ArrayBuffer(8)
    signal.emit(SEND_CHANNELS['signal.sendAudioChunk'], buffer)
    expect(audioChunk).toHaveBeenCalledWith(buffer)
  })
})
