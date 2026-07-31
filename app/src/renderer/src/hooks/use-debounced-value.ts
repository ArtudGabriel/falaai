import { useEffect, useState } from 'react'

/**
 * Atrasa a propagação de um valor que muda rápido.
 *
 * A corrida entre respostas já é resolvida no `async-state`, então isto não é
 * questão de correção: é de não disparar uma ida ao processo main por tecla
 * digitada. Numa busca de dez letras, são nove viagens que ninguém leu.
 */
export function useDebouncedValue<T>(value: T, delayMs = 250): T {
  const [debounced, setDebounced] = useState(value)

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs)
    return () => clearTimeout(timer)
  }, [value, delayMs])

  return debounced
}
