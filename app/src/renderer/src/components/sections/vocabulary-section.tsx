import { useCallback, useState } from 'react'
import { AsyncBoundary } from '../async-boundary'
import { useAsyncList } from '../../hooks/use-async'
import { useDebouncedValue } from '../../hooks/use-debounced-value'
import type { VocabularyEntry } from '../../../../data/vocabulary-repository'

// Vocabulário: nomes próprios, marcas e jargão que o motor erra.
//
// A recusa do cadastro aparece ao lado do campo, não num alerta global: o motivo
// ("esse termo já existe", "o substituto contém o termo") só faz sentido junto do
// que a pessoa acabou de digitar.

export function VocabularySection() {
  const [search, setSearch] = useState('')
  const [term, setTerm] = useState('')
  const [replacement, setReplacement] = useState('')
  const [refusal, setRefusal] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const debounced = useDebouncedValue(search)

  const list = useAsyncList<VocabularyEntry>(
    useCallback(() => window.fala.vocabulary.list({ search: debounced, pageSize: 100 }), [debounced]),
    [debounced]
  )

  async function add(event: React.FormEvent) {
    event.preventDefault()
    if (term.trim() === '' || saving) return

    setSaving(true)
    try {
      const result = await window.fala.vocabulary.create({ term, replacement })
      if (!result.ok) {
        setRefusal(result.reason)
        return
      }
      setTerm('')
      setReplacement('')
      setRefusal(null)
      list.reload()
    } finally {
      setSaving(false)
    }
  }

  async function toggle(entry: VocabularyEntry) {
    await window.fala.vocabulary.update(entry.id, { enabled: !entry.enabled })
    list.reload()
  }

  async function remove(entry: VocabularyEntry) {
    await window.fala.vocabulary.remove(entry.id)
    list.reload()
  }

  return (
    <>
      <div className="panel-header">
        <h1 className="panel-title">Vocabulário</h1>
        <input
          className="field search"
          type="search"
          placeholder="Buscar termo…"
          aria-label="Buscar no vocabulário"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </div>

      <p className="panel-lede">
        Palavras que a transcrição erra sempre — nome de cliente, marca, jargão do seu trabalho.
        Cadastre a forma errada e a certa. Deixe a forma certa em branco se você só quer ajudar o
        motor a reconhecer a palavra.
      </p>

      <h2 className="group-title">Adicionar</h2>
      <form className="group" onSubmit={add}>
        <div className="row">
          <input
            className="field"
            placeholder="O que sai errado (ex: supa base)"
            aria-label="Termo que o motor erra"
            aria-invalid={refusal !== null}
            value={term}
            onChange={(event) => {
              setTerm(event.target.value)
              setRefusal(null)
            }}
          />
          <span aria-hidden="true">→</span>
          <input
            className="field"
            placeholder="Como deve sair (ex: Supabase)"
            aria-label="Forma correta"
            value={replacement}
            onChange={(event) => setReplacement(event.target.value)}
          />
          <button
            type="submit"
            className="button"
            data-primary="true"
            disabled={term.trim() === '' || saving}
          >
            {saving ? 'Salvando…' : 'Adicionar'}
          </button>
        </div>
        {refusal !== null && (
          <div className="row">
            <span className="notice" data-tone="danger" role="alert">
              {refusal}
            </span>
          </div>
        )}
      </form>

      <h2 className="group-title">Cadastrados</h2>
      <AsyncBoundary
        state={list.state}
        firstLoad={list.firstLoad}
        refreshing={list.refreshing}
        empty={list.empty}
        onRetry={list.reload}
        emptyView={
          debounced.trim() === '' ? (
            <>
              <span className="headline">Nenhum termo cadastrado</span>
              É o ajuste que mais melhora a transcrição, e leva dois minutos.
            </>
          ) : (
            <>
              <span className="headline">Nada com “{debounced}”</span>
            </>
          )
        }
      >
        {(page) => (
          <div className="group">
            {page.items.map((entry) => (
              <div className="row" key={entry.id}>
                <span className="term">
                  <span className="from">{entry.term}</span>
                  <span className="arrow" aria-hidden="true">→</span>
                  <span className="to">{entry.replacement ?? '— só enviesa o motor'}</span>
                </span>
                <div className="control">
                  <button
                    type="button"
                    className="switch"
                    role="switch"
                    aria-checked={entry.enabled}
                    aria-label={`${entry.enabled ? 'Desativar' : 'Ativar'} ${entry.term}`}
                    onClick={() => toggle(entry)}
                  />
                  <button
                    type="button"
                    className="button"
                    data-tone="danger"
                    aria-label={`Apagar ${entry.term}`}
                    onClick={() => remove(entry)}
                  >
                    Apagar
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </AsyncBoundary>
    </>
  )
}
