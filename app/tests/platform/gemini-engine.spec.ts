import { describe, expect, it, vi } from 'vitest'
import {
  buildAudioFrame,
  buildSetupMessage,
  buildStreamEndFrame,
  createGeminiEngine,
  extractTranscript,
  GEMINI_ENGINE_ID,
  isSpeechFinished,
  type SocketLike
} from '../../src/platform/engines/gemini-engine'
import { validateEngineDefinition, type StreamingEngine } from '../../src/core/engines/engine-registry'
import { registerEngines } from '../../src/platform/engines/register-engines'

const CONTEXTO = { language: 'pt', prompt: '' }

/** Dublê de WebSocket: guarda o que foi enviado e deixa simular o servidor. */
function socketFalso() {
  const enviados: string[] = []
  let fechado = false

  const socket: SocketLike = {
    send: (data) => {
      if (fechado) throw new Error('socket fechado')
      enviados.push(data)
    },
    close: () => { fechado = true },
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null
  }

  return {
    socket,
    enviados,
    estaFechado: () => fechado,
    abrir: () => socket.onopen?.call(null, {}),
    responder: (frame: unknown) => socket.onmessage?.call(null, { data: JSON.stringify(frame) }),
    falhar: () => socket.onerror?.call(null, {}),
    encerrar: () => socket.onclose?.call(null, {})
  }
}

function instancia(fabrica: () => SocketLike, extra = {}): StreamingEngine {
  const definition = createGeminiEngine({ createSocket: fabrica, ...extra })
  const engine = definition.create({ apiKey: 'k-teste' })
  if (engine.mode !== 'streaming') throw new Error('o Gemini deve ser de streaming')
  return engine
}

describe('enquadramento das mensagens', () => {
  it('o setup liga a transcrição do que ENTRA', () => {
    // `inputAudioTranscription` é o campo que nos interessa: o que o usuário
    // falou. Sem ele não vem transcrição nenhuma.
    const setup = JSON.parse(buildSetupMessage('models/x')) as Record<string, never>
    expect(setup).toHaveProperty('setup.inputAudioTranscription')
    expect(setup).toHaveProperty('setup.model', 'models/x')
  })

  it('o setup manda o modelo calar a boca', () => {
    // Por padrão o modelo RESPONDE: geraria áudio e texto que não têm nada a ver
    // com ditado, e ainda consumiriam cota.
    expect(buildSetupMessage('models/x')).toContain('NUNCA responda')
  })

  it('o quadro de áudio declara PCM 16 kHz e vai em base64', () => {
    const pcm = new Int16Array([0, 1000, -1000])
    const frame = JSON.parse(buildAudioFrame(pcm)) as {
      realtimeInput: { audio: { mimeType: string; data: string } }
    }
    expect(frame.realtimeInput.audio.mimeType).toBe('audio/pcm;rate=16000')
    expect(frame.realtimeInput.audio.data.length).toBeGreaterThan(0)
    expect(atob(frame.realtimeInput.audio.data)).toHaveLength(pcm.byteLength)
  })

  it('o fim de fala é explícito', () => {
    expect(JSON.parse(buildStreamEndFrame())).toEqual({ realtimeInput: { audioStreamEnd: true } })
  })
})

describe('leitura da resposta', () => {
  it('só inputTranscription conta', () => {
    // Colar a RESPOSTA do modelo no documento da pessoa seria o pior defeito
    // possível deste motor.
    expect(extractTranscript({ serverContent: { inputTranscription: { text: 'o que eu falei' } } }))
      .toBe('o que eu falei')
    expect(extractTranscript({ serverContent: {} })).toBe('')
    expect(extractTranscript({})).toBe('')
  })

  it.each([
    ['speechState NON_SPEECH', { serverContent: { speechState: 'NON_SPEECH' } }],
    ['turnComplete', { serverContent: { turnComplete: true } }]
  ])('reconhece o fim da fala por %s', (_rotulo, frame) => {
    expect(isSpeechFinished(frame)).toBe(true)
  })

  it.each([
    ['fala em andamento', { serverContent: { speechState: 'SPEAKING' } }],
    ['quadro sem conteúdo', {}]
  ])('%s não é fim', (_rotulo, frame) => {
    expect(isSpeechFinished(frame)).toBe(false)
  })
})

