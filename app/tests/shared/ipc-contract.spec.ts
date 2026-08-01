import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  BRIDGE_KEY,
  INVOKE_CHANNELS,
  MEETING_STATE_CHANNEL,
  SEND_CHANNELS,
  SUMMARY_STATE_CHANNEL,
  SETUP_STATUS_CHANNEL,
  SIGNAL_COMMAND_CHANNEL
} from '../../src/shared/ipc-contract'

const CONTRACT_PATH = fileURLToPath(new URL('../../src/shared/ipc-contract.ts', import.meta.url))
const source = readFileSync(CONTRACT_PATH, 'utf8')

/**
 * Extrai os métodos declarados em cada `interface XxxApi`.
 *
 * Ler o próprio arquivo é o único jeito de checar isto: as interfaces são
 * apagadas na compilação, então não existe nada em runtime para comparar contra
 * a tabela de canais. E é justamente essa ausência que deixa a deriva passar.
 */
function apiMethods(): Map<string, string[]> {
  const result = new Map<string, string[]>()
  const blocks = source.matchAll(/export interface (\w+)Api \{([\s\S]*?)\n\}/g)
  for (const block of blocks) {
    const name = block[1] ?? ''
    // `FalaApi` é a interface agregadora: só lista as seções, não tem método.
    if (name === 'Fala') continue
    const methods = [...(block[2] ?? '').matchAll(/^\s{2}(\w+)(?:<[^>]*>)?\(/gm)].map((m) => m[1] ?? '')
    result.set(name.toLowerCase(), methods)
  }
  return result
}

/** Seções que o `FalaApi` expõe ao renderer, na ordem em que estão declaradas. */
function exposedSections(): string[] {
  const block = source.match(/export interface FalaApi \{([\s\S]*?)\n\}/)
  return [...(block?.[1] ?? '').matchAll(/readonly (\w+):/g)].map((m) => m[1] ?? '')
}

const METHODS = apiMethods()

describe('superfície da API', () => {
  it('toda interface de seção está exposta no FalaApi', () => {
    // Uma seção implementada e não exposta é código morto: o renderer não tem
    // como chamá-la, e nada avisa.
    expect(exposedSections().sort()).toEqual([...METHODS.keys()].sort())
  })

  it('as seções são as esperadas', () => {
    expect(exposedSections().sort())
      .toEqual([
        'engines', 'history', 'presets', 'sessions', 'settings',
        'setup', 'signal', 'snippets', 'vocabulary'
      ])
  })

  it('nenhuma seção está vazia', () => {
    for (const [secao, metodos] of METHODS) {
      expect(metodos.length, secao).toBeGreaterThan(0)
    }
  })
})

describe('canais x métodos — a guarda contra deriva', () => {
  // O risco concreto: o main registra 'vocabulary:list' e o preload chama
  // 'vocabulary:lst'. Não há erro de compilação nem de runtime — a promessa
  // simplesmente nunca resolve e a tela carrega para sempre.

  const declarados = new Set([...Object.keys(INVOKE_CHANNELS), ...Object.keys(SEND_CHANNELS)])

  // Inscrições não têm canal na tabela: o main EMPURRA por um canal próprio.
  // A tabela é explícita em vez de uma regra tipo "começa com on" porque um
  // método novo mal nomeado escaparia da regra sem ninguém notar.
  const INSCRICOES = new Map([
    ['signal.onCommand', SIGNAL_COMMAND_CHANNEL],
    ['setup.onStatus', SETUP_STATUS_CHANNEL],
    ['sessions.onMeetingState', MEETING_STATE_CHANNEL],
    ['sessions.onSummaryState', SUMMARY_STATE_CHANNEL]
  ])

  it('todo método que atravessa a fronteira tem canal', () => {
    const semCanal: string[] = []
    for (const [secao, metodos] of METHODS) {
      for (const metodo of metodos) {
        const chave = `${secao}.${metodo}`
        if (INSCRICOES.has(chave)) continue
        if (!declarados.has(chave)) semCanal.push(chave)
      }
    }
    expect(semCanal).toEqual([])
  })

  it('toda inscrição declarada aponta para um método que existe', () => {
    // O contrário da checagem acima: um canal de emissão cujo método sumiu vira
    // um `webContents.send` que ninguém escuta — silêncio, não erro.
    const orfas: string[] = []
    for (const chave of INSCRICOES.keys()) {
      const [secao, metodo] = chave.split('.')
      if (!(METHODS.get(secao ?? '') ?? []).includes(metodo ?? '')) orfas.push(chave)
    }
    expect(orfas).toEqual([])
  })

  it('todo canal declarado corresponde a um método existente', () => {
    const orfaos: string[] = []
    for (const chave of declarados) {
      const [secao, metodo] = chave.split('.')
      const metodos = METHODS.get(secao ?? '')
      if (metodos === undefined || !metodos.includes(metodo ?? '')) orfaos.push(chave)
    }
    expect(orfaos).toEqual([])
  })
})

describe('nomes de canal', () => {
  const todos = [
    ...Object.values(INVOKE_CHANNELS),
    ...Object.values(SEND_CHANNELS),
    SIGNAL_COMMAND_CHANNEL,
    SETUP_STATUS_CHANNEL,
    MEETING_STATE_CHANNEL,
    SUMMARY_STATE_CHANNEL
  ]

  it('não há canal repetido — dois handlers no mesmo nome, um vence em silêncio', () => {
    expect(new Set(todos).size).toBe(todos.length)
  })

  it('seguem o formato dominio:acao-em-kebab', () => {
    for (const canal of todos) {
      expect(canal, canal).toMatch(/^[a-z]+:[a-z]+(-[a-z]+)*$/)
    }
  })

  it('invoke e send não compartilham nome', () => {
    const invoke = new Set(Object.values(INVOKE_CHANNELS))
    const colisao = Object.values(SEND_CHANNELS).filter((c) => invoke.has(c as never))
    expect(colisao).toEqual([])
  })
})

describe('segurança do contrato', () => {
  it('nenhum método devolve credencial', () => {
    // `saveCredential` grava e devolve SaveResult; não existe `getCredential`.
    // Reimprimir um segredo na tela só para dizer "está salvo" não paga o risco.
    const metodos = METHODS.get('engines') ?? []
    expect(metodos).toContain('saveCredential')
    expect(metodos.some((m) => /^(get|read|reveal).*Credential/i.test(m))).toBe(false)
  })

  it('o contrato não importa nada de runtime dos outros níveis', () => {
    // shared/ é carregado pelos DOIS processos. Import de runtime aqui arrastaria
    // banco ou Electron para dentro do renderer.
    const runtime = [...source.matchAll(/^\s*import\s+(?!type\s)[\s\S]*?from\s+'([^']+)'/gm)]
      .map((m) => m[1] ?? '')
    expect(runtime).toEqual([])
  })

  it('expõe a bridge com um nome só', () => {
    expect(BRIDGE_KEY).toBe('fala')
  })
})

describe('o tipo duplicado do modo de sessão', () => {
  // `SessionLength` no contrato é cópia de `SessionMode` do núcleo: `shared/` é
  // carregado pelos dois processos e não pode importar runtime de `core/`.
  // Cópia sem guarda diverge — e a divergência aqui não dá erro de compilação
  // em lugar nenhum, porque os dois lados são strings.
  const NUCLEO = readFileSync(
    fileURLToPath(new URL('../../src/core/session.ts', import.meta.url)),
    'utf8'
  )

  function membros(texto: string, nome: string): string[] {
    const bloco = texto.match(new RegExp(`export type ${nome} =([^\n]*)`))
    return [...(bloco?.[1] ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1] ?? '').sort()
  }

  it('SessionLength do contrato tem exatamente os modos do SessionMode do núcleo', () => {
    const doContrato = membros(source, 'SessionLength')
    const doNucleo = membros(NUCLEO, 'SessionMode')

    expect(doNucleo.length).toBeGreaterThan(0)
    expect(doContrato).toEqual(doNucleo)
  })
})
