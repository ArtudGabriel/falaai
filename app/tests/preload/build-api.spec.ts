import { describe, expect, it, vi } from 'vitest'
import { buildApi, type Transport } from '../../src/preload/build-api'
import {
  INVOKE_CHANNELS,
  SEND_CHANNELS,
  SETUP_STATUS_CHANNEL,
  SIGNAL_COMMAND_CHANNEL,
  type SetupStatus,
  type SignalCommand
} from '../../src/shared/ipc-contract'

function makeTransport() {
  const invoked: Array<{ channel: string; args: readonly unknown[] }> = []
  const sent: Array<{ channel: string; args: readonly unknown[] }> = []
  const subscriptions = new Map<string, (payload: unknown) => void>()
  const unsubscribe = vi.fn()

  const transport: Transport = {
    invoke: (channel, ...args) => {
      invoked.push({ channel, args })
      return Promise.resolve(null)
    },
    send: (channel, ...args) => {
      sent.push({ channel, args })
    },
    subscribe: (channel, handler) => {
      subscriptions.set(channel, handler)
      return unsubscribe
    }
  }
  return { transport, invoked, sent, subscriptions, unsubscribe }
}

describe('cobertura — a outra metade da guarda contra deriva', () => {
  // O lado do main já é coberto por register-handlers.spec. Este garante que o
  // preload usa TODOS os canais, e exatamente os do contrato: um método que
  // aponte para canal errado não dá erro em lugar nenhum, só nunca responde.
  it('exercitar toda a API cobre todos os canais de invoke', async () => {
    const { transport, invoked } = makeTransport()
    const api = buildApi(transport)

    await Promise.all([
      api.history.list(), api.history.stats(), api.history.remove(1),
      api.history.clear(), api.history.copy('x'),
      api.vocabulary.list(), api.vocabulary.create({ term: 'a' }),
      api.vocabulary.update(1, {}), api.vocabulary.remove(1),
      api.snippets.list(), api.snippets.create({ trigger: 'a', content: 'b' }),
      api.snippets.update(1, {}), api.snippets.remove(1),
      api.sessions.list(), api.sessions.fullText(1), api.sessions.rename(1, 't'),
      api.sessions.remove(1), api.sessions.recoverable(),
      api.sessions.startMeeting(), api.sessions.finishMeeting(),
      api.sessions.pauseMeeting(), api.sessions.resumeMeeting(),
      api.sessions.meetingState(),
      api.engines.list(), api.engines.select('local'),
      api.engines.saveCredential('gemini', 'apiKey', 'v'),
      api.engines.clearCredential('gemini'), api.engines.quota('gemini'),
      api.settings.all(), api.settings.set('language', 'pt'),
      api.settings.validateShortcut('ctrl+a'),
      api.setup.status(), api.setup.start(), api.setup.cancel(),
      api.sessions.summarize(1, 2), api.sessions.summaryFor(1),
      api.sessions.removeSummary(1), api.sessions.summaryState(),
      api.presets.list(), api.presets.create({ name: 'n', instructions: 'i' }),
      api.presets.update(1, { name: 'n', instructions: 'i' }), api.presets.remove(1)
    ])

    expect([...new Set(invoked.map((i) => i.channel))].sort())
      .toEqual(Object.values(INVOKE_CHANNELS).sort())
  })

  it('exercitar o sinal cobre todos os canais de send', () => {
    const { transport, sent } = makeTransport()
    const api = buildApi(transport)

    api.signal.finish()
    api.signal.cancel()
    api.signal.dismiss()
    api.signal.undo()
    api.signal.sendAudioChunk(new ArrayBuffer(4), 'self')
    api.signal.reportCapture(true)
    api.signal.sendAudio(new ArrayBuffer(4))

    expect(sent.map((s) => s.channel).sort()).toEqual(Object.values(SEND_CHANNELS).sort())
  })
})

describe('cada método fala no canal certo', () => {
  it.each([
    ['history.list', (a: ReturnType<typeof buildApi>) => a.history.list()],
    ['vocabulary.create', (a: ReturnType<typeof buildApi>) => a.vocabulary.create({ term: 'x' })],
    ['sessions.recoverable', (a: ReturnType<typeof buildApi>) => a.sessions.recoverable()],
    ['engines.quota', (a: ReturnType<typeof buildApi>) => a.engines.quota('gemini')],
    ['settings.all', (a: ReturnType<typeof buildApi>) => a.settings.all()]
  ])('%s', async (chave, chamar) => {
    const { transport, invoked } = makeTransport()
    await chamar(buildApi(transport))
    expect(invoked[0]?.channel).toBe(INVOKE_CHANNELS[chave as keyof typeof INVOKE_CHANNELS])
  })
})

describe('argumentos atravessam na ordem', () => {
  it('update leva id e patch', async () => {
    const { transport, invoked } = makeTransport()
    await buildApi(transport).vocabulary.update(7, { enabled: false })
    expect(invoked[0]?.args).toEqual([7, { enabled: false }])
  })

  it('saveCredential leva motor, campo e valor', async () => {
    const { transport, invoked } = makeTransport()
    await buildApi(transport).engines.saveCredential('gemini', 'apiKey', 'segredo')
    expect(invoked[0]?.args).toEqual(['gemini', 'apiKey', 'segredo'])
  })

  it('o áudio é repassado sem cópia', () => {
    const { transport, sent } = makeTransport()
    const buffer = new ArrayBuffer(16)
    buildApi(transport).signal.sendAudioChunk(buffer, 'others')
    expect(sent[0]?.args[0]).toBe(buffer)
    // O falante viaja junto: sem ele o main não sabe de qual fonte veio a fatia.
    expect(sent[0]?.args[1]).toBe('others')
  })
})

describe('inscrição no comando do sinal', () => {
  it('usa o canal único e entrega o payload tipado', () => {
    const { transport, subscriptions } = makeTransport()
    const recebidos: SignalCommand[] = []
    buildApi(transport).signal.onCommand((command) => recebidos.push(command))

    subscriptions.get(SIGNAL_COMMAND_CHANNEL)?.({ type: 'start', engineId: 'local', streaming: false })
    expect(recebidos).toEqual([{ type: 'start', engineId: 'local', streaming: false }])
  })

  it('devolve a função que cancela a inscrição', () => {
    const { transport, unsubscribe } = makeTransport()
    const cancelar = buildApi(transport).signal.onCommand(() => {})
    cancelar()
    expect(unsubscribe).toHaveBeenCalledOnce()
  })
})

describe('inscrição do setup', () => {
  it('onStatus escuta o canal de progresso e entrega o payload', () => {
    const { transport, subscriptions } = makeTransport()
    const recebidos: SetupStatus[] = []
    buildApi(transport).setup.onStatus((status) => recebidos.push(status))

    const progresso: SetupStatus = {
      phase: 'downloading',
      progress: { receivedBytes: 100, totalBytes: 1000, percent: 10 }
    }
    subscriptions.get(SETUP_STATUS_CHANNEL)?.(progresso)
    expect(recebidos).toEqual([progresso])
  })

  it('não escuta o canal do sinal — dois assinantes no mesmo canal se atropelam', () => {
    const { transport, subscriptions } = makeTransport()
    buildApi(transport).setup.onStatus(() => {})
    expect(subscriptions.has(SIGNAL_COMMAND_CHANNEL)).toBe(false)
  })
})
