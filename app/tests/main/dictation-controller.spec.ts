import { describe, expect, it, vi } from 'vitest'
import {
  CANCEL_LINGER_MS,
  createDictationController,
  RESULT_LINGER_MS,
  type ControllerDeps
} from '../../src/main/dictation-controller'
import type { SignalCommand } from '../../src/shared/ipc-contract'
import type { SessionSnapshot } from '../../src/core/session'
import type { TranscriptionOutcome } from '../../src/core/engines/transcription-service'

const AUDIO = new Uint8Array([1, 2, 3])

const INSTANTANEO: SessionSnapshot = {
  state: 'processing', mode: 'dictation', trigger: 'toggle', durationMs: 4000, chunks: []
}

interface Ajustes {
  resultado?: TranscriptionOutcome
  colouCom?: boolean
  colarExplode?: boolean
  frontAppExplode?: boolean
}

function montar(ajustes: Ajustes = {}) {
  const comandos: SignalCommand[] = []
  const agendados: Array<() => void> = []
  const copiados: string[] = []
  const gravacao: boolean[] = []
  const despachados: string[] = []
  let visivel = false
  let alto = false

  const transcrever = vi.fn(async (): Promise<TranscriptionOutcome> =>
    ajustes.resultado ?? { ok: true, text: 'bom dia', rawText: 'bom dia', engineId: 'local', trace: [], fellBackFrom: [] }
  )

  const colar = vi.fn(async () => {
    if (ajustes.colarExplode === true) throw new Error('SendInput bloqueado')
    return ajustes.colouCom ?? true
  })

  const deps: ControllerDeps = {
    signal: (command) => comandos.push(command),
    showSignal: () => { visivel = true },
    hideSignal: () => { visivel = false },
    resizeSignal: (tall) => { alto = tall },
    setHelperRecording: (on) => gravacao.push(on),
    frontApp: async () => {
      if (ajustes.frontAppExplode === true) throw new Error('helper morto')
      return 'Chrome'
    },
    transcribe: transcrever,
    paste: colar,
    copy: (text) => copiados.push(text),
    engineInfo: () => ({ id: 'local', streaming: false }),
    schedule: (fn) => agendados.push(fn),
    dispatch: (event) => despachados.push(event.type)
  }

  return {
    controller: createDictationController(deps),
    comandos,
    copiados,
    gravacao,
    despachados,
    transcrever,
    colar,
    visivel: () => visivel,
    alto: () => alto,
    agendados,
    dispararAgendados: () => { for (const fn of agendados.splice(0)) fn() },
    tipos: () => comandos.map((c) => c.type)
  }
}

describe('início do ditado', () => {
  it('mostra o sinal e avisa o helper', () => {
    const c = montar()
    c.controller.onStart(INSTANTANEO)

    expect(c.visivel()).toBe(true)
    expect(c.gravacao).toEqual([true])
    expect(c.comandos[0]).toEqual({ type: 'start', engineId: 'local', streaming: false, mode: 'dictation' })
  })

  it('volta à altura baixa a cada novo ditado', () => {
    // Sem isto, o ditado seguinte ao "não pôde colar" abriria com a janela alta.
    const c = montar({ colouCom: false })
    c.controller.onStart(INSTANTANEO)
    c.controller.submitAudio(AUDIO)
    void c.controller.onFinish(INSTANTANEO)

    c.controller.onStart(INSTANTANEO)
    expect(c.alto()).toBe(false)
  })
})

describe('caminho feliz', () => {
  it('processa, cola e some sozinho', async () => {
    const c = montar()
    c.controller.onStart(INSTANTANEO)
    c.controller.submitAudio(AUDIO)
    await c.controller.onFinish(INSTANTANEO)

    expect(c.tipos()).toEqual(['start', 'stop', 'processing', 'result'])
    expect(c.colar).toHaveBeenCalledWith('bom dia')
    expect(c.gravacao).toEqual([true, false])

    // A janela só some depois do intervalo — sumir na hora seria um piscar.
    expect(c.visivel()).toBe(true)
    c.dispararAgendados()
    expect(c.visivel()).toBe(false)
  })

  it('o intervalo de permanência é o declarado', () => {
    expect(RESULT_LINGER_MS).toBeGreaterThan(0)
    expect(CANCEL_LINGER_MS).toBeGreaterThan(RESULT_LINGER_MS)
  })

  it('lê o app em foco ANTES de transcrever', async () => {
    // Depois da transcrição a pessoa pode ter trocado de janela, e o histórico
    // registraria o destino errado.
    const c = montar()
    c.controller.onStart(INSTANTANEO)
    c.controller.submitAudio(AUDIO)
    await c.controller.onFinish(INSTANTANEO)

    expect(c.transcrever).toHaveBeenCalledWith(
      expect.objectContaining({ targetApp: 'Chrome', durationMs: 4000 })
    )
  })

  it('helper morto não impede o ditado — só perde o destino', async () => {
    const c = montar({ frontAppExplode: true })
    c.controller.onStart(INSTANTANEO)
    c.controller.submitAudio(AUDIO)
    await c.controller.onFinish(INSTANTANEO)

    expect(c.transcrever).toHaveBeenCalledWith(expect.not.objectContaining({ targetApp: expect.anything() }))
    expect(c.tipos()).toContain('result')
  })
})

