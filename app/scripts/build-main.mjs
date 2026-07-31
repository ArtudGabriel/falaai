// Empacota o processo main e o preload com esbuild.
//
// O renderer NÃO passa por aqui — ele é do `vite.config.ts`. A divisão existe
// porque são dois alvos diferentes: aqui é Node com acesso a `node:sqlite` e a
// `electron`, lá é Chromium com JSX e CSS.

import { build, context } from 'esbuild'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const RAIZ = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SAIDA = resolve(RAIZ, 'out')

const observando = process.argv.includes('--watch')

/**
 * O `package.json` do app declara `"type": "module"`, mas o main e o preload
 * saem em CommonJS: o preload do Electron é carregado como CJS, e o main usa
 * `__dirname` para achar o preload e o HTML.
 *
 * Este arquivo é o que reconcilia as duas coisas. O Node resolve o tipo de um
 * módulo pelo `package.json` MAIS PRÓXIMO subindo a árvore — para tudo dentro de
 * `out/` esse passa a ser este, e não o da raiz. Sem ele, `out/main/index.js`
 * seria lido como ESM e morreria em `__dirname is not defined`, já dentro do
 * instalador, onde ninguém vê o erro.
 */
async function marcarSaidaComoCommonJs() {
  const destino = resolve(SAIDA, 'package.json')

  // O `package.json` do app já foi sobrescrito por este arquivo uma vez, e o
  // estrago é silencioso: some com os scripts e com as dependências, e o próximo
  // erro que aparece é "Missing script", longe da causa. Um caminho errado aqui
  // custa caro demais para depender só de o `resolve` estar certo.
  if (destino === resolve(RAIZ, 'package.json')) {
    throw new Error(`recusando sobrescrever o package.json do app: ${destino}`)
  }

  await mkdir(SAIDA, { recursive: true })
  await writeFile(destino, JSON.stringify({ type: 'commonjs' }, null, 2) + '\n', 'utf8')
}

/** @type {import('esbuild').BuildOptions} */
const comum = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  // O Electron 43 embute o Node 24. Alvo mais baixo só geraria transpilação
  // inútil — e `node:sqlite`, que o banco usa, não existe abaixo disso.
  target: 'node22',
  sourcemap: true,
  // `electron` é resolvido em tempo de execução pelo próprio runtime; empacotar
  // arrastaria o pacote de tipos inteiro para dentro do bundle. Os builtins
  // `node:*` já ficam externos por causa de `platform: 'node'`.
  external: ['electron'],
  // Sem minificação: o bundle vai para dentro do asar, ninguém lê, e um stack
  // trace legível vale mais que os poucos KB economizados.
  minify: false,
  logLevel: 'info'
}

const alvos = [
  { entryPoints: [resolve(RAIZ, 'src/main/index.ts')], outfile: resolve(SAIDA, 'main/index.js') },
  { entryPoints: [resolve(RAIZ, 'src/preload/index.ts')], outfile: resolve(SAIDA, 'preload/index.js') }
]

await marcarSaidaComoCommonJs()

if (observando) {
  for (const alvo of alvos) {
    const ctx = await context({ ...comum, ...alvo })
    await ctx.watch()
  }
  console.log('esbuild observando main e preload')
} else {
  await Promise.all(alvos.map((alvo) => build({ ...comum, ...alvo })))
}
