import type { ReactNode } from 'react'
import type { AsyncState } from '../hooks/async-state'

// Loading, erro e vazio num componente só.
//
// O regulamento exige os três em toda ação assíncrona. Repetir o `if` em cada
// seção é onde eles se perdem: alguém trata loading e erro, esquece o vazio, e a
// tela fica em branco sem explicar nada. Aqui o esquecimento não é possível —
// não há como renderizar a lista sem passar por este componente.

export interface AsyncBoundaryProps<T> {
  readonly state: AsyncState<T>
  readonly firstLoad: boolean
  readonly refreshing: boolean
  readonly empty?: boolean
  /** O que mostrar quando terminou e não há nada. */
  readonly emptyView?: ReactNode
  readonly onRetry?: () => void
  /** Quantas linhas de esqueleto na primeira carga. */
  readonly skeletonRows?: number
  readonly children: (data: T) => ReactNode
}

export function AsyncBoundary<T>({
  state,
  firstLoad,
  refreshing,
  empty = false,
  emptyView,
  onRetry,
  skeletonRows = 3,
  children
}: AsyncBoundaryProps<T>) {
  if (firstLoad) {
    return (
      <div className="group" aria-busy="true" aria-live="polite">
        {Array.from({ length: skeletonRows }, (_, i) => (
          <div key={i} className="row">
            <div className="skeleton" style={{ width: `${70 - i * 12}%` }} />
          </div>
        ))}
        <span className="sr-only">Carregando…</span>
      </div>
    )
  }

  // Erro com dado na tela é aviso, não substituição: o conteúdo continua e a
  // pessoa decide se tenta de novo. Erro sem dado ocupa a área toda, porque não
  // há mais nada para mostrar.
  const errorBanner =
    state.error !== null ? (
      <div className="notice" data-tone="danger" role="alert">
        {state.error}
        {onRetry !== undefined && (
          <>
            {' '}
            <button type="button" className="button" onClick={onRetry}>
              Tentar de novo
            </button>
          </>
        )}
      </div>
    ) : null

  if (state.error !== null && state.data === null) {
    return <div className="empty">{errorBanner}</div>
  }

  if (empty) {
    return (
      <>
        {errorBanner}
        <div className="group">
          <div className="empty">{emptyView ?? 'Nada por aqui ainda.'}</div>
        </div>
      </>
    )
  }

  if (state.data === null) return null

  return (
    <>
      {errorBanner}
      <div aria-busy={refreshing}>{children(state.data)}</div>
    </>
  )
}
