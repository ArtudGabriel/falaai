import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import {
  anyWhisperBackend,
  whisperBinaryPath,
  WHISPER_EXECUTABLE
} from '../../src/platform/whisper-path'
import { BACKEND_ORDER } from '../../src/platform/whisper-server'

const SEM_ENV = {} as NodeJS.ProcessEnv

describe('empacotado', () => {
  it('procura dentro de resourcesPath/whisper/<backend>', () => {
    expect(whisperBinaryPath('cpu', {
      packaged: true,
      resourcesPath: join('C:', 'app', 'resources'),
      env: SEM_ENV
    })).toBe(join('C:', 'app', 'resources', 'whisper', 'cpu', WHISPER_EXECUTABLE))
  })

  it('cada backend tem seu próprio diretório', () => {
    // Uma pasta só, com as duas variantes, faria as DLLs de mesmo nome se
    // sobrescreverem — e o backend rápido rodaria com a biblioteca do lento,
    // sem erro nenhum.
    const opcoes = { packaged: true, resourcesPath: 'R', env: SEM_ENV }
    const caminhos = BACKEND_ORDER.map((b) => whisperBinaryPath(b, opcoes))
    expect(new Set(caminhos).size).toBe(BACKEND_ORDER.length)
  })
})

describe('em desenvolvimento', () => {
  it('procura em resources/whisper na raiz do projeto', () => {
    expect(whisperBinaryPath('blas', {
      packaged: false,
      projectRoot: join('C:', 'projeto'),
      env: SEM_ENV
    })).toBe(join('C:', 'projeto', 'resources', 'whisper', 'blas', WHISPER_EXECUTABLE))
  })
})

describe('override por ambiente', () => {
  it('ganha do empacotado e do desenvolvimento', () => {
    const env = { FALAAI_WHISPER_DIR: join('D:', 'descartavel') } as NodeJS.ProcessEnv
    expect(whisperBinaryPath('cpu', { packaged: true, resourcesPath: 'R', env }))
      .toBe(join('D:', 'descartavel', 'cpu', WHISPER_EXECUTABLE))
  })

  it('override vazio é ignorado, não vira caminho relativo', () => {
    // `FALAAI_WHISPER_DIR=` numa linha de comando produz string vazia. Tratar
    // isso como diretório faria o app procurar a partir do cwd.
    const env = { FALAAI_WHISPER_DIR: '   ' } as NodeJS.ProcessEnv
    expect(whisperBinaryPath('cpu', { packaged: true, resourcesPath: join('C:', 'r'), env }))
      .toBe(join('C:', 'r', 'whisper', 'cpu', WHISPER_EXECUTABLE))
  })

  it('normaliza o separador, como o dataDir faz', () => {
    // Sem `join`, o override sairia cru ("/x") e os derivados com o separador
    // da plataforma — duas grafias do mesmo diretório.
    const env = { FALAAI_WHISPER_DIR: '/x/y' } as NodeJS.ProcessEnv
    expect(whisperBinaryPath('cpu', { packaged: true, env }))
      .toBe(join('/x/y', 'cpu', WHISPER_EXECUTABLE))
  })
})

describe('há algum backend?', () => {
  const opcoes = { packaged: true, resourcesPath: 'R', env: SEM_ENV }

  it('sim quando ao menos um existe', () => {
    const soCpu = (p: string): boolean => p.includes(join('whisper', 'cpu'))
    expect(anyWhisperBackend(BACKEND_ORDER, { ...opcoes, exists: soCpu })).toBe(true)
  })

  it('não quando nenhum existe', () => {
    // É o que decide se o motor local aparece como disponível na tela. Dizer
    // que sim sem binário faria o primeiro ditado falhar sem explicação.
    expect(anyWhisperBackend(BACKEND_ORDER, { ...opcoes, exists: () => false })).toBe(false)
  })

  it('lista vazia é não', () => {
    expect(anyWhisperBackend([], { ...opcoes, exists: () => true })).toBe(false)
  })
})
