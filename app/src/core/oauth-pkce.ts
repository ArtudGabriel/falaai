// As peças puras do OAuth com PKCE.
//
// POR QUE PKCE NUM APP DE DESKTOP
//
// Um aplicativo instalado não guarda segredo: qualquer pessoa abre o binário e lê
// o que estiver lá dentro. O fluxo clássico, que troca código por token usando um
// `client_secret`, assume um servidor — e aqui não há. Quem interceptasse o código
// no retorno faria a troca sozinho.
//
// PKCE resolve sem segredo: quem inicia o fluxo sorteia um `verifier`, manda ao
// provedor apenas o HASH dele, e só apresenta o valor original na hora da troca.
// Interceptar o código não basta; seria preciso também adivinhar o verifier.
//
// Este arquivo não faz rede nem toca no relógio: é montagem de URL e de corpo de
// requisição. É a metade que dá para conferir sem conta no Google.

/** Só o que precisamos de um gerador de aleatoriedade, para o teste substituir. */
export interface Randomness {
  /** `n` bytes imprevisíveis. */
  bytes(n: number): Uint8Array
  /** SHA-256 do texto, em base64url. */
  sha256(text: string): string
}

export interface PkcePair {
  readonly verifier: string
  readonly challenge: string
  /** Anti-CSRF: volta na URL de retorno e precisa bater. */
  readonly state: string
}

/**
 * 32 bytes viram 43 caracteres em base64url.
 *
 * A RFC 7636 exige entre 43 e 128. Menos que isso é adivinhável; o mínimo já é
 * 256 bits de entropia.
 */
const VERIFIER_BYTES = 32

/** base64url: sem `+`, sem `/`, sem `=`. Os três quebram numa query string. */
export function base64url(bytes: Uint8Array): string {
  let binario = ''
  for (const b of bytes) binario += String.fromCharCode(b)
  return btoa(binario).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function createPkce(random: Randomness): PkcePair {
  const verifier = base64url(random.bytes(VERIFIER_BYTES))
  return {
    verifier,
    challenge: random.sha256(verifier),
    state: base64url(random.bytes(16))
  }
}

export interface AuthUrlOptions {
  readonly clientId: string
  readonly redirectUri: string
  readonly scopes: readonly string[]
  readonly pkce: PkcePair
  readonly authEndpoint: string
}

export function buildAuthUrl(options: AuthUrlOptions): string {
  const url = new URL(options.authEndpoint)
  const p = url.searchParams

  p.set('client_id', options.clientId)
  p.set('redirect_uri', options.redirectUri)
  p.set('response_type', 'code')
  p.set('scope', options.scopes.join(' '))
  p.set('code_challenge', options.pkce.challenge)
  // S256 e nunca `plain`. Com `plain` o desafio É o verifier, e o PKCE deixa de
  // proteger contra quem lê a URL.
  p.set('code_challenge_method', 'S256')
  p.set('state', options.pkce.state)
  // `offline` é o que faz o Google devolver refresh token. Sem ele a conexão
  // morre em uma hora e a pessoa reautoriza todo dia.
  p.set('access_type', 'offline')
  // Sem isto o Google só manda refresh token na PRIMEIRA autorização de cada
  // conta — reconectar depois devolveria acesso que expira e não renova.
  p.set('prompt', 'consent')

  return url.toString()
}

export type CallbackResult =
  | { readonly ok: true; readonly code: string }
  | { readonly ok: false; readonly reason: string }

/**
 * Lê o retorno do provedor.
 *
 * O `state` é conferido AQUI. Sem essa checagem, qualquer página aberta no
 * navegador poderia chamar `http://127.0.0.1:porta/?code=...` com um código de
 * outra conta e ligar a agenda de um estranho ao aplicativo.
 */
export function readCallback(rawUrl: string, expectedState: string): CallbackResult {
  let url: URL
  try {
    url = new URL(rawUrl, 'http://127.0.0.1')
  } catch {
    return { ok: false, reason: 'o navegador devolveu um endereço que não entendi' }
  }

  const erro = url.searchParams.get('error')
  if (erro !== null) {
    return {
      ok: false,
      reason: erro === 'access_denied'
        ? 'você recusou o acesso à agenda'
        : `o Google recusou a autorização: ${erro}`
    }
  }

  const state = url.searchParams.get('state')
  if (state === null || state !== expectedState) {
    return { ok: false, reason: 'a resposta não corresponde ao pedido que fizemos' }
  }

  const code = url.searchParams.get('code')
  if (code === null || code === '') {
    return { ok: false, reason: 'o Google não devolveu o código de autorização' }
  }

  return { ok: true, code }
}

export interface TokenRequest {
  readonly clientId: string
  readonly clientSecret?: string
  readonly redirectUri: string
  readonly verifier: string
}

/** Corpo da troca de código por token. */
export function buildTokenBody(request: TokenRequest, code: string): string {
  const p = new URLSearchParams()
  p.set('client_id', request.clientId)
  p.set('code', code)
  p.set('code_verifier', request.verifier)
  p.set('grant_type', 'authorization_code')
  p.set('redirect_uri', request.redirectUri)
  // O Google emite um `client_secret` até para cliente do tipo "app instalado",
  // e a própria documentação dele reconhece que ali isso não é segredo. Vai
  // quando existe, porque o endpoint o exige; quem protege é o PKCE.
  if (request.clientSecret !== undefined && request.clientSecret !== '') {
    p.set('client_secret', request.clientSecret)
  }
  return p.toString()
}

/** Corpo da renovação. */
export function buildRefreshBody(request: Omit<TokenRequest, 'verifier' | 'redirectUri'>, refreshToken: string): string {
  const p = new URLSearchParams()
  p.set('client_id', request.clientId)
  p.set('refresh_token', refreshToken)
  p.set('grant_type', 'refresh_token')
  if (request.clientSecret !== undefined && request.clientSecret !== '') {
    p.set('client_secret', request.clientSecret)
  }
  return p.toString()
}

export interface TokenSet {
  readonly accessToken: string
  /** Ausente na renovação: o provedor só manda uma vez. */
  readonly refreshToken?: string
  /** Instante em que expira, em ms. */
  readonly expiresAt: number
}

/**
 * Lê a resposta de token.
 *
 * Desconta um minuto do prazo: uma requisição que sai faltando dois segundos
 * chega expirada, e o erro que volta é 401 — que a tela leria como "sua conta
 * foi desconectada".
 */
export function readTokenResponse(corpo: unknown, now: number): TokenSet {
  if (typeof corpo !== 'object' || corpo === null) {
    throw new Error('o Google respondeu num formato que não sei ler')
  }

  const r = corpo as Record<string, unknown>

  if (typeof r.error === 'string') {
    const detalhe = typeof r.error_description === 'string' ? `: ${r.error_description}` : ''
    throw new Error(`o Google recusou${detalhe}`)
  }

  if (typeof r.access_token !== 'string' || r.access_token === '') {
    throw new Error('a resposta do Google não trouxe o token de acesso')
  }

  const segundos = typeof r.expires_in === 'number' && r.expires_in > 0 ? r.expires_in : 3600
  const margem = 60

  return {
    accessToken: r.access_token,
    ...(typeof r.refresh_token === 'string' && r.refresh_token !== ''
      ? { refreshToken: r.refresh_token }
      : {}),
    expiresAt: now + Math.max(0, segundos - margem) * 1000
  }
}

/** O token ainda serve? */
export function isFresh(token: TokenSet, now: number): boolean {
  return token.expiresAt > now
}
