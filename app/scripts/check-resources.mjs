// Confere os recursos ANTES de empacotar.
//
// POR QUE ISTO EXISTE
//
// O `extraResources` do electron-builder trata origem ausente como AVISO, não
// erro. Um instalador sai normalmente sem o `fala-helper.exe` dentro — e o que
// a pessoa vê depois é o app abrindo, o ícone aparecendo na bandeja, e nenhum
// atalho funcionando. Nada na tela liga uma coisa à outra.
//
// Falhar aqui custa uma linha de erro. Não falhar custa uma release inútil.

import { existsSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const RAIZ = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

const OBRIGATORIOS = [
  {
    caminho: join(RAIZ, 'helper-win', 'dist', 'fala-helper.exe'),
    // 1 MB: o binário self-contained tem ~10 MB. Um de 166 KB é a build
    // framework-dependent, que não roda em máquina sem o .NET 8 instalado —
    // exatamente o defeito que o `SelfContained=true` do csproj corrige.
    minimoBytes: 1_000_000,
    conserto: 'npm run helper'
  },
  {
    caminho: join(RAIZ, 'resources', 'icon.ico'),
    minimoBytes: 1_000,
    conserto: 'npm run icons'
  },
  {
    caminho: join(RAIZ, 'resources', 'tray.ico'),
    minimoBytes: 500,
    conserto: 'npm run icons'
  },
  {
    caminho: join(RAIZ, 'resources', 'whisper', 'cpu', 'whisper-server.exe'),
    minimoBytes: 100_000,
    conserto: 'npm run whisper'
  }
]

const problemas = []

for (const item of OBRIGATORIOS) {
  if (!existsSync(item.caminho)) {
    problemas.push(`ausente: ${item.caminho}\n    resolva com: ${item.conserto}`)
    continue
  }
  const tamanho = statSync(item.caminho).size
  if (tamanho < item.minimoBytes) {
    problemas.push(
      `pequeno demais (${tamanho} bytes, esperado ao menos ${item.minimoBytes}): ${item.caminho}\n`
      + `    resolva com: ${item.conserto}`
    )
  }
}

if (problemas.length > 0) {
  console.error('\nO instalador NÃO pode ser montado:\n')
  for (const p of problemas) console.error(`  - ${p}`)
  console.error('')
  process.exit(1)
}

console.log('recursos ok')
