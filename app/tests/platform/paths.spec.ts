import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { APP_DIR_NAME, configPath, dataDir, databasePath, modelDir } from '../../src/platform/paths'

describe('dataDir por plataforma', () => {
  it('Windows usa APPDATA', () => {
    expect(dataDir('win32', { APPDATA: 'C:\\Users\\x\\AppData\\Roaming' }))
      .toBe(join('C:\\Users\\x\\AppData\\Roaming', APP_DIR_NAME))
  })

  it('Windows sem APPDATA cai no perfil do usuário', () => {
    expect(dataDir('win32', {})).toBe(join(homedir(), 'AppData', 'Roaming', APP_DIR_NAME))
  })

  it('macOS usa Application Support', () => {
    expect(dataDir('darwin', {}))
      .toBe(join(homedir(), 'Library', 'Application Support', APP_DIR_NAME))
  })

  it('Linux respeita XDG_CONFIG_HOME', () => {
    expect(dataDir('linux', { XDG_CONFIG_HOME: '/tmp/cfg' })).toBe(join('/tmp/cfg', APP_DIR_NAME))
    expect(dataDir('linux', {})).toBe(join(homedir(), '.config', APP_DIR_NAME))
  })
})

describe('override por ambiente', () => {
  it('FALAAI_DATA_DIR tem precedência em qualquer plataforma', () => {
    // A expectativa passa por `join` de propósito: o override é normalizado para
    // o separador da plataforma, para não conviverem duas grafias do mesmo
    // diretório.
    for (const plataforma of ['win32', 'darwin', 'linux'] as const) {
      expect(dataDir(plataforma, { FALAAI_DATA_DIR: '/tmp/descartavel' }))
        .toBe(join('/tmp/descartavel'))
    }
  })

  it('o override é normalizado, não devolvido cru', () => {
    const bruto = 'C:/uma/pasta'
    expect(dataDir('win32', { FALAAI_DATA_DIR: bruto })).toBe(join(bruto))
  })

  it('override vazio é ignorado — não vira diretório raiz', () => {
    // Sem esta guarda, uma variável exportada vazia mandaria os dados para "".
    expect(dataDir('win32', { FALAAI_DATA_DIR: '   ', APPDATA: 'C:\\AD' }))
      .toBe(join('C:\\AD', APP_DIR_NAME))
  })
})

describe('caminhos derivados', () => {
  const env = { FALAAI_DATA_DIR: '/dados' }

  it('banco fica na raiz dos dados', () => {
    expect(databasePath('linux', env)).toBe(join('/dados', 'falaai.db'))
  })

  it('modelo fica em subpasta própria', () => {
    // Ele não é dado do usuário: é artefato recriável de ~1,6 GB. Misturar faria
    // qualquer backup de "meus dados" carregar isso junto.
    expect(modelDir('linux', env)).toBe(join('/dados', 'models'))
  })

  it('config fica separado do banco', () => {
    expect(configPath('linux', env)).toBe(join('/dados', 'config.json'))
  })

  it('todos os caminhos ficam sob o mesmo diretório de dados', () => {
    const raiz = dataDir('linux', env)
    for (const caminho of [databasePath('linux', env), modelDir('linux', env), configPath('linux', env)]) {
      expect(caminho.startsWith(raiz)).toBe(true)
    }
  })
})