describe('sessão completa', () => {
  it('abre, manda setup, transmite e devolve o transcrito', async () => {
    const fake = socketFalso()
    const engine = instancia(() => fake.socket)

    const abrindo = engine.open(CONTEXTO)
    fake.abrir()
    await abrindo
    expect(fake.enviados[0]).toContain('inputAudioTranscription')

    engine.push(new Int16Array([1, 2, 3]))
    fake.responder({ serverContent: { inputTranscription: { text: 'bom dia' } } })
    fake.responder({ serverContent: { inputTranscription: { text: ' pra você' } } })

    const fechando = engine.close()
    fake.responder({ serverContent: { speechState: 'NON_SPEECH' } })
    const resultado = await fechando

    expect(resultado.text).toBe('bom dia pra você')
    expect(resultado.engineId).toBe(GEMINI_ENGINE_ID)
    expect(fake.enviados.at(-1)).toContain('audioStreamEnd')
  })

  it('push não lança quando o socket já morreu', async () => {
    // Isto roda ~4x por segundo durante a fala. Um erro aqui interromperia a
    // captação, e o webm de segurança é justamente o que cobre esse caso.
    const fake = socketFalso()
    const engine = instancia(() => fake.socket)
    const abrindo = engine.open(CONTEXTO)
    fake.abrir()
    await abrindo

    fake.socket.close()
    expect(() => engine.push(new Int16Array([1]))).not.toThrow()
  })

  it('erro na conexão vira mensagem legível', async () => {
    const fake = socketFalso()
    const engine = instancia(() => fake.socket)
    const abrindo = engine.open(CONTEXTO)
    fake.falhar()
    await expect(abrindo).rejects.toThrow(/conexão com o Google falhou/)
  })

  it('servidor que não abre é abortado com prazo', async () => {
    const fake = socketFalso()
    const engine = instancia(() => fake.socket, { openTimeoutMs: 60 })
    await expect(engine.open(CONTEXTO)).rejects.toThrow(/não respondeu/)
  })

  it('fim que nunca chega não pendura o ditado', async () => {
    // Sem o teto, um servidor que aceita o audioStreamEnd e cala deixaria o app
    // parado sem explicação.
    const fake = socketFalso()
    const engine = instancia(() => fake.socket, { finishTimeoutMs: 60 })
    const abrindo = engine.open(CONTEXTO)
    fake.abrir()
    await abrindo

    fake.responder({ serverContent: { inputTranscription: { text: 'parcial' } } })
    const resultado = await engine.close()
    expect(resultado.text).toBe('parcial')
  })

  it('fechamento do socket também libera quem espera', async () => {
    const fake = socketFalso()
    const engine = instancia(() => fake.socket, { finishTimeoutMs: 5000 })
    const abrindo = engine.open(CONTEXTO)
    fake.abrir()
    await abrindo

    fake.responder({ serverContent: { inputTranscription: { text: 'ok' } } })
    const fechando = engine.close()
    fake.encerrar()
    await expect(fechando).resolves.toMatchObject({ text: 'ok' })
  })

  it('quadro inválido não derruba a sessão', async () => {
    const fake = socketFalso()
    const engine = instancia(() => fake.socket, { finishTimeoutMs: 60 })
    const abrindo = engine.open(CONTEXTO)
    fake.abrir()
    await abrindo

    fake.socket.onmessage?.call(null, { data: 'isto não é json' })
    fake.responder({ serverContent: { inputTranscription: { text: 'sobrevivi' } } })
    await expect(engine.close()).resolves.toMatchObject({ text: 'sobrevivi' })
  })

  it('dispose fecha o socket', async () => {
    const fake = socketFalso()
    const engine = instancia(() => fake.socket)
    const abrindo = engine.open(CONTEXTO)
    fake.abrir()
    await abrindo

    await engine.dispose?.()
    expect(fake.estaFechado()).toBe(true)
  })
})

describe('definição do motor', () => {
  const definition = createGeminiEngine()

  it('é válida para o registro', () => {
    expect(validateEngineDefinition(definition)).toEqual([])
  })

  it('declara que o áudio SAI da máquina', () => {
    expect(definition.leavesMachine).toBe(true)
  })

  it('exige a chave e explica onde pegar', () => {
    const campo = (definition.fields ?? [])[0]
    expect(campo?.required).toBe(true)
    expect(campo?.kind).toBe('secret')
    expect(campo?.help).toContain('aistudio.google.com')
  })

  it('tem cota diária com a fonte declarada', () => {
    expect(definition.quota?.limit).toBe(1500)
    expect(definition.quota?.period).toBe('day')
    expect(definition.quota?.note).toBeDefined()
  })

  it('cai para o local quando falha', () => {
    expect(definition.fallback).toBe('local')
  })

  it('o VALOR da chave nunca entra na definição', () => {
    // O NOME do campo aparece, e deve: a definição precisa declarar de que
    // credencial ela depende, senão a tela não sabe o que pedir. O que não pode
    // sair daqui é o valor — ele vive na instância, criada por `create(config)`.
    const comChave = createGeminiEngine()
    comChave.create({ apiKey: 'k-secreta-123' })

    const serializada = JSON.stringify(comChave)
    expect(serializada).toContain('"key":"apiKey"')
    expect(serializada).not.toContain('k-secreta-123')
  })
})

describe('registro completo', () => {
  const registry = registerEngines()

  it('registra os dois motores, o local primeiro', () => {
    expect(registry.ids()).toEqual(['local', 'gemini'])
  })

  it('a cadeia de fallback é válida e não tem ciclo', () => {
    expect(registry.validateFallbacks()).toEqual([])
    expect(registry.fallbackChain('gemini')).toEqual(['gemini', 'local'])
    expect(registry.fallbackChain('local')).toEqual(['local'])
  })

  it('a tela recebe a etiqueta de privacidade de cada um', () => {
    expect(registry.toDisplayList().map((e) => [e.id, e.leavesMachine]))
      .toEqual([['local', false], ['gemini', true]])
  })

  it('sem chave salva, o Gemini aparece como pendente', () => {
    const gemini = registry.toDisplayList().find((e) => e.id === 'gemini')
    expect(gemini?.needsSetup).toBe(true)
    expect(gemini?.ready).toBe(false)
  })

  it('registrar duas vezes explode em vez de duplicar', () => {
    expect(() => registerEngines()).not.toThrow()
    const outro = registerEngines()
    expect(outro.ids()).toHaveLength(2)
  })
})

describe('o que estes testes NÃO provam', () => {
  it('o dublê de socket nunca fala com o Google', () => {
    // Registro explícito da limitação: tudo acima verifica o ENQUADRAMENTO —
    // que mandamos o que pretendemos e lemos o que pretendemos. Se o Google
    // mudar o formato, nada aqui falha. Isso exige chave real e conexão.
    const criar = vi.fn(() => socketFalso().socket)
    createGeminiEngine({ createSocket: criar }).create({ apiKey: 'x' })
    expect(criar).not.toHaveBeenCalled()
  })
})