describe('quando não dá para colar', () => {
  it('copia, cresce a janela e NÃO some sozinha', async () => {
    // Sem o texto na tela, o ditado se perde. Aqui a janela precisa esperar.
    const c = montar({ colouCom: false })
    c.controller.onStart(INSTANTANEO)
    c.controller.submitAudio(AUDIO)
    await c.controller.onFinish(INSTANTANEO)

    expect(c.copiados).toEqual(['bom dia'])
    expect(c.alto()).toBe(true)
    expect(c.comandos.at(-1)).toMatchObject({ type: 'result', pasted: false })
    expect(c.agendados).toHaveLength(0)
    expect(c.visivel()).toBe(true)
  })

  it('colagem que EXPLODE é tratada como não colou', async () => {
    const c = montar({ colarExplode: true })
    c.controller.onStart(INSTANTANEO)
    c.controller.submitAudio(AUDIO)
    await c.controller.onFinish(INSTANTANEO)

    expect(c.copiados).toEqual(['bom dia'])
    expect(c.comandos.at(-1)).toMatchObject({ pasted: false })
  })
})

describe('silêncio', () => {
  it('some sem dizer nada', async () => {
    // A pessoa apertou o atalho e não falou. Avisar isso seria informar o óbvio
    // com uma janela na cara dela.
    const c = montar({
      resultado: { ok: true, text: '', rawText: '', engineId: 'local', trace: [], fellBackFrom: [] }
    })
    c.controller.onStart(INSTANTANEO)
    c.controller.submitAudio(AUDIO)
    await c.controller.onFinish(INSTANTANEO)

    expect(c.visivel()).toBe(false)
    expect(c.tipos()).not.toContain('result')
    expect(c.despachados).toContain('result')
  })
})

describe('falha na transcrição', () => {
  it('mostra o motivo do PRIMEIRO motor, não o resumo genérico', async () => {
    const c = montar({
      resultado: {
        ok: false,
        reason: 'nenhum motor conseguiu transcrever (2 tentativas)',
        attempts: [
          { engineId: 'gemini', reason: 'cota esgotada (1500/1500)' },
          { engineId: 'local', reason: 'HTTP 500' }
        ]
      }
    })
    c.controller.onStart(INSTANTANEO)
    c.controller.submitAudio(AUDIO)
    await c.controller.onFinish(INSTANTANEO)

    expect(c.comandos.at(-1)).toEqual({ type: 'failed', reason: 'cota esgotada (1500/1500)' })
    expect(c.despachados).toContain('failure')
  })

  it('a janela FICA na tela — a pessoa precisa saber que perdeu o ditado', async () => {
    const c = montar({ resultado: { ok: false, reason: 'deu ruim', attempts: [] } })
    c.controller.onStart(INSTANTANEO)
    c.controller.submitAudio(AUDIO)
    await c.controller.onFinish(INSTANTANEO)

    expect(c.visivel()).toBe(true)
    expect(c.agendados).toHaveLength(0)
  })
})

describe('cancelamento', () => {
  it('mostra o aviso e some depois do intervalo', () => {
    const c = montar()
    c.controller.onStart(INSTANTANEO)
    c.controller.onCancel(INSTANTANEO, 'escape')

    expect(c.comandos.at(-1)).toEqual({ type: 'cancel' })
    expect(c.gravacao).toEqual([true, false])
    expect(c.visivel()).toBe(true)
    c.dispararAgendados()
    expect(c.visivel()).toBe(false)
  })

  it('toque acidental no PTT some CALADO', () => {
    // Mostrar "cancelado" para quem só encostou na tecla é ruído puro.
    const c = montar()
    c.controller.onStart(INSTANTANEO)
    c.controller.onCancel(INSTANTANEO, 'tooShort')

    expect(c.visivel()).toBe(false)
    expect(c.tipos()).not.toContain('cancel')
  })

  it('cancelar descarta áudio pendente', async () => {
    const c = montar()
    c.controller.onStart(INSTANTANEO)
    c.controller.submitAudio(AUDIO)
    c.controller.onCancel(INSTANTANEO, 'escape')

    await c.controller.onFinish(INSTANTANEO)
    expect(c.transcrever).not.toHaveBeenCalled()
  })
})

