import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  registerHandlers,
  registerSignalHandlers,
  type HandlerDeps,
  type IpcHost,
  type SignalDeps
} from '../../src/main/ipc/register-handlers'
import {
  INVOKE_CHANNELS,
  SEND_CHANNELS,
  type MeetingState,
  type SetupStatus,
  type SummaryState
} from '../../src/shared/ipc-contract'
import { createEngineRegistry, type EngineInstance } from '../../src/core/engines/engine-registry'
import { createDictationRepository } from '../../src/data/dictation-repository'
import { createVocabularyRepository } from '../../src/data/vocabulary-repository'
import { createSnippetRepository } from '../../src/data/snippet-repository'
import { createSessionRepository } from '../../src/data/session-repository'
import { createSettingsRepository } from '../../src/data/settings-repository'
import { createEngineUsageRepository } from '../../src/data/engine-usage-repository'
import { createPresetRepository } from '../../src/data/preset-repository'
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

/** Registro do que o serviço de primeira execução recebeu. */
const setupSpy = {
  starts: 0,
  cancels: 0,
  estado: { phase: 'missing', sizeBytes: 1_624_555_275 } as SetupStatus,
  reset(): void { this.starts = 0; this.cancels = 0 }
}

/** Registro do que o serviço de estruturação recebeu. */
const summarySpy = {
  chamadas: [] as Array<{ sessionId: number; presetId: number }>,
  estado: { phase: 'idle' } as SummaryState,
  reset(): void { this.chamadas = []; this.estado = { phase: 'idle' } }
}

/** Registro do que o controlador de reunião recebeu. */
const meetingSpy = {
  comandos: [] as string[],
  estado: { phase: 'off' } as MeetingState,
  reset(): void { this.comandos = []; this.estado = { phase: 'off' } }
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
  setupSpy.reset()
  meetingSpy.reset()
  summarySpy.reset()
  return {
    configured,
    presets: createPresetRepository(db),
    summaries: {
      run: async (sessionId, presetId) => { summarySpy.chamadas.push({ sessionId, presetId }) },
      state: () => summarySpy.estado
    },
    meeting: {
      start: () => meetingSpy.comandos.push('start'),
      finish: () => meetingSpy.comandos.push('finish'),
      pause: () => meetingSpy.comandos.push('pause'),
      resume: () => meetingSpy.comandos.push('resume'),
      state: () => meetingSpy.estado
    },
    setup: {
      status: () => setupSpy.estado,
      start: async () => { setupSpy.starts += 1 },
      cancel: () => { setupSpy.cancels += 1 }
    },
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
      undo: vi.fn(), audioChunk: vi.fn(), audio: vi.fn(), reportCapture: vi.fn()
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
      undo: vi.fn(), audioChunk: vi.fn(), audio: vi.fn(), reportCapture: vi.fn()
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
      finish: vi.fn(), cancel: vi.fn(), dismiss: vi.fn(), undo: vi.fn(), audioChunk, audio: vi.fn(), reportCapture: vi.fn()
    })
    const buffer = new ArrayBuffer(8)
    signal.emit(SEND_CHANNELS['signal.sendAudioChunk'], buffer, 'others')
    expect(audioChunk).toHaveBeenCalledWith(buffer, 'others')
  })

  it('falante desconhecido vira "self" antes de chegar ao controlador', () => {
    // O valor vem do renderer. Um rótulo inesperado atravessando até o banco
    // seria uma linha que a tela não sabe desenhar — e a validação na entrada é
    // mais barata que uma coluna com lixo.
    const signal = fakeIpc()
    const audioChunk = vi.fn()
    registerSignalHandlers(signal.host, {
      finish: vi.fn(), cancel: vi.fn(), dismiss: vi.fn(), undo: vi.fn(), audioChunk, audio: vi.fn(), reportCapture: vi.fn()
    })

    const buffer = new ArrayBuffer(8)
    signal.emit(SEND_CHANNELS['signal.sendAudioChunk'], buffer, 'marciano')
    expect(audioChunk).toHaveBeenCalledWith(buffer, 'self')
  })
})

describe('primeira execução', () => {
  it('status devolve o estado do serviço', () => {
    const h = fakeIpc()
    registerHandlers(h.host, makeDeps())

    setupSpy.estado = { phase: 'ready' }
    expect(h.call(INVOKE_CHANNELS['setup.status'])).toEqual({ phase: 'ready' })
  })

  it('start dispara o download e responde NA HORA', () => {
    // O download leva minutos. Aguardá-lo aqui deixaria o `invoke` do renderer
    // pendurado o tempo todo — e o botão preso em "carregando" até o fim.
    const h = fakeIpc()
    registerHandlers(h.host, makeDeps())

    // O handler devolve `undefined`, NÃO a promessa do download: se devolvesse
    // a promessa, o `invoke` do renderer só resolveria quando os 1,6 GB
    // terminassem, e o botão ficaria preso em "carregando" por minutos.
    expect(h.call(INVOKE_CHANNELS['setup.start'])).toBeUndefined()
    expect(setupSpy.starts).toBe(1)
  })

  it('cancel chega ao serviço', () => {
    const h = fakeIpc()
    registerHandlers(h.host, makeDeps())

    h.call(INVOKE_CHANNELS['setup.cancel'])
    expect(setupSpy.cancels).toBe(1)
  })

  it('nenhum dos três exige argumento do renderer', () => {
    // São chamados sem parâmetro pela ponte. Um handler que dependesse de
    // argumento quebraria só em produção.
    const h = fakeIpc()
    registerHandlers(h.host, makeDeps())

    for (const canal of [
      INVOKE_CHANNELS['setup.status'],
      INVOKE_CHANNELS['setup.start'],
      INVOKE_CHANNELS['setup.cancel']
    ]) {
      expect(() => h.call(canal)).not.toThrow()
    }
  })
})

