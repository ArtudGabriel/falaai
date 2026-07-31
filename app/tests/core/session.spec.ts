import { describe, expect, it } from 'vitest'
import {
  createSession,
  MIN_PTT_MS,
  type CancelReason,
  type SessionSnapshot
} from '../../src/core/session'

/**
 * Relógio controlado. A máquina inteira depende de tempo, e esperar de verdade
 * tornaria a suíte lenta e não-determinística.
 */
function harness() {
  let clock = 1000
  const log: string[] = []
  let lastCancel: CancelReason | null = null
  let lastFinish: SessionSnapshot | null = null

  const session = createSession({
    now: () => clock,
    onStart: (s) => log.push(`start:${s.mode}:${s.trigger}`),
    onFinish: (s) => { lastFinish = s; log.push('finish') },
    onCancel: (_s, reason) => { lastCancel = reason; log.push(`cancel:${reason}`) },
    onPause: () => log.push('pause'),
    onResume: () => log.push('resume'),
    onChunk: (_s, text) => log.push(`chunk:${text}`),
    onIgnored: (e) => log.push(`ignored:${e.type}@${e.state}`)
  })

  return {
    session,
    log,
    advance: (ms: number) => { clock += ms },
    cancelReason: () => lastCancel,
    finishSnapshot: () => lastFinish
  }
}

describe('sessão curta — toggle', () => {
  it('alterna entre gravar e processar', () => {
    const h = harness()
    h.session.handle({ type: 'toggle' })
    expect(h.session.state()).toBe('recording')

    h.advance(2000)
    h.session.handle({ type: 'toggle' })
    expect(h.session.state()).toBe('processing')
    expect(h.finishSnapshot()?.durationMs).toBe(2000)

    h.session.handle({ type: 'result' })
    expect(h.session.state()).toBe('idle')
  })

  it('falha volta pro estado ocioso, sem travar o app', () => {
    const h = harness()
    h.session.handle({ type: 'toggle' })
    h.session.handle({ type: 'finish' })
    h.session.handle({ type: 'failure' })
    expect(h.session.state()).toBe('idle')
  })
})

describe('push-to-talk', () => {
  it('duração suficiente finaliza', () => {
    const h = harness()
    h.session.handle({ type: 'pttDown' })
    h.advance(MIN_PTT_MS + 50)
    h.session.handle({ type: 'pttUp' })
    expect(h.session.state()).toBe('processing')
    expect(h.cancelReason()).toBeNull()
  })

  it('toque acidental cancela em vez de transcrever ruído', () => {
    const h = harness()
    h.session.handle({ type: 'pttDown' })
    h.advance(MIN_PTT_MS - 100)
    h.session.handle({ type: 'pttUp' })
    expect(h.session.state()).toBe('idle')
    expect(h.cancelReason()).toBe('tooShort')
  })

  it('soltar PTT não encerra uma sessão iniciada por toggle', () => {
    const h = harness()
    h.session.handle({ type: 'toggle' })
    h.session.handle({ type: 'pttUp' })
    expect(h.session.state()).toBe('recording')
    expect(h.log).toContain('ignored:pttUp@recording')
  })
})

describe('Esc — a divergência entre os modos', () => {
  it('ditado curto: descarta', () => {
    const h = harness()
    h.session.handle({ type: 'toggle' })
    h.session.handle({ type: 'escape' })
    expect(h.session.state()).toBe('idle')
    expect(h.cancelReason()).toBe('escape')
  })

  it('modo longo: PAUSA e preserva os trechos', () => {
    // Regra de negócio: a mesma tecla que salva de um ditado errado destruiria
    // 40 minutos de reunião.
    const h = harness()
    h.session.handle({ type: 'start', mode: 'longform' })
    h.session.handle({ type: 'chunk', text: 'primeiro trecho' })
    h.session.handle({ type: 'escape' })

    expect(h.session.state()).toBe('paused')
    expect(h.cancelReason()).toBeNull()
    expect(h.session.accumulatedText()).toBe('primeiro trecho')
  })

  it('modo longo: Esc repetido continua sem descartar', () => {
    const h = harness()
    h.session.handle({ type: 'start', mode: 'longform' })
    h.session.handle({ type: 'chunk', text: 'trecho' })
    h.session.handle({ type: 'escape' })
    h.session.handle({ type: 'escape' })
    expect(h.session.state()).toBe('paused')
    expect(h.session.accumulatedText()).toBe('trecho')
  })

  it('modo longo: descartar explícito descarta', () => {
    const h = harness()
    h.session.handle({ type: 'start', mode: 'longform' })
    h.session.handle({ type: 'chunk', text: 'trecho' })
    h.session.handle({ type: 'discard' })
    expect(h.session.state()).toBe('idle')
    expect(h.cancelReason()).toBe('discarded')
  })
})

describe('modo longo — duração e trechos', () => {
  it('pausa não entra na duração falada', () => {
    const h = harness()
    h.session.handle({ type: 'start', mode: 'longform' })
    h.advance(5000)
    h.session.handle({ type: 'pause' })

    h.advance(60_000) // uma pausa longa
    expect(h.session.durationMs()).toBe(5000)

    h.session.handle({ type: 'resume' })
    h.advance(3000)
    h.session.handle({ type: 'finish' })
    expect(h.finishSnapshot()?.durationMs).toBe(8000)
  })

  it('trecho vazio é descartado', () => {
    const h = harness()
    h.session.handle({ type: 'start', mode: 'longform' })
    h.session.handle({ type: 'chunk', text: 'a reunião começou' })
    h.session.handle({ type: 'chunk', text: '   ' })
    h.session.handle({ type: 'chunk', text: 'segundo assunto' })
    expect(h.session.chunks()).toHaveLength(2)
  })

  it('texto acumulado junta com espaço, sem inventar parágrafo', () => {
    const h = harness()
    h.session.handle({ type: 'start', mode: 'longform' })
    h.session.handle({ type: 'chunk', text: 'a reunião começou' })
    h.session.handle({ type: 'chunk', text: 'segundo assunto' })
    expect(h.session.accumulatedText()).toBe('a reunião começou segundo assunto')
  })

  it('chunks() devolve cópia — quem lê não corrompe a sessão', () => {
    const h = harness()
    h.session.handle({ type: 'start', mode: 'longform' })
    h.session.handle({ type: 'chunk', text: 'um' })
    h.session.chunks().push('injetado')
    expect(h.session.chunks()).toEqual(['um'])
  })
})

describe('eventos fora de hora', () => {
  it('pttUp em ocioso é registrado, não aplicado', () => {
    const h = harness()
    expect(h.session.handle({ type: 'pttUp' })).toBe(false)
    expect(h.session.state()).toBe('idle')
    expect(h.log).toContain('ignored:pttUp@idle')
  })

  it('atalho durante o processamento não inicia sessão nova', () => {
    const h = harness()
    h.session.handle({ type: 'toggle' })
    h.session.handle({ type: 'finish' })
    h.session.handle({ type: 'toggle' })
    expect(h.session.state()).toBe('processing')
  })
})

describe('introspecção', () => {
  it('expõe o que é possível em cada estado', () => {
    const h = harness()
    expect(h.session.allowedEvents()).toEqual(['toggle', 'pttDown', 'start'])
    h.session.handle({ type: 'toggle' })
    expect(h.session.allowedEvents()).toContain('pause')
  })

  it('allowedEvents devolve cópia', () => {
    const h = harness()
    h.session.allowedEvents().push('failure')
    expect(h.session.allowedEvents()).toEqual(['toggle', 'pttDown', 'start'])
  })
})
