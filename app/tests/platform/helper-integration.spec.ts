import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { helperPath, hotkeyArgs, HELPER_EXECUTABLE } from '../../src/platform/helper-path'

// Roda o `fala-helper.exe` DE VERDADE.
//
// Nenhum teste aqui pressiona ou injeta tecla. O hook é global: uma tecla
// sintética iria para o aplicativo em foco de quem estiver rodando a suíte, o
// que é inaceitável. O que se verifica é o CONTRATO do processo — ele sobe,
// anuncia `ready`, aceita comandos no stdin e sai limpo. O comportamento das
// teclas só uma pessoa numa máquina Windows confirma.

const PROJECT_ROOT = join(fileURLToPath(new URL('../../..', import.meta.url)))
const EXE = helperPath({ packaged: false, projectRoot: PROJECT_ROOT })

const semHelper = EXE === null
const talvez = semHelper ? describe.skip : describe

if (semHelper) {
  // Não falha a suíte: quem não tem .NET instalado ainda precisa rodar os outros
  // 600+ testes. Mas o pulo fica visível no relatório.
  console.warn(`[helper] ${HELPER_EXECUTABLE} não encontrado — testes de integração pulados. `
    + 'Rode: dotnet publish helper-win/FalaHelper/FalaHelper.csproj -c Release -o helper-win/dist')
}

/**
 * Sobe o helper, ESPERA a linha `ready`, e só então fecha o stdin.
 *
 * É o que o app faz: o processo vive a sessão inteira e o stdin só fecha no
 * encerramento. O `rodar()` abaixo fecha o stdin no mesmo instante em que
 * spawna — um padrão que a aplicação nunca produz e que deixava estes testes
 * intermitentes (~1 em 5 na suíte cheia, com stdout vazio).
 *
 * Medido antes de mexer: 80 execuções diretas do binário, sequenciais e 8 em
 * paralelo, todas emitiram `ready` em 85–116 ms. O helper não é o problema.
 */
function rodarAteReady(args: string[], stdin?: string, timeoutMs = 15000) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(EXE as string, args, { windowsHide: true })
    let stdout = ''
    let stderr = ''
    let fechado = false

    const encerrar = (): void => {
      if (fechado) return
      fechado = true
      if (stdin !== undefined) child.stdin.end(stdin)
      else child.stdin.end()
    }

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString()
      if (stdout.includes('"ready"')) encerrar()
    })
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString() })

    // Rede de segurança: se o `ready` nunca vier, fecha o stdin assim mesmo. O
    // teste então reprova mostrando o stdout real, em vez de estourar o prazo do
    // runner — que não diz o que aconteceu.
    const desistir = setTimeout(encerrar, timeoutMs - 3000)
    const matar = setTimeout(() => child.kill(), timeoutMs)

    child.on('exit', (code) => {
      clearTimeout(desistir)
      clearTimeout(matar)
      resolve({ code, stdout, stderr })
    })
  })
}

function rodar(args: string[], stdin?: string, timeoutMs = 8000) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(EXE as string, args, { windowsHide: true })
    let stdout = ''
    let stderr = ''

    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString() })
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString() })

    const timer = setTimeout(() => child.kill(), timeoutMs)
    child.on('exit', (code) => {
      clearTimeout(timer)
      resolve({ code, stdout, stderr })
    })

    if (stdin !== undefined) child.stdin.end(stdin)
    else child.stdin.end()
  })
}

talvez('o binário existe onde o app vai procurar', () => {
  it('helperPath acha o executável publicado', () => {
    expect(EXE).not.toBeNull()
    expect(existsSync(EXE as string)).toBe(true)
  })

  it('a variável de ambiente tem precedência', () => {
    const achado = helperPath({
      packaged: false,
      projectRoot: PROJECT_ROOT,
      env: { FALAAI_HELPER_PATH: EXE as string }
    })
    expect(achado).toBe(EXE)
  })

  it('caminho inexistente devolve null, não um caminho torto', () => {
    // Um `spawn` de caminho inválido falharia de forma assíncrona, bem longe da
    // causa. `null` obriga quem chama a decidir o que dizer ao usuário.
    expect(helperPath({ packaged: false, projectRoot: '/nao/existe' })).toBeNull()
    expect(helperPath({ packaged: true, resourcesPath: '/nao/existe' })).toBeNull()
  })
})

talvez('contrato do processo', () => {
  it('sem argumento: uso no stderr e saída 2', async () => {
    const r = await rodar([])
    expect(r.code).toBe(2)
    expect(r.stderr).toContain('fala-helper')
    // O stdout é o canal de EVENTOS. Sujá-lo com texto de ajuda faria o lado TS
    // ver uma linha inválida.
    expect(r.stdout).toBe('')
  })

  it('comando desconhecido também sai com 2', async () => {
    expect((await rodar(['dancar'])).code).toBe(2)
  })

  it('frontapp imprime o nome de um processo e sai com 0', async () => {
    const r = await rodar(['frontapp'])
    expect(r.code).toBe(0)
    expect(r.stdout).toMatch(/^[\w.-]*$/)
  })
})

talvez('comando hotkeys', () => {
  it('anuncia ready como UMA linha JSON', async () => {
    const r = await rodarAteReady(hotkeyArgs('ctrl+shift+space', 'ctrl+alt'))
    const linhas = r.stdout.split('\n').filter((l) => l.trim() !== '')

    expect(linhas[0]).toBe('{"event":"ready"}')
    // Uma linha por evento é o contrato inteiro com o supervisor.
    expect(() => JSON.parse(linhas[0] as string)).not.toThrow()
  })

  it('sai limpo quando o Electron fecha o stdin', async () => {
    // É assim que o app encerra o helper. Saída != 0 faria o supervisor tentar
    // reiniciar um processo que morreu de propósito.
    const r = await rodarAteReady(hotkeyArgs('ctrl+shift+space', 'ctrl+alt'))
    expect(r.code).toBe(0)
  })

  it('aceita state on/off no stdin sem reclamar', async () => {
    const r = await rodarAteReady(hotkeyArgs('ctrl+shift+space', 'ctrl+alt'), 'state on\nstate off\n')
    expect(r.code).toBe(0)
    expect(r.stderr).toBe('')
  })

  it('atalho malformado NÃO impede o helper de subir', async () => {
    // Uma configuração ruim não pode derrubar o processo inteiro: o outro atalho
    // continua valendo, e a tela de Preferências permite corrigir.
    const r = await rodarAteReady(['hotkeys', '--toggle=isto+nao+existe', '--ptt=ctrl+alt'])
    expect(r.stdout).toContain('"ready"')
    expect(r.code).toBe(0)
  })

  it('sem atalho nenhum ainda sobe', async () => {
    const r = await rodarAteReady(['hotkeys'])
    expect(r.stdout).toContain('"ready"')
  })
})
