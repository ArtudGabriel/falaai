import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'

// EXISTE PARA NÃO HERDAR O `vite.config.ts`.
//
// Sem este arquivo o vitest carrega o `vite.config.ts` do empacotamento, cuja
// `root` é `src/renderer`. A suíte inteira passaria a ser procurada lá dentro e o
// resultado seria "nenhum teste encontrado" — que sai com código 0 em algumas
// configurações, ou seja, um verde que não testou nada.

export default defineConfig({
  root: resolve(__dirname),
  test: {
    include: ['tests/**/*.spec.ts', 'tests/**/*.spec.tsx'],
    environment: 'node'
  }
})
