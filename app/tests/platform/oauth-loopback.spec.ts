import { describe, expect, it } from 'vitest'
import { startLoopbackServer } from '../../src/platform/oauth-loopback'

/** Bate no servidor como o navegador bateria. */
async function visitar(base: string, caminho: string): Promise<{ status: number; corpo: string }> {
  const r = await fetch(base + caminho)
  return { status: r.status, corpo: await r.text() }
}

describe('o endereço de retorno', () => {
  it('escuta em 127.0.0.1, NUNCA em 0.0.0.0', async () => {
    // Em 0.0.0.0 outra máquina da rede poderia entregar um código de
    // autorização a este aplicativo.
    const s = await startLoopbackServer()
    try {
      // O que importa é onde o SISTEMA vinculou, não o texto que montamos. A
      // primeira versão deste teste olhava só o `redirectUri` — que é fixo — e
      // por isso passava mesmo com o servidor aberto para a rede inteira.
      expect(s.boundAddress).toBe('127.0.0.1')
      expect(s.redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
    } finally {
      s.close()
    }
  })

  it('a porta é sorteada, não fixa', async () => {
    // Porta fixa é porta ocupada quando duas coisas tentam usá-la — e é um alvo
    // previsível para quem quisesse responder no lugar do navegador.
    const a = await startLoopbackServer()
    const b = await startLoopbackServer()
    try {
      expect(a.redirectUri).not.toBe(b.redirectUri)
    } finally {
      a.close()
      b.close()
    }
  })
})

describe('o retorno do navegador', () => {
  it('entrega o caminho com a query string a quem espera', async () => {
    const s = await startLoopbackServer()
    try {
      const esperando = s.waitForCallback()
      await visitar(s.redirectUri, '/?code=abc&state=xyz')

      const r = await esperando
      expect(r.url).toContain('code=abc')
      expect(r.url).toContain('state=xyz')
    } finally {
      s.close()
    }
  })

  it('entrega também o retorno de ERRO — quem decide é quem espera', async () => {
    // Recusa é resposta legítima, não falha do servidor.
    const s = await startLoopbackServer()
    try {
      const esperando = s.waitForCallback()
      await visitar(s.redirectUri, '/?error=access_denied&state=xyz')

      expect((await esperando).url).toContain('access_denied')
    } finally {
      s.close()
    }
  })

  it('a pessoa vê uma página dizendo que deu certo', async () => {
    const s = await startLoopbackServer()
    try {
      void s.waitForCallback().catch(() => {})
      const r = await visitar(s.redirectUri, '/?code=abc&state=xyz')

      expect(r.status).toBe(200)
      expect(r.corpo).toContain('Agenda conectada')
      expect(r.corpo).toContain('Pode fechar esta aba')
    } finally {
      s.close()
    }
  })

  it('quando dá errado, a página NÃO mente dizendo que conectou', async () => {
    const s = await startLoopbackServer()
    try {
      void s.waitForCallback().catch(() => {})
      const r = await visitar(s.redirectUri, '/?error=access_denied')

      expect(r.corpo).toContain('Não deu para conectar')
      expect(r.corpo).not.toContain('Agenda conectada')
    } finally {
      s.close()
    }
  })

  it('a página não busca NADA de fora', async () => {
    // Ela é servida por 127.0.0.1. Um link externo falharia em rede restrita e
    // deixaria a pessoa numa tela quebrada logo depois de confiar a agenda.
    const s = await startLoopbackServer()
    try {
      void s.waitForCallback().catch(() => {})
      const r = await visitar(s.redirectUri, '/?code=abc')

      expect(r.corpo).not.toMatch(/src=["']https?:/)
      expect(r.corpo).not.toMatch(/href=["']https?:/)
    } finally {
      s.close()
    }
  })

  it('o pedido de favicon não é confundido com o retorno', async () => {
    // O navegador pede o favicon sozinho. Tratá-lo como callback resolveria a
    // espera com uma URL sem código nenhum.
    const s = await startLoopbackServer()
    try {
      let resolveu = false
      void s.waitForCallback().then(() => { resolveu = true }).catch(() => {})

      const r = await visitar(s.redirectUri, '/favicon.ico')
      await new Promise((ok) => setTimeout(ok, 50))

      expect(r.status).toBe(404)
      expect(resolveu).toBe(false)
    } finally {
      s.close()
    }
  })
})

describe('desistência', () => {
  it('o prazo derruba a espera com um recado', async () => {
    const s = await startLoopbackServer(120)
    try {
      await expect(s.waitForCallback()).rejects.toThrow(/demorou demais/)
    } finally {
      s.close()
    }
  })

  it('o prazo FECHA o servidor — não deixa porta aberta pela sessão inteira', async () => {
    const s = await startLoopbackServer(120)
    const base = s.redirectUri

    await expect(s.waitForCallback()).rejects.toThrow()

    // Depois do prazo, ninguém mais atende naquele endereço.
    await expect(fetch(base + '/?code=tarde')).rejects.toThrow()
  })

  it('fechar duas vezes não explode', async () => {
    const s = await startLoopbackServer()
    s.close()
    expect(() => s.close()).not.toThrow()
  })
})
