// Máquina de estado de uma leitura assíncrona.
//
// POR QUE ISTO É UM REDUTOR PURO, E NÃO SÓ useState DENTRO DO HOOK
//
// O regulamento exige loading, erro e vazio em TODA ação assíncrona. Escrever
// isso à mão em cada tela são N chances de esquecer um dos três — e o que
// realmente costuma quebrar não é o estado, é a CORRIDA: o usuário digita na
// busca, duas requisições saem, a mais lenta responde por último e sobrescreve o
// resultado da mais recente. A tela mostra o que a pessoa não pediu.
//
// Um redutor puro com identificador de requisição resolve isso e pode ser
// testado sem React, sem DOM e sem esperar tempo real passar.

export type AsyncStatus = 'idle' | 'loading' | 'ready' | 'error'

export interface AsyncState<T> {
  readonly status: AsyncStatus
  /**
   * O último resultado bem-sucedido. Sobrevive de propósito a um recarregamento:
   * sem isso a lista pisca vazia a cada tecla digitada na busca.
   */
  readonly data: T | null
  readonly error: string | null
  /** Identificador da requisição em voo. Resposta de id antigo é descartada. */
  readonly pending: number
}

export type AsyncAction<T> =
  | { readonly type: 'start'; readonly id: number }
  | { readonly type: 'resolve'; readonly id: number; readonly data: T }
  | { readonly type: 'reject'; readonly id: number; readonly error: string }
  | { readonly type: 'reset' }

export function initialAsyncState<T>(): AsyncState<T> {
  return { status: 'idle', data: null, error: null, pending: 0 }
}

export function asyncReducer<T>(state: AsyncState<T>, action: AsyncAction<T>): AsyncState<T> {
  switch (action.type) {
    case 'start':
      // `data` é mantido: durante o recarregamento a tela continua mostrando o
      // que já tinha, com indicação de atualizando. `error` é limpo — o erro
      // anterior não pertence à tentativa nova.
      return { status: 'loading', data: state.data, error: null, pending: action.id }

    case 'resolve':
      // Resposta atrasada de uma requisição que já foi substituída. Descartar em
      // silêncio é o comportamento correto: ela não é erro, só chegou tarde.
      if (action.id !== state.pending) return state
      return { status: 'ready', data: action.data, error: null, pending: state.pending }

    case 'reject':
      if (action.id !== state.pending) return state
      // `data` NÃO é apagado numa falha de recarregamento: jogar fora o que já
      // estava na tela transforma "não consegui atualizar" em "perdi tudo".
      return { status: 'error', data: state.data, error: action.error, pending: state.pending }

    case 'reset':
      return initialAsyncState<T>()
  }
}

/** Primeira carga: ainda não há nada para mostrar. */
export function isFirstLoad<T>(state: AsyncState<T>): boolean {
  return state.status === 'loading' && state.data === null
}

/** Recarregando com conteúdo na tela — merece indicação discreta, não esqueleto. */
export function isRefreshing<T>(state: AsyncState<T>): boolean {
  return state.status === 'loading' && state.data !== null
}

/**
 * Vazio de verdade: terminou, sem erro, e o resultado não tem itens.
 *
 * Vazio NÃO é um status: é uma leitura bem-sucedida cujo conteúdo está vazio.
 * Tratar como status faria a tela confundir "ainda carregando" com "não há nada",
 * que são mensagens opostas para o usuário.
 */
export function isEmpty<T>(state: AsyncState<T>, count: (data: T) => number): boolean {
  return state.status === 'ready' && state.data !== null && count(state.data) === 0
}

const MENSAGEM_GENERICA = 'Algo deu errado e não sei dizer o quê.'

/**
 * Mensagem legível a partir de qualquer coisa que tenha sido lançada.
 *
 * O `instanceof Error` decide sozinho, sem cair no `String(thrown)`: um Error
 * sem mensagem vira a palavra **"Error"** quando convertido para texto, e mostrar
 * isso na tela é pior que a frase genérica — parece informação e não é.
 */
export function toErrorMessage(thrown: unknown): string {
  if (thrown instanceof Error) {
    const message = thrown.message.trim()
    return message === '' ? MENSAGEM_GENERICA : message
  }
  const text = String(thrown ?? '').trim()
  return text === '' ? MENSAGEM_GENERICA : text
}