describe('corrida entre o fim da sessão e a chegada do áudio', () => {
  // O renderer fecha o gravador de forma assíncrona: a ordem varia.

  it('áudio ANTES do fim: transcreve no onFinish', async () => {
    const c = montar()
    c.controller.onStart(INSTANTANEO)
    c.controller.submitAudio(AUDIO)
    await c.controller.onFinish(INSTANTANEO)
    expect(c.transcrever).toHaveBeenCalledOnce()
  })

  it('áudio DEPOIS do fim: o onFinish espera e o submit continua', async () => {
    const c = montar()
    c.controller.onStart(INSTANTANEO)
    await c.controller.onFinish(INSTANTANEO)
    expect(c.transcrever).not.toHaveBeenCalled()

    c.controller.submitAudio(AUDIO)
    await vi.waitFor(() => expect(c.transcrever).toHaveBeenCalledOnce())
  })

  it('áudio que chega sem sessão nenhuma não dispara transcrição', async () => {
    const c = montar()
    c.controller.submitAudio(AUDIO)
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(c.transcrever).not.toHaveBeenCalled()
  })
})

describe('último texto entregue', () => {
  it('fica guardado para o desfazer', async () => {
    const c = montar()
    expect(c.controller.lastText()).toBeNull()

    c.controller.onStart(INSTANTANEO)
    c.controller.submitAudio(AUDIO)
    await c.controller.onFinish(INSTANTANEO)

    expect(c.controller.lastText()).toBe('bom dia')
  })
})

describe('o renderer precisa saber parar e soltar o microfone', () => {
  it('onFinish manda "stop" ANTES de qualquer outra coisa', async () => {
    // Pelo atalho, quem soube que o ditado acabou foi o helper de teclado, que
    // fala com o main — não com o renderer. Sem este comando o gravador fica
    // ligado para sempre, o áudio nunca chega, e o ditado some sem erro.
    const c = montar()
    c.controller.onStart(INSTANTANEO)
    const antes = c.comandos.length

    await c.controller.onFinish(INSTANTANEO)

    expect(c.comandos[antes]).toEqual({ type: 'stop' })
  })

  it('"stop" vem antes de "processing"', async () => {
    // A ordem importa: "processing" troca a tela. Se chegasse primeiro, o
    // componente já teria trocado de estado quando o pedido de parar chegasse.
    const c = montar()
    c.controller.onStart(INSTANTANEO)
    c.controller.submitAudio(AUDIO)
    await c.controller.onFinish(INSTANTANEO)

    const tipos = c.tipos()
    expect(tipos.indexOf('stop')).toBeLessThan(tipos.indexOf('processing'))
  })

  it('o caminho do botão ✓ recebe o mesmo "stop"', async () => {
    // O renderer já parou sozinho nesse caminho. Mandar assim mesmo é o que faz
    // os dois caminhos terem exatamente a mesma sequência de comandos.
    const c = montar()
    c.controller.onStart(INSTANTANEO)
    c.controller.submitAudio(AUDIO)
    await c.controller.onFinish(INSTANTANEO)

    expect(c.tipos()).toContain('stop')
  })

  it('toda vez que a janela some, o renderer é avisado com "close"', async () => {
    // Esconder a janela não desmonta o React: sem o aviso o MediaStream continua
    // aberto e o Windows mostra o indicador de microfone em uso o tempo todo.
    const c = montar()
    c.controller.onStart(INSTANTANEO)
    c.controller.submitAudio(AUDIO)
    await c.controller.onFinish(INSTANTANEO)

    expect(c.visivel()).toBe(true)
    expect(c.tipos()).not.toContain('close')

    c.dispararAgendados()

    expect(c.visivel()).toBe(false)
    expect(c.tipos()).toContain('close')
  })

  it('silêncio esconde a janela e também manda "close"', async () => {
    const c = montar({
      resultado: { ok: true, text: '', rawText: '', engineId: 'local', trace: [], fellBackFrom: [] }
    })
    c.controller.onStart(INSTANTANEO)
    c.controller.submitAudio(AUDIO)
    await c.controller.onFinish(INSTANTANEO)

    expect(c.visivel()).toBe(false)
    expect(c.tipos()).toContain('close')
  })

  it('cancelamento silencioso (tooShort) manda "close"', () => {
    const c = montar()
    c.controller.onStart(INSTANTANEO)
    c.controller.onCancel(INSTANTANEO, 'tooShort')

    expect(c.visivel()).toBe(false)
    expect(c.tipos()).toContain('close')
  })

  it('cancelamento visível manda "close" só quando a janela some', () => {
    const c = montar()
    c.controller.onStart(INSTANTANEO)
    c.controller.onCancel(INSTANTANEO, 'escape')

    expect(c.tipos()).toContain('cancel')
    expect(c.tipos()).not.toContain('close')

    c.dispararAgendados()
    expect(c.tipos()).toContain('close')
  })

  it('"não pôde colar" NÃO manda "close" — a janela fica na tela', async () => {
    // O texto é a única cópia visível do ditado. Fechar aqui o perderia.
    const c = montar({ colouCom: false })
    c.controller.onStart(INSTANTANEO)
    c.controller.submitAudio(AUDIO)
    await c.controller.onFinish(INSTANTANEO)

    expect(c.visivel()).toBe(true)
    expect(c.tipos()).not.toContain('close')
  })
})
