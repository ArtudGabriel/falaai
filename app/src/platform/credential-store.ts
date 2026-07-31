// Guarda as credenciais dos motores remotos.
//
// A CHAVE NUNCA É GRAVADA EM TEXTO PURO. Se o sistema não oferecer cofre, o
// cadastro é RECUSADO com o motivo — não gravado "por enquanto".
//
// A tentação é gravar em claro com um aviso na tela. Já vi isso justificado como
// "o usuário decide". Ele não decide: não tem como avaliar o risco de um arquivo
// que ele nunca vai abrir, e a chave dele é do Google, não nossa. Um `config.json`
// legível vaza num backup, num compartilhamento de tela, ou num diretório
// sincronizado com a nuvem.
//
// No Windows o cofre é o DPAPI, ligado à conta do usuário. Ele existe em toda
// instalação — a recusa é o caminho de exceção, não o comum.

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { dirname } from 'node:path'

/** Só o que usamos do `safeStorage` do Electron, para o teste substituir. */
export interface SecureVault {
  isEncryptionAvailable(): boolean
  encryptString(plain: string): Buffer
  decryptString(encrypted: Buffer): string
}

export type SaveResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string }

export interface CredentialStore {
  /** Valores de um motor, já decifrados. Vazio quando não há nada guardado. */
  get(engineId: string): Record<string, string>
  save(engineId: string, field: string, value: string): SaveResult
  clear(engineId: string): void
  /** Ids com pelo menos um campo guardado e legível. */
  configured(): Set<string>
}

/** Formato do arquivo: base64 do blob cifrado, por motor e campo. */
interface StoredFile {
  readonly credentials?: Record<string, Record<string, string>>
}

export interface CredentialStoreOptions {
  readonly vault: SecureVault
  readonly filePath: string
}

const VAULT_UNAVAILABLE =
  'Este computador não ofereceu um cofre de credenciais, então a chave não pode ser '
  + 'guardada com segurança. O motor local continua funcionando normalmente.'

export function createCredentialStore(options: CredentialStoreOptions): CredentialStore {
  const { vault, filePath } = options

  function read(): StoredFile {
    if (!existsSync(filePath)) return {}
    try {
      return JSON.parse(readFileSync(filePath, 'utf8')) as StoredFile
    } catch {
      // Arquivo corrompido não pode derrubar o boot. Começar limpo custa ao
      // usuário recadastrar a chave; explodir custa o app inteiro.
      return {}
    }
  }

  function write(data: StoredFile): void {
    mkdirSync(dirname(filePath), { recursive: true })
    writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8')
  }

  function get(engineId: string): Record<string, string> {
    if (!vault.isEncryptionAvailable()) return {}

    const stored = read().credentials?.[engineId]
    if (stored === undefined) return {}

    const result: Record<string, string> = {}
    for (const [field, encoded] of Object.entries(stored)) {
      try {
        result[field] = vault.decryptString(Buffer.from(encoded, 'base64'))
      } catch {
        // Blob cifrado por OUTRO usuário ou OUTRA máquina. Acontece ao copiar o
        // AppData entre perfis. Tratar como ausente é o correto: a tela pede a
        // chave de novo em vez de mostrar um erro que não diz o que fazer.
      }
    }
    return result
  }

  function save(engineId: string, field: string, value: string): SaveResult {
    if (!vault.isEncryptionAvailable()) return { ok: false, reason: VAULT_UNAVAILABLE }

    const trimmed = value.trim()
    if (trimmed === '') return { ok: false, reason: 'A chave não pode ficar vazia.' }

    let encoded: string
    try {
      encoded = vault.encryptString(trimmed).toString('base64')
    } catch {
      return { ok: false, reason: 'O cofre do sistema recusou guardar a chave.' }
    }

    const data = read()
    const credentials = { ...(data.credentials ?? {}) }
    credentials[engineId] = { ...(credentials[engineId] ?? {}), [field]: encoded }
    write({ ...data, credentials })

    return { ok: true }
  }

  function clear(engineId: string): void {
    const data = read()
    const credentials = { ...(data.credentials ?? {}) }
    if (!(engineId in credentials)) return
    delete credentials[engineId]
    write({ ...data, credentials })
  }

  function configured(): Set<string> {
    const stored = read().credentials ?? {}
    const ready = new Set<string>()
    for (const engineId of Object.keys(stored)) {
      // Presente no arquivo NÃO basta: um blob que esta máquina não consegue
      // abrir é o mesmo que ausente, e marcar o motor como pronto faria ele
      // falhar no meio de um ditado em vez de pedir a chave na tela.
      if (Object.keys(get(engineId)).length > 0) ready.add(engineId)
    }
    return ready
  }

  return { get, save, clear, configured }
}
