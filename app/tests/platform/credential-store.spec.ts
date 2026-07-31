import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createCredentialStore,
  type CredentialStore,
  type SecureVault
} from '../../src/platform/credential-store'

const CHAVE = 'AIza-chave-de-teste-nao-real'

/**
 * Cofre falso. A "cifra" é reversível de propósito — o que está sob teste é o
 * comportamento em volta dela, não criptografia.
 *
 * `owner` simula o vínculo com o usuário/máquina: um blob cifrado por outro dono
 * não abre, que é exatamente o que o DPAPI faz.
 */
function cofreFalso(ajustes: { disponivel?: boolean; owner?: string; recusaCifrar?: boolean } = {}) {
  const owner = ajustes.owner ?? 'usuario-atual'
  const vault: SecureVault = {
    isEncryptionAvailable: () => ajustes.disponivel ?? true,
    encryptString: (plain) => {
      if (ajustes.recusaCifrar === true) throw new Error('cofre recusou')
      return Buffer.from(`${owner}::${plain}`, 'utf8')
    },
    decryptString: (buf) => {
      const texto = buf.toString('utf8')
      const marca = `${owner}::`
      if (!texto.startsWith(marca)) throw new Error('cifrado por outro dono')
      return texto.slice(marca.length)
    }
  }
  return vault
}

let dir: string
let arquivo: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'falaai-cred-'))
  arquivo = join(dir, 'config.json')
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function montar(vault: SecureVault): CredentialStore {
  return createCredentialStore({ vault, filePath: arquivo })
}

describe('guardar e ler', () => {
  it('grava e devolve a chave decifrada', () => {
    const store = montar(cofreFalso())
    expect(store.save('gemini', 'apiKey', CHAVE)).toEqual({ ok: true })
    expect(store.get('gemini')).toEqual({ apiKey: CHAVE })
  })

  it('motor sem credencial devolve objeto vazio', () => {
    expect(montar(cofreFalso()).get('gemini')).toEqual({})
  })

  it('apara espaços da chave colada', () => {
    const store = montar(cofreFalso())
    store.save('gemini', 'apiKey', `  ${CHAVE}  `)
    expect(store.get('gemini').apiKey).toBe(CHAVE)
  })

  it('vários campos do mesmo motor convivem', () => {
    const store = montar(cofreFalso())
    store.save('gemini', 'apiKey', 'k1')
    store.save('gemini', 'region', 'us')
    expect(store.get('gemini')).toEqual({ apiKey: 'k1', region: 'us' })
  })

  it('motores diferentes não se misturam', () => {
    const store = montar(cofreFalso())
    store.save('gemini', 'apiKey', 'k-gemini')
    store.save('openai', 'apiKey', 'k-openai')
    expect(store.get('gemini').apiKey).toBe('k-gemini')
    expect(store.get('openai').apiKey).toBe('k-openai')
  })
})

describe('a chave NUNCA vai para o disco em texto puro', () => {
  it('o arquivo não contém a chave legível', () => {
    // É a garantia central deste módulo. Um config.json legível vaza num backup,
    // num compartilhamento de tela, ou num diretório sincronizado com a nuvem.
    const store = montar(cofreFalso())
    store.save('gemini', 'apiKey', CHAVE)

    const bruto = readFileSync(arquivo, 'utf8')
    expect(bruto).not.toContain(CHAVE)
  })

  it('sem cofre no sistema, o cadastro é RECUSADO — não gravado', () => {
    // A tentação é gravar em claro "com um aviso". O usuário não tem como avaliar
    // o risco de um arquivo que ele nunca vai abrir, e a chave é do Google.
    const store = montar(cofreFalso({ disponivel: false }))
    const r = store.save('gemini', 'apiKey', CHAVE)

    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toContain('cofre de credenciais')
    expect(store.get('gemini')).toEqual({})
  })

  it('a recusa explica que o motor local continua funcionando', () => {
    const r = montar(cofreFalso({ disponivel: false })).save('gemini', 'apiKey', CHAVE)
    if (!r.ok) expect(r.reason).toContain('motor local continua')
  })

  it('cofre que recusa cifrar não grava nada', () => {
    const store = montar(cofreFalso({ recusaCifrar: true }))
    expect(store.save('gemini', 'apiKey', CHAVE).ok).toBe(false)
    expect(store.get('gemini')).toEqual({})
  })

  it('chave vazia é recusada antes de tocar o cofre', () => {
    expect(montar(cofreFalso()).save('gemini', 'apiKey', '   ').ok).toBe(false)
  })
})

describe('blob de outro usuário ou outra máquina', () => {
  it('é tratado como ausente, não como erro', () => {
    // Acontece ao copiar o AppData entre perfis. A tela pede a chave de novo em
    // vez de mostrar um erro que não diz o que fazer.
    const store = montar(cofreFalso({ owner: 'outro-usuario' }))
    store.save('gemini', 'apiKey', CHAVE)

    const outraMaquina = montar(cofreFalso({ owner: 'usuario-atual' }))
    expect(outraMaquina.get('gemini')).toEqual({})
  })

  it('NÃO conta como configurado', () => {
    // Marcar o motor como pronto o faria falhar no meio de um ditado em vez de
    // pedir a chave na tela.
    montar(cofreFalso({ owner: 'outro' })).save('gemini', 'apiKey', CHAVE)
    expect(montar(cofreFalso({ owner: 'atual' })).configured().has('gemini')).toBe(false)
  })
})

describe('configured', () => {
  it('lista só quem tem credencial legível', () => {
    const store = montar(cofreFalso())
    expect(store.configured().size).toBe(0)
    store.save('gemini', 'apiKey', CHAVE)
    expect([...store.configured()]).toEqual(['gemini'])
  })

  it('sem cofre, ninguém está configurado', () => {
    montar(cofreFalso()).save('gemini', 'apiKey', CHAVE)
    expect(montar(cofreFalso({ disponivel: false })).configured().size).toBe(0)
  })
})

describe('clear', () => {
  it('remove as credenciais do motor', () => {
    const store = montar(cofreFalso())
    store.save('gemini', 'apiKey', CHAVE)
    store.clear('gemini')
    expect(store.get('gemini')).toEqual({})
    expect(store.configured().size).toBe(0)
  })

  it('não mexe nos outros motores', () => {
    const store = montar(cofreFalso())
    store.save('gemini', 'apiKey', 'k1')
    store.save('openai', 'apiKey', 'k2')
    store.clear('gemini')
    expect(store.get('openai').apiKey).toBe('k2')
  })

  it('limpar motor inexistente não explode', () => {
    expect(() => montar(cofreFalso()).clear('fantasma')).not.toThrow()
  })
})

describe('arquivo corrompido', () => {
  it('não derruba o boot — começa limpo', () => {
    // Recadastrar a chave custa ao usuário um minuto; explodir custa o app.
    writeFileSync(arquivo, 'isto não é json', 'utf8')
    const store = montar(cofreFalso())
    expect(store.get('gemini')).toEqual({})
    expect(store.save('gemini', 'apiKey', CHAVE).ok).toBe(true)
  })

  it('preserva o resto do arquivo ao gravar', () => {
    // O config.json é compartilhado: apagar outras chaves seria dano colateral.
    writeFileSync(arquivo, JSON.stringify({ outraCoisa: 42 }), 'utf8')
    montar(cofreFalso()).save('gemini', 'apiKey', CHAVE)

    const dados = JSON.parse(readFileSync(arquivo, 'utf8')) as { outraCoisa?: number }
    expect(dados.outraCoisa).toBe(42)
  })
})
