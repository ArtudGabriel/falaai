import { existsSync } from 'node:fs'
import { join } from 'node:path'

import type { BackendName } from './whisper-server'

// Onde estão os binários do whisper.cpp.
//
// Mesma forma do `helper-path.ts`, e pelo mesmo motivo: dois lugares diferentes
// conforme o app esteja empacotado ou não, e é fácil acertar um e esquecer o
// outro. O erro só aparece depois de instalar, como "nenhum backend do whisper
// foi encontrado", que não diz onde ele procurou.

export const WHISPER_EXECUTABLE = 'whisper-server.exe'

export interface WhisperPathOptions {
  /** `app.isPackaged`. Injetado para não importar `electron` aqui. */
  readonly packaged: boolean
  /** `process.resourcesPath` no app empacotado. */
  readonly resourcesPath?: string
  /** Raiz do projeto, em desenvolvimento. */
  readonly projectRoot?: string
  readonly env?: NodeJS.ProcessEnv
  readonly exists?: (path: string) => boolean
}

/**
 * Caminho do executável de um backend. Não confere se ele existe — quem faz
 * isso é o `availableBackends`, que precisa perguntar por todos para montar a
 * ordem de tentativa.
 */
export function whisperBinaryPath(backend: BackendName, options: WhisperPathOptions): string {
  const env = options.env ?? process.env

  // Um diretório só, com uma subpasta por backend. O teste de integração aponta
  // para uma cópia descartável sem depender de onde o Electron acha que está.
  const override = env.FALAAI_WHISPER_DIR
  const raiz = override !== undefined && override.trim() !== ''
    ? join(override)
    : options.packaged
      ? join(options.resourcesPath ?? '', 'whisper')
      : join(options.projectRoot ?? '', 'resources', 'whisper')

  return join(raiz, backend, WHISPER_EXECUTABLE)
}

/**
 * Existe pelo menos um backend no disco?
 *
 * Serve para decidir ANTES de tentar subir: sem nenhum binário, o motor local
 * não é uma opção, e a tela precisa dizer isso em vez de deixar o primeiro
 * ditado falhar.
 */
export function anyWhisperBackend(
  backends: readonly BackendName[],
  options: WhisperPathOptions
): boolean {
  const exists = options.exists ?? existsSync
  return backends.some((backend) => exists(whisperBinaryPath(backend, options)))
}
