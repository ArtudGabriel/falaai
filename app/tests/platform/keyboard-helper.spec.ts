import { describe, expect, it, vi } from 'vitest'
import {
  parseHelperLine,
  startKeyboardHelper,
  type KeyboardHelperOptions
} from '../../src/platform/keyboard-helper'
import type { ChildLike, Supervisor, SupervisorOptions } from '../../src/platform/process-supervisor'
import type { SessionEvent } from '../../src/core/session'

const filhoInerte: ChildLike = {
  stdout: { on: () => {} },
  stdin: { write: () => {} },
  on: () => {},
  kill: () => {}
}

/** Supervisor falso: guarda os callbacks para o teste dirigir. */
function supervisorFalso() {
  const escritos: string[] = []
  let vivo = true
  let capturado: SupervisorOptions | null = null

  const supervise = (options: SupervisorOptions): Supervisor => {
    capturado = options
    // O de verdade chama `onUp` de forma SÍNCRONA aqui — reproduzir isso é o que
    // exercita a zona morta temporal.
    options.onUp?.(0)
    return {
      alive: () => vivo,
      attempts: () => 0,
      write: (data) => escritos.push(data),
      stop: () => { vivo = false }
    }
  }

  return {
    supervise,
    escritos,
    linha: (texto: string) => capturado?.onLine?.(texto),
    subir: (tentativa: number) => capturado?.onUp?.(tentativa),
    desistir: (motivo: string) => capturado?.onGaveUp?.(motivo, 5)
  }
}

function montar(extra: Partial<KeyboardHelperOptions> = {}) {
  const s = supervisorFalso()
  const eventos: SessionEvent[] = []
  const semPermissao = vi.fn()
  const desistiu = vi.fn()
  const desconhecida = vi.fn()

  const helper = startKeyboardHelper({
    spawn: () => filhoInerte,
    supervise: s.supervise,
    onSessionEvent: (event) => eventos.push(event),
    onNoPermission: semPermissao,
    onGaveUp: desistiu,
    onUnknownLine: desconhecida,
    ...extra
  })

  return { helper, eventos, semPermissao, desistiu, desconhecida, ...s }
}

describe('parseHelperLine', () => {
  it.each([
    ['{"event":"toggle"}', 'toggle'],
    ['{"event":"ptt_down"}', 'ptt_down'],
    ['{"event":"no_permission"}', 'no_permission']
  ])('reconhece %s', (linha, esperado) => {
    expect(parseHelperLine(linha)).toBe(esperado)
  })

  it.each([
    ['json quebrado', '{"event":'],
    ['sem campo event', '{"outra":"coisa"}'],
    ['event não-string', '{"event":42}'],
    ['sinal desconhecido', '{"event":"dancar"}'],
    ['linha vazia', '']
  ])('devolve null para %s', (_rotulo, linha) => {
    expect(parseHelperLine(linha)).toBeNull()
  })
})

describe('tradução para eventos de sessão', () => {
  it.each([
    ['toggle', 'toggle'],
    ['ptt_down', 'pttDown'],
    ['ptt_up', 'pttUp'],
    ['ptt_abort', 'pttAbort'],
    ['escape', 'escape']
  ])('%s vira %s', (sinal, tipo) => {
    const c = montar()
    c.linha(`{"event":"${sinal}"}`)
    expect(c.eventos[0]?.type).toBe(tipo)
  })

  it('só quem INICIA sessão carrega o modo', () => {
    const c = montar({ mode: () => 'longform' })
    c.linha('{"event":"toggle"}')
    c.linha('{"event":"pttUp"}')
    c.linha('{"event":"ptt_up"}')

    expect(c.eventos[0]).toEqual({ type: 'toggle', mode: 'longform' })
    expect(c.eventos[1]).toEqual({ type: 'pttUp' })
  })

  it("'ready' não vira evento de sessão", () => {
    const c = montar()
    c.linha('{"event":"ready"}')
    expect(c.eventos).toEqual([])
  })

  it('permissão recusada tem caminho próprio', () => {
    const c = montar()
    c.linha('{"event":"no_permission"}')
    expect(c.semPermissao).toHaveBeenCalledOnce()
    expect(c.eventos).toEqual([])
  })

  it('linha inválida é registrada e NÃO derruba nada', () => {
    // O helper roda o tempo todo; uma linha estranha não vale perder os atalhos.
    const c = montar()
    expect(() => c.linha('lixo aqui')).not.toThrow()
    expect(c.desconhecida).toHaveBeenCalledWith('lixo aqui')
    expect(c.eventos).toEqual([])
  })
})

describe('estado de gravação', () => {
  it('setRecording escreve no helper', () => {
    const c = montar()
    c.helper.setRecording(true)
    expect(c.escritos).toContain('state on\n')
    c.helper.setRecording(false)
    expect(c.escritos).toContain('state off\n')
  })

  it('o helper reiniciado recebe o estado de novo', () => {
    // Ele nasce sem saber que havia um ditado em curso.
    const c = montar()
    c.helper.setRecording(true)
    const antes = c.escritos.length

    c.subir(1)
    expect(c.escritos.slice(antes)).toEqual(['state on\n'])
  })

  it('sem gravação em curso, o reinício não reenvia nada', () => {
    const c = montar()
    const antes = c.escritos.length
    c.subir(1)
    expect(c.escritos.slice(antes)).toEqual([])
  })

  it('o boot síncrono não explode — zona morta temporal', () => {
    // O supervisor de verdade chama `onUp` DURANTE a própria construção, quando
    // a referência a ele ainda não existe.
    expect(() => montar()).not.toThrow()
  })
})

describe('desistência', () => {
  it('avisa quando o helper não volta mais', () => {
    // A partir daqui nenhum atalho funciona e o app continua aberto parecendo
    // saudável. É o sintoma que este aviso existe para quebrar.
    const c = montar()
    c.desistir('não consegui executar: ENOENT')
    expect(c.desistiu).toHaveBeenCalledWith('não consegui executar: ENOENT')
  })

  it('stop encerra e alive passa a false', () => {
    const c = montar()
    expect(c.helper.alive()).toBe(true)
    c.helper.stop()
    expect(c.helper.alive()).toBe(false)
  })
})
