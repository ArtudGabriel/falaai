import { describe, expect, it } from 'vitest'
import { createHash, randomBytes } from 'node:crypto'
import {
  base64url,
  buildAuthUrl,
  buildRefreshBody,
  buildTokenBody,
  createPkce,
  isFresh,
  readCallback,
  readTokenResponse,
  type Randomness
} from '../../src/core/oauth-pkce'

const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth'

/** Aleatoriedade de verdade — o que muda no teste é só a previsibilidade. */
const real: Randomness = {
  bytes: (n) => new Uint8Array(randomBytes(n)),
  sha256: (text) => createHash('sha256').update(text).digest('base64url')
}

/** Previsível, para conferir o formato exato. */
function fixo(valor: number): Randomness {
  return {
    bytes: (n) => new Uint8Array(n).fill(valor),
    sha256: (text) => createHash('sha256').update(text).digest('base64url')
  }
}

describe('base64url', () => {
  it('não deixa caractere que quebra query string', () => {
    // `+`, `/` e `=` precisam ser escapados numa URL. Sem isso o provedor recebe
    // um desafio diferente do que foi gerado, e a troca falha com "invalid_grant"
    // — erro que não diz nada sobre a causa.
    for (let i = 0; i < 200; i += 1) {
      const s = base64url(new Uint8Array(randomBytes(32)))
      expect(s).not.toMatch(/[+/=]/)
    }
  })

  it('produz apenas caracteres válidos de base64url', () => {
    expect(base64url(new Uint8Array(randomBytes(64)))).toMatch(/^[A-Za-z0-9_-]+$/)
  })
})

describe('o par PKCE', () => {
  it('o verifier tem o tamanho que a RFC exige', () => {
    // RFC 7636: entre 43 e 128 caracteres. Menos que isso é adivinhável.
    const p = createPkce(real)
    expect(p.verifier.length).toBeGreaterThanOrEqual(43)
    expect(p.verifier.length).toBeLessThanOrEqual(128)
  })

  it('o desafio é o HASH do verifier, nunca ele mesmo', () => {
    // Se fossem iguais, quem lesse a URL de autorização teria o verifier — e o
    // PKCE não protegeria nada.
    const p = createPkce(real)
    expect(p.challenge).not.toBe(p.verifier)
    expect(p.challenge).toBe(createHash('sha256').update(p.verifier).digest('base64url'))
  })

  it('cada chamada gera valores diferentes', () => {
    // Verifier reutilizado é verifier vazado.
    const a = createPkce(real)
    const b = createPkce(real)
    expect(a.verifier).not.toBe(b.verifier)
    expect(a.state).not.toBe(b.state)
  })

  it('o state também é aleatório, não derivado do verifier', () => {
    const p = createPkce(fixo(7))
    expect(p.state).not.toBe(p.verifier)
  })
})

