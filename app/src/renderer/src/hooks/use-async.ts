import { useCallback, useEffect, useReducer, useRef } from 'react'
import {
  asyncReducer,
  initialAsyncState,
  isEmpty,
  isFirstLoad,
  isRefreshing,
  toErrorMessage,
  type AsyncState
} from './async-state'

export interface UseAsyncResult<T> {
  readonly state: AsyncState<T>
  /** Primeira carga: nada para mostrar ainda. */
  readonly firstLoad: boolean
  /** Recarregando com conteúdo na tela. */
  readonly refreshing: boolean
  readonly reload: () => void
}

/**
 * Executa uma leitura assíncrona e expõe loading / erro / dado.
 *
 * Toda a decisão de estado mora no redutor puro de `async-state.ts`, que é onde
 * ela é testada — inclusive a corrida entre respostas fora de ordem. Aqui fica
 * só o que é React: disparar no momento certo e não escrever em componente
 * desmontado.
 */
export function useAsync<T>(load: () => Promise<T>, deps: readonly unknown[]): UseAsyncResult<T> {
  const [state, dispatch] = useReducer(asyncReducer<T>, undefined, initialAsyncState<T>)

  const counter = useRef(0)
  const mounted = useRef(true)
  const loadRef = useRef(load)
  loadRef.current = load

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const run = useCallback(() => {
    counter.current += 1
    const id = counter.current
    dispatch({ type: 'start', id })

    loadRef.current().then(
      (data) => {
        // A guarda de montagem evita o aviso de atualizar componente desmontado;
        // a de identificador, no redutor, é o que impede resposta atrasada de
        // sobrescrever a mais recente.
        if (mounted.current) dispatch({ type: 'resolve', id, data })
      },
      (thrown: unknown) => {
        if (mounted.current) dispatch({ type: 'reject', id, error: toErrorMessage(thrown) })
      }
    )
  }, [])

  // `deps` governa quando recarregar — mesma semântica de useEffect.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(run, deps)

  return {
    state,
    firstLoad: isFirstLoad(state),
    refreshing: isRefreshing(state),
    reload: run
  }
}

/** Conveniência para listas paginadas: `vazio` já resolvido. */
export function useAsyncList<T>(
  load: () => Promise<{ items: T[] }>,
  deps: readonly unknown[]
): UseAsyncResult<{ items: T[] }> & { readonly empty: boolean } {
  const result = useAsync(load, deps)
  return { ...result, empty: isEmpty(result.state, (page) => page.items.length) }
}
