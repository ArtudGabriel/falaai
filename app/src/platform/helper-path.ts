import { existsSync } from 'node:fs'
import { join } from 'node:path'

// Onde está o `fala-helper.exe`.
//
// Dois lugares diferentes conforme o app esteja empacotado ou não, e é fácil
// acertar um e esquecer o outro — o erro aparece só depois de instalar, como
// "os atalhos não funcionam", sem nada no console.
//
// A variável de ambiente existe para o teste apontar para o binário recém
// compilado sem depender de onde o Electron acha que está.

export const HELPER_EXECUTABLE = 'fala-helper.exe'

export interface HelperPathOptions {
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
 * Devolve o caminho do helper, ou `null` quando ele não está no disco.
 *
 * `null` em vez de um caminho torto: quem chama precisa decidir o que dizer ao
 * usuário, e um `spawn` de caminho inexistente falharia de forma assíncrona e
 * bem mais longe da causa.
 */
export function helperPath(options: HelperPathOptions): string | null {
  const exists = options.exists ?? existsSync
  const env = options.env ?? process.env

  const override = env.FALAAI_HELPER_PATH
  if (override !== undefined && override.trim() !== '') {
    return exists(override) ? override : null
  }

  const candidates = options.packaged
    ? [join(options.resourcesPath ?? '', HELPER_EXECUTABLE)]
    : [
        // `dotnet publish -o dist` do projeto do helper.
        join(options.projectRoot ?? '', 'helper-win', 'dist', HELPER_EXECUTABLE),
        // Saída direta do `dotnet build`, para quem estiver iterando no C#.
        join(options.projectRoot ?? '', 'helper-win', 'FalaHelper', 'bin', 'Release',
             'net8.0-windows', 'win-x64', HELPER_EXECUTABLE)
      ]

  return candidates.find(exists) ?? null
}

/** Argumentos do comando de atalhos. */
export function hotkeyArgs(toggleShortcut: string, pushToTalkShortcut: string): string[] {
  return ['hotkeys', `--toggle=${toggleShortcut}`, `--ptt=${pushToTalkShortcut}`]
}
