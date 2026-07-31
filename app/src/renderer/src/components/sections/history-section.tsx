import { useCallback, useState } from 'react'
import { AsyncBoundary } from '../async-boundary'
import { useAsync, useAsyncList } from '../../hooks/use-async'
import { useDebouncedValue } from '../../hooks/use-debounced-value'
import { dayLabel, groupByDay, timeLabel } from '../../format'
import type { Dictation } from '../../../../data/dictation-repository'

export function HistorySection() {
  const [search, setSearch] = useState('')
  const [copiedId, setCopiedId] = useState<number | null>(null)
  const [confirmingClear, setConfirmingClear] = useState(false)
  const debounced = useDebouncedValue(search)

  const list = useAsyncList<Dictation>(
    useCallback(() => window.fala.history.list({ search: debounced, pageSize: 100 }), [debounced]),
    [debounced]
  )
  const stats = useAsync(useCallback(() => window.fala.history.stats(), []), [])

  const refreshAll = useCallback(() => {
    list.reload()
    stats.reload()
  }, [list, stats])

  async function copy(item: Dictation) {
    await window.fala.history.copy(item.text)
    setCopiedId(item.id)
    setTimeout(() => setCopiedId(null), 1400)
  }

  async function remove(item: Dictation) {
    await window.fala.history.remove(item.id)
    refreshAll()
  }

  async function clearAll() {
    await window.fala.history.clear()
    setConfirmingClear(false)
    refreshAll()
  }

  return (
    <>
      <div className="panel-header">
        <h1 className="panel-title">Histórico</h1>
        <input
          className="field search"
          type="search"
          placeholder="Buscar no que você ditou…"
          aria-label="Buscar no histórico"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </div>

      {stats.state.data !== null && stats.state.data.total > 0 && (
        <p className="panel-lede">
          {stats.state.data.total} ditado{stats.state.data.total === 1 ? '' : 's'} ·{' '}
          {stats.state.data.words} palavras · {stats.state.data.averageWpm} palavras por minuto
        </p>
      )}

      <AsyncBoundary
        state={list.state}
        firstLoad={list.firstLoad}
        refreshing={list.refreshing}
        empty={list.empty}
        onRetry={list.reload}
        emptyView={
          debounced.trim() === '' ? (
            <>
              <span className="headline">Você ainda não ditou nada</span>
              Aperte o atalho, fale, e o texto aparece onde o cursor está.
            </>
          ) : (
            <>
              <span className="headline">Nenhum ditado com “{debounced}”</span>
              Tente outra palavra.
            </>
          )
        }
      >
        {(page) =>
          groupByDay(page.items, (item) => item.createdAt).map(([day, items]) => (
            <section key={day}>
              <h2 className="day-heading">{dayLabel(items[0]?.createdAt ?? day)}</h2>
              <div className="group">
                {items.map((item) => (
                  <div className="row" data-align="top" key={item.id}>
                    <span className="time">{timeLabel(item.createdAt)}</span>
                    <p className="dictation-text">{item.text}</p>
                    <div className="control">
                      {item.engine !== null && <span className="engine-tag">{item.engine}</span>}
                      <button type="button" className="button" onClick={() => copy(item)}>
                        {copiedId === item.id ? 'Copiado' : 'Copiar'}
                      </button>
                      <button
                        type="button"
                        className="button"
                        data-tone="danger"
                        aria-label={`Apagar ditado das ${timeLabel(item.createdAt)}`}
                        onClick={() => remove(item)}
                      >
                        Apagar
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ))
        }
      </AsyncBoundary>

      {list.empty === false && list.state.data !== null && (
        <div className="version-footer">
          {confirmingClear ? (
            <span className="control">
              Apagar todo o histórico? Isso não tem desfazer.
              <button type="button" className="button" data-tone="danger" onClick={clearAll}>
                Apagar tudo
              </button>
              <button type="button" className="button" onClick={() => setConfirmingClear(false)}>
                Cancelar
              </button>
            </span>
          ) : (
            <button type="button" className="button" onClick={() => setConfirmingClear(true)}>
              Limpar histórico
            </button>
          )}
        </div>
      )}
    </>
  )
}
