// Baixa os binários do whisper.cpp para `resources/whisper/<backend>/`.
//
// NÃO SÃO VERSIONADOS. Passam de 60 MB e o GitHub recusa arquivo grande; além
// disso são artefatos de terceiro, recriáveis por este script. O `.gitignore`
// os exclui e o `electron-builder.yml` os inclui no instalador quando existem.
//
// O QUE FICA DE FORA E POR QUÊ
//
// Os zips oficiais trazem 25 executáveis: parakeet, talk-llama, wchess, stream,
// a suíte de testes, SDL2. Nada disso é usado — só o `whisper-server.exe` e as
// bibliotecas que ele carrega. Copiar tudo somaria uns 10 MB de coisa morta ao
// instalador e poria binários que ninguém auditou dentro do pacote.
//
// Uso: node scripts/fetch-whisper.mjs

import { execFileSync } from 'node:child_process'
import { mkdirSync, copyFileSync, rmSync, existsSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'

const RAIZ = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const DESTINO = join(RAIZ, 'resources', 'whisper')

const VERSAO = 'v1.9.1'
const BASE = `https://github.com/ggml-org/whisper.cpp/releases/download/${VERSAO}`

/**
 * O que cada backend precisa.
 *
 * As `ggml-cpu-*.dll` são variantes por conjunto de instruções (AVX2, AVX-512,
 * SSE4.2…) e o ggml escolhe uma em tempo de execução. Levar só a genérica faria
 * o app rodar sem erro e MAIS DEVAGAR num processador moderno — o tipo de perda
 * que ninguém nota até comparar.
 */
const COMUNS = [
  'whisper-server.exe',
  'whisper.dll',
  'ggml.dll',
  'ggml-base.dll'
]
const PREFIXOS_COMUNS = ['ggml-cpu-']

const BACKENDS = [
  {
    nome: 'cpu',
    arquivo: 'whisper-bin-x64.zip',
    extras: []
  },
  {
    nome: 'blas',
    arquivo: 'whisper-blas-bin-x64.zip',
    // `libopenblas.dll` sozinha tem ~49 MB. Contra os 1,6 GB do modelo que o
    // app baixa na primeira execução, são 3% do download total — e é o que
    // torna a cadeia de fallback blas → cpu real em vez de decorativa.
    extras: ['ggml-blas.dll', 'libopenblas.dll']
  }
]

function baixar(url, destino) {
  process.stdout.write(`  baixando ${url.split('/').pop()}… `)
  return fetch(url).then(async (resposta) => {
    if (!resposta.ok) throw new Error(`HTTP ${resposta.status} em ${url}`)
    const bytes = Buffer.from(await resposta.arrayBuffer())
    writeFileSync(destino, bytes)
    console.log(`${(bytes.length / 1024 / 1024).toFixed(1)} MB`)
  })
}

function extrair(zip, para) {
  // `Expand-Archive` do PowerShell: já está em qualquer Windows, e evita somar
  // uma dependência de descompactação ao projeto só para rodar este script.
  execFileSync('powershell', [
    '-NoProfile', '-NonInteractive', '-Command',
    `Expand-Archive -LiteralPath '${zip}' -DestinationPath '${para}' -Force`
  ], { stdio: 'inherit' })
}

/** Acha `Release/` sem depender de o zip ter exatamente essa estrutura. */
function acharRelease(raiz) {
  const direto = join(raiz, 'Release')
  if (existsSync(direto)) return direto
  for (const entrada of readdirSync(raiz, { withFileTypes: true })) {
    if (!entrada.isDirectory()) continue
    const achado = acharRelease(join(raiz, entrada.name))
    if (achado !== null) return achado
  }
  return null
}

const temporario = join(tmpdir(), `falaai-whisper-${Date.now()}`)
mkdirSync(temporario, { recursive: true })

try {
  for (const backend of BACKENDS) {
    console.log(`\n${backend.nome}:`)

    const zip = join(temporario, backend.arquivo)
    await baixar(`${BASE}/${backend.arquivo}`, zip)

    const desempacotado = join(temporario, backend.nome)
    extrair(zip, desempacotado)

    const release = acharRelease(desempacotado)
    if (release === null) throw new Error(`o zip de ${backend.nome} não tem uma pasta Release`)

    const disponiveis = readdirSync(release)
    const queridos = disponiveis.filter((nome) =>
      COMUNS.includes(nome)
      || backend.extras.includes(nome)
      || PREFIXOS_COMUNS.some((prefixo) => nome.startsWith(prefixo)))

    // Faltar um arquivo aqui vira "o backend não subiu" lá na frente, sem dizer
    // o motivo. Falhar agora, nomeando o que sumiu, custa muito menos.
    const faltando = [...COMUNS, ...backend.extras].filter((nome) => !queridos.includes(nome))
    if (faltando.length > 0) {
      throw new Error(`o zip de ${backend.nome} não trouxe: ${faltando.join(', ')}`)
    }

    const pasta = join(DESTINO, backend.nome)
    rmSync(pasta, { recursive: true, force: true })
    mkdirSync(pasta, { recursive: true })

    let total = 0
    for (const nome of queridos) {
      copyFileSync(join(release, nome), join(pasta, nome))
      total += statSync(join(pasta, nome)).size
    }

    const descartados = disponiveis.length - queridos.length
    console.log(`  ${queridos.length} arquivos, ${(total / 1024 / 1024).toFixed(1)} MB `
      + `(${descartados} descartados)`)
  }

  console.log(`\npronto: ${DESTINO}`)
} finally {
  rmSync(temporario, { recursive: true, force: true })
}
