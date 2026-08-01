import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

// O servidor que recebe o retorno do navegador no fim do OAuth.
//
// POR QUE O NAVEGADOR DO SISTEMA, E NÃO UMA JANELA DO ELECTRON
//
// Não é preferência. O Google BLOQUEIA autorização feita dentro de webview
// embutida — devolve `disallowed_useragent` — e a razão é boa: numa janela nossa
// o aplicativo poderia ler a senha que a pessoa digita. Abrindo o navegador dela,
// a senha nunca passa por aqui, e ela vê a barra de endereço do Google com o
// cadeado.
//
// O retorno volta para `http://127.0.0.1:<porta>`, que é o padrão para aplicativo
// instalado (RFC 8252). A porta é sorteada pelo sistema a cada vez, o servidor
// vive só o tempo da autorização, e escuta apenas em 127.0.0.1 — nunca em 0.0.0.0,
// que aceitaria conexão de outra máquina da rede.

export interface LoopbackResult {
  /** O caminho com a query string, como o navegador o entregou. */
  readonly url: string
}

export interface LoopbackServer {
  /** `http://127.0.0.1:<porta>` — o mesmo valor tem que ir no pedido de autorização. */
  readonly redirectUri: string
  /**
   * O endereço em que o servidor REALMENTE escuta.
   *
   * Exposto porque `redirectUri` é texto montado e diria "127.0.0.1" mesmo com o
   * servidor aberto para a rede inteira — foi exatamente o que deixou passar a
   * primeira versão deste teste. Aqui o valor vem do sistema operacional.
   */
  readonly boundAddress: string
  /** Resolve quando o navegador voltar. Rejeita no tempo limite. */
  waitForCallback(): Promise<LoopbackResult>
  /** Derruba o servidor. Idempotente. */
  close(): void
}

/**
 * Quanto tempo esperar a pessoa autorizar.
 *
 * Cinco minutos: tempo de escolher a conta, ler a tela de consentimento e
 * eventualmente digitar uma senha e um segundo fator. Menos que isso derruba
 * quem foi atender o telefone no meio.
 */
export const CALLBACK_TIMEOUT_MS = 5 * 60 * 1000

/** O que a pessoa vê no navegador depois de autorizar. */
function paginaDeRetorno(mensagem: string): string {
  // HTML mínimo e sem recurso externo: a página é servida por 127.0.0.1 e
  // qualquer link de fora falharia em rede restrita, deixando a pessoa numa tela
  // quebrada logo depois de confiar a agenda ao app.
  return `<!doctype html>
<meta charset="utf-8">
<title>Fala.AI</title>
<style>
  body { font-family: system-ui, sans-serif; display: grid; place-items: center;
         min-height: 100vh; margin: 0; background: #f4f7fa; color: #151e26; }
  div { text-align: center; max-width: 30rem; padding: 2rem; }
  h1 { font-size: 1.25rem; margin: 0 0 .5rem; }
  p { margin: 0; color: #5a656e; line-height: 1.5; }
</style>
<div>
  <h1>${mensagem}</h1>
  <p>Pode fechar esta aba e voltar para o Fala.AI.</p>
</div>`
}

export function startLoopbackServer(timeoutMs = CALLBACK_TIMEOUT_MS): Promise<LoopbackServer> {
  return new Promise((resolve, reject) => {
    let resolverCallback: ((r: LoopbackResult) => void) | null = null
    let rejeitarCallback: ((e: Error) => void) | null = null
    let fechado = false

    const server: Server = createServer((req, res) => {
      const url = req.url ?? '/'

      // O navegador pede o favicon sozinho. Responder 404 aqui evita que esse
      // pedido seja confundido com o retorno da autorização.
      if (url.startsWith('/favicon.ico')) {
        res.writeHead(404)
        res.end()
        return
      }

      const deuCerto = url.includes('code=')
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(paginaDeRetorno(deuCerto ? 'Agenda conectada' : 'Não deu para conectar'))

      resolverCallback?.({ url })
    })

    server.once('error', (erro) => reject(erro))

    // 127.0.0.1 e NUNCA 0.0.0.0: em 0.0.0.0 outra máquina da rede poderia
    // entregar um código de autorização a este app.
    server.listen(0, '127.0.0.1', () => {
      const endereco = server.address() as AddressInfo | null
      if (endereco === null) {
        server.close()
        reject(new Error('o servidor local não abriu porta'))
        return
      }

      const fechar = (): void => {
        if (fechado) return
        fechado = true
        server.close()
      }

      resolve({
        redirectUri: `http://127.0.0.1:${endereco.port}`,
        boundAddress: endereco.address,

        waitForCallback: () => new Promise<LoopbackResult>((ok, falhou) => {
          resolverCallback = ok
          rejeitarCallback = falhou

          const prazo = setTimeout(() => {
            // Fechar aqui é obrigatório: sem isso o servidor fica escutando para
            // sempre depois de a pessoa desistir, e o app carrega uma porta
            // aberta pelo resto da sessão.
            fechar()
            rejeitarCallback?.(new Error('a autorização demorou demais e foi cancelada'))
          }, timeoutMs)

          const original = resolverCallback
          resolverCallback = (r) => {
            clearTimeout(prazo)
            original?.(r)
          }
        }),

        close: fechar
      })
    })
  })
}
