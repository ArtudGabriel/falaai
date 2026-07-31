// Onde o Fala.AI guarda os dados do usuário.
//
// DELIBERADAMENTE SEM `import { app } from 'electron'`.
//
// O caminho é decidido por variável de ambiente e plataforma, não pelo Electron.
// Duas razões:
//
//   1. Isto precisa rodar na suíte, que não sobe Electron. Um `import 'electron'`
//      aqui contaminaria todo módulo que importasse caminhos — e é quase todo
//      mundo.
//   2. `app.getPath('userData')` deriva o diretório de `productName`. Renomear o
//      app no empacotador mudaria silenciosamente onde os dados moram, e o
//      usuário perderia histórico e vocabulário sem nenhum aviso.
//
// O override por env também é o que permite a um teste de integração apontar
// para um diretório descartável.

import { homedir } from 'node:os'
import { join } from 'node:path'

export const APP_DIR_NAME = 'falaai'

/** Raiz dos dados. `FALAAI_DATA_DIR` tem precedência sobre tudo. */
export function dataDir(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env
): string {
  const override = env.FALAAI_DATA_DIR
  // `join` de um argumento só normaliza os separadores. Sem isso, o override
  // sairia cru ("/dados") enquanto os caminhos derivados dele sairiam com o
  // separador da plataforma ("\dados\falaai.db") — duas grafias do mesmo
  // diretório, que quebram qualquer comparação de prefixo.
  if (override !== undefined && override.trim() !== '') return join(override)

  if (platform === 'win32') {
    const appData = env.APPDATA
    const base = appData !== undefined && appData.trim() !== ''
      ? appData
      : join(homedir(), 'AppData', 'Roaming')
    return join(base, APP_DIR_NAME)
  }

  if (platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', APP_DIR_NAME)
  }

  const xdg = env.XDG_CONFIG_HOME
  const base = xdg !== undefined && xdg.trim() !== '' ? xdg : join(homedir(), '.config')
  return join(base, APP_DIR_NAME)
}

export function databasePath(platform?: NodeJS.Platform, env?: NodeJS.ProcessEnv): string {
  return join(dataDir(platform, env), 'falaai.db')
}

/**
 * O modelo de transcrição (~1,6 GB) fica FORA do diretório de dados.
 *
 * Ele não é dado do usuário: é um artefato baixável e recriável. Misturá-lo com
 * o banco faria qualquer backup de "meus dados" carregar 1,6 GB de algo que se
 * baixa de novo em minutos.
 */
export function modelDir(platform?: NodeJS.Platform, env?: NodeJS.ProcessEnv): string {
  return join(dataDir(platform, env), 'models')
}

/** Credenciais cifradas e preferências que não moram no banco. */
export function configPath(platform?: NodeJS.Platform, env?: NodeJS.ProcessEnv): string {
  return join(dataDir(platform, env), 'config.json')
}