describe('a URL de autorização', () => {
  const pkce = createPkce(real)
  const url = new URL(buildAuthUrl({
    clientId: 'cliente.apps.googleusercontent.com',
    redirectUri: 'http://127.0.0.1:5123',
    scopes: ['https://www.googleapis.com/auth/calendar.readonly'],
    pkce,
    authEndpoint: AUTH
  }))

  it('usa S256, NUNCA plain', () => {
    // Com `plain` o desafio É o verifier, e o PKCE deixa de proteger.
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
  })

  it('manda o desafio, não o verifier', () => {
    expect(url.searchParams.get('code_challenge')).toBe(pkce.challenge)
    expect(url.toString()).not.toContain(pkce.verifier)
  })

  it('pede acesso offline — senão a conexão morre em uma hora', () => {
    expect(url.searchParams.get('access_type')).toBe('offline')
  })

  it('força a tela de consentimento', () => {
    // Sem isto o Google só manda refresh token na PRIMEIRA autorização da conta;
    // reconectar depois devolveria acesso que expira e não renova.
    expect(url.searchParams.get('prompt')).toBe('consent')
  })

  it('leva o state', () => {
    expect(url.searchParams.get('state')).toBe(pkce.state)
  })

  it('pede apenas o escopo de LEITURA', () => {
    expect(url.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/calendar.readonly')
    expect(url.searchParams.get('scope')).not.toContain('calendar.events')
  })
})

describe('o retorno do navegador', () => {
  it('aceita o código quando o state bate', () => {
    const r = readCallback('/?code=abc123&state=xyz', 'xyz')
    expect(r.ok && r.code).toBe('abc123')
  })

  it('RECUSA quando o state não bate', () => {
    // Sem esta checagem, qualquer página aberta no navegador poderia chamar o
    // endereço local com um código de outra conta e ligar a agenda de um
    // estranho ao aplicativo.
    const r = readCallback('/?code=abc123&state=do-atacante', 'xyz')
    expect(r.ok).toBe(false)
    expect(!r.ok && r.reason).toMatch(/não corresponde/)
  })

  it('RECUSA quando não vem state nenhum', () => {
    expect(readCallback('/?code=abc123', 'xyz').ok).toBe(false)
  })

  it('recusa quando não vem código', () => {
    expect(readCallback('/?state=xyz', 'xyz').ok).toBe(false)
  })

  it('recusa explícita da pessoa vira recado claro', () => {
    const r = readCallback('/?error=access_denied&state=xyz', 'xyz')
    expect(!r.ok && r.reason).toMatch(/você recusou/)
  })

  it('outro erro do Google carrega o código do erro', () => {
    const r = readCallback('/?error=invalid_client&state=xyz', 'xyz')
    expect(!r.ok && r.reason).toContain('invalid_client')
  })

  it('endereço ilegível não derruba', () => {
    expect(readCallback('%%%', 'xyz').ok).toBe(false)
  })
})

describe('a troca por token', () => {
  const base = {
    clientId: 'c1',
    redirectUri: 'http://127.0.0.1:5123',
    verifier: 'v-secreto'
  }

  it('manda o VERIFIER na troca — é onde ele aparece', () => {
    const p = new URLSearchParams(buildTokenBody(base, 'cod'))
    expect(p.get('code_verifier')).toBe('v-secreto')
    expect(p.get('grant_type')).toBe('authorization_code')
  })

  it('o redirect_uri repetido tem que ser o MESMO da autorização', () => {
    // O provedor compara os dois. Divergir devolve "redirect_uri_mismatch".
    expect(new URLSearchParams(buildTokenBody(base, 'cod')).get('redirect_uri'))
      .toBe('http://127.0.0.1:5123')
  })

  it('sem client_secret, o corpo não carrega o campo vazio', () => {
    expect(new URLSearchParams(buildTokenBody(base, 'cod')).has('client_secret')).toBe(false)
  })

  it('com client_secret, ele vai', () => {
    const p = new URLSearchParams(buildTokenBody({ ...base, clientSecret: 's' }, 'cod'))
    expect(p.get('client_secret')).toBe('s')
  })

  it('a renovação usa refresh_token e NÃO manda verifier', () => {
    const p = new URLSearchParams(buildRefreshBody({ clientId: 'c1' }, 'r-token'))
    expect(p.get('grant_type')).toBe('refresh_token')
    expect(p.get('refresh_token')).toBe('r-token')
    expect(p.has('code_verifier')).toBe(false)
  })
})

describe('a resposta de token', () => {
  const AGORA = 1_000_000

  it('lê o token e calcula quando expira', () => {
    const t = readTokenResponse({ access_token: 'a', expires_in: 3600 }, AGORA)
    expect(t.accessToken).toBe('a')
    expect(t.expiresAt).toBeGreaterThan(AGORA)
  })

  it('DESCONTA margem do prazo', () => {
    // Uma requisição que sai faltando dois segundos chega expirada, e o 401 que
    // volta seria lido como "sua conta foi desconectada".
    const t = readTokenResponse({ access_token: 'a', expires_in: 3600 }, AGORA)
    expect(t.expiresAt).toBeLessThan(AGORA + 3600 * 1000)
  })

  it('guarda o refresh token quando vem', () => {
    const t = readTokenResponse({ access_token: 'a', refresh_token: 'r', expires_in: 60 }, AGORA)
    expect(t.refreshToken).toBe('r')
  })

  it('renovação sem refresh token novo não inventa um', () => {
    // O provedor só manda uma vez. Um campo vazio aqui apagaria o que já temos.
    const t = readTokenResponse({ access_token: 'a', expires_in: 60 }, AGORA)
    expect(t.refreshToken).toBeUndefined()
  })

  it('erro do provedor vira exceção legível', () => {
    expect(() => readTokenResponse({ error: 'invalid_grant', error_description: 'expirou' }, AGORA))
      .toThrow(/expirou/)
  })

  it('resposta sem token lança em vez de devolver vazio', () => {
    expect(() => readTokenResponse({ token_type: 'Bearer' }, AGORA)).toThrow(/token de acesso/)
  })

  it('resposta que não é objeto não explode com TypeError', () => {
    expect(() => readTokenResponse('texto', AGORA)).toThrow(/formato que não sei ler/)
  })

  it('prazo ausente assume uma hora em vez de expirar na hora', () => {
    const t = readTokenResponse({ access_token: 'a' }, AGORA)
    expect(t.expiresAt).toBeGreaterThan(AGORA + 3000 * 1000)
  })
})

describe('validade', () => {
  it('token dentro do prazo serve', () => {
    expect(isFresh({ accessToken: 'a', expiresAt: 2000 }, 1000)).toBe(true)
  })

  it('token vencido não serve', () => {
    expect(isFresh({ accessToken: 'a', expiresAt: 1000 }, 2000)).toBe(false)
  })
})