describe('reunião', () => {
  it('os quatro comandos chegam ao controlador', () => {
    const h = fakeIpc()
    registerHandlers(h.host, makeDeps())

    h.call(INVOKE_CHANNELS['sessions.startMeeting'])
    h.call(INVOKE_CHANNELS['sessions.pauseMeeting'])
    h.call(INVOKE_CHANNELS['sessions.resumeMeeting'])
    h.call(INVOKE_CHANNELS['sessions.finishMeeting'])

    expect(meetingSpy.comandos).toEqual(['start', 'pause', 'resume', 'finish'])
  })

  it('os comandos devolvem undefined, não o estado', () => {
    // Devolver o estado aqui daria à tela DUAS fontes para a mesma coisa — a
    // resposta da chamada e o canal de eventos — e elas divergem: o canal chega
    // depois, com o valor certo, e sobrescreveria o da resposta ou vice-versa,
    // conforme a ordem.
    const h = fakeIpc()
    registerHandlers(h.host, makeDeps())

    expect(h.call(INVOKE_CHANNELS['sessions.startMeeting'])).toBeUndefined()
    expect(h.call(INVOKE_CHANNELS['sessions.finishMeeting'])).toBeUndefined()
  })

  it('meetingState devolve o estado do controlador', () => {
    const h = fakeIpc()
    registerHandlers(h.host, makeDeps())

    meetingSpy.estado = {
      phase: 'recording',
      meeting: { sessionId: 7, durationMs: 1000, chunks: 2, lastText: 'oi', hearingOthers: true }
    }
    expect(h.call(INVOKE_CHANNELS['sessions.meetingState']))
      .toMatchObject({ phase: 'recording', meeting: { sessionId: 7 } })
  })

  it('o trecho de áudio chega ao main pelo canal de send', () => {
    // Canal separado do `sendAudio`: o main precisa distinguir "isto é o ditado
    // inteiro, encerre" de "isto é mais um pedaço, continue gravando".
    const h = fakeIpc()
    const recebidos: ArrayBuffer[] = []
    registerSignalHandlers(h.host, {
      finish: () => {}, cancel: () => {}, dismiss: () => {}, undo: () => {},
      audioChunk: (wav) => recebidos.push(wav),
      audio: () => {}, reportCapture: () => {}
    })

    h.emit(SEND_CHANNELS['signal.sendAudioChunk'], new ArrayBuffer(8))
    expect(recebidos).toHaveLength(1)
    expect(recebidos[0]?.byteLength).toBe(8)
  })
})

describe('estruturação por tópicos', () => {
  it('summarize chega ao serviço e responde NA HORA', () => {
    // A chamada ao modelo leva segundos. Aguardá-la deixaria o `invoke` do
    // renderer pendurado e o botão preso em "carregando".
    const h = fakeIpc()
    registerHandlers(h.host, makeDeps())

    expect(h.call(INVOKE_CHANNELS['sessions.summarize'], 7, 2)).toBeUndefined()
    expect(summarySpy.chamadas).toEqual([{ sessionId: 7, presetId: 2 }])
  })

  it('summaryState devolve o estado do serviço', () => {
    const h = fakeIpc()
    registerHandlers(h.host, makeDeps())

    summarySpy.estado = { phase: 'working', sessionId: 3 }
    expect(h.call(INVOKE_CHANNELS['sessions.summaryState']))
      .toMatchObject({ phase: 'working', sessionId: 3 })
  })

  it('id inválido é recusado antes de chegar ao serviço', () => {
    // A fronteira de IPC valida o tipo; o serviço não deveria receber lixo.
    const h = fakeIpc()
    registerHandlers(h.host, makeDeps())

    expect(() => h.call(INVOKE_CHANNELS['sessions.summarize'], 'sete', 2)).toThrow()
    expect(summarySpy.chamadas).toEqual([])
  })
})

describe('presets', () => {
  it('a lista traz os de fábrica', () => {
    const h = fakeIpc()
    registerHandlers(h.host, makeDeps())

    const lista = h.call(INVOKE_CHANNELS['presets.list']) as Array<{ name: string }>
    expect(lista.map((p) => p.name)).toContain('Reunião comercial')
  })

  it('criar devolve o resultado da validação', () => {
    const h = fakeIpc()
    registerHandlers(h.host, makeDeps())

    const r = h.call(INVOKE_CHANNELS['presets.create'], { name: 'Daily', instructions: 'liste' })
    expect(r).toMatchObject({ ok: true })
  })

  it('preset sem instrução é recusado com a razão', () => {
    const h = fakeIpc()
    registerHandlers(h.host, makeDeps())

    const r = h.call(INVOKE_CHANNELS['presets.create'], { name: 'Vazio', instructions: '' })
    expect(r).toMatchObject({ ok: false })
  })

  it('payload que não é objeto é recusado na fronteira', () => {
    const h = fakeIpc()
    registerHandlers(h.host, makeDeps())

    expect(() => h.call(INVOKE_CHANNELS['presets.create'], 'texto solto')).toThrow()
  })
})
