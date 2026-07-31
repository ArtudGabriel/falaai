import { useCallback, useState } from 'react'
import { AsyncBoundary } from '../async-boundary'
import { useAsync } from '../../hooks/use-async'
import type { EngineDisplay } from '../../../../core/engines/engine-registry'
import type { QuotaState } from '../../../../core/engines/quota'

// Escolha do motor de transcrição.
//
// A ETIQUETA DE PRIVACIDADE APARECE ANTES DA ESCOLHA, sempre, inclusive na opção
// não selecionada. Quem está decidindo precisa saber o que está escolhendo —
// escondê-la atrás da seleção a transformaria em letra miúda pós-consentimento.
// O valor vem do campo `leavesMachine` do motor, que é obrigatório e sem padrão.

function PrivacyTag({ leavesMachine }: { readonly leavesMachine: boolean }) {
  return (
    <span className="privacy-tag" data-leaves={leavesMachine}>
      {leavesMachine ? 'O áudio sai da sua máquina' : 'O áudio nunca sai da sua máquina'}
    </span>
  )
}

function QuotaBar({ quota }: { readonly quota: QuotaState }) {
  const full = quota.percent >= 90
  return (
    <div>
      <div className="quota-header">
        <span>Uso estimado de hoje</span>
        {/* O número acompanha a barra: cor não pode ser o único portador. */}
        <span className="quota-count" data-full={full}>
          {quota.used} / {quota.limit} · {quota.percent}%
        </span>
      </div>
      <div
        className="quota-track"
        role="progressbar"
        aria-valuenow={quota.percent}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label="Uso da cota diária"
      >
        <div className="quota-fill" data-full={full} style={{ width: `${quota.percent}%` }} />
      </div>
      <p className="row hint" style={{ padding: 'var(--space-2) 0 0' }}>
        Estimativa contada nesta máquina. A mesma chave usada em outro computador não aparece aqui,
        e quem decide o limite de verdade é o provedor.
      </p>
    </div>
  )
}

function CredentialForm({ engine, onSaved }: {
  readonly engine: EngineDisplay
  readonly onSaved: () => void
}) {
  const [values, setValues] = useState<Record<string, string>>({})
  const [reveal, setReveal] = useState(false)
  const [notice, setNotice] = useState<{ tone: 'danger' | 'success'; text: string } | null>(null)
  const [saving, setSaving] = useState(false)

  const required = engine.fields.filter((field) => field.required === true)
  const complete = required.every((field) => (values[field.key] ?? '').trim() !== '')

  async function save() {
    setSaving(true)
    try {
      for (const field of engine.fields) {
        const value = values[field.key] ?? ''
        if (value.trim() === '') continue
        const result = await window.fala.engines.saveCredential(engine.id, field.key, value)
        if (!result.ok) {
          setNotice({ tone: 'danger', text: result.reason })
          return
        }
      }
      // O valor some da memória da tela assim que é aceito.
      setValues({})
      setReveal(false)
      setNotice({ tone: 'success', text: 'Salvo. O motor está pronto para usar.' })
      onSaved()
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="expanded">
      {engine.fields.map((field) => (
        <div className="row" key={field.key} style={{ padding: 0 }}>
          <div className="info">
            <div className="label">{field.label}</div>
            {field.help !== undefined && <div className="hint">{field.help}</div>}
          </div>
          <div className="control">
            <input
              className="field mono"
              /* type=password por padrão: Preferências é justamente a tela que
                 se abre numa chamada de vídeo compartilhando a tela. */
              type={field.kind === 'secret' && !reveal ? 'password' : 'text'}
              autoComplete="off"
              spellCheck={false}
              aria-label={field.label}
              value={values[field.key] ?? ''}
              onChange={(event) => {
                setValues({ ...values, [field.key]: event.target.value })
                setNotice(null)
              }}
            />
            {field.kind === 'secret' && (
              <button type="button" className="button" onClick={() => setReveal(!reveal)}>
                {reveal ? 'Ocultar' : 'Mostrar'}
              </button>
            )}
          </div>
        </div>
      ))}

      <div className="control">
        <button
          type="button"
          className="button"
          data-primary="true"
          disabled={!complete || saving}
          onClick={save}
        >
          {saving ? 'Salvando…' : 'Salvar e ativar'}
        </button>
        {notice !== null && (
          <span className="notice" data-tone={notice.tone} role="status">
            {notice.text}
          </span>
        )}
      </div>
    </div>
  )
}

export function EnginesSection() {
  const engines = useAsync(useCallback(() => window.fala.engines.list(), []), [])
  const [selected, setSelected] = useState<string | null>(null)
  const [quota, setQuota] = useState<QuotaState | null>(null)

  const choose = useCallback(async (engine: EngineDisplay) => {
    setSelected(engine.id)
    await window.fala.engines.select(engine.id)
    setQuota(engine.quota === null ? null : await window.fala.engines.quota(engine.id))
  }, [])

  return (
    <>
      <h1 className="panel-title">Transcrição</h1>
      <p className="panel-lede">
        Como a sua fala vira texto. Você pode trocar quando quiser.
      </p>

      <AsyncBoundary
        state={engines.state}
        firstLoad={engines.firstLoad}
        refreshing={engines.refreshing}
        onRetry={engines.reload}
      >
        {(list) => (
          <div className="group">
            {list.map((engine) => {
              const active = selected === engine.id
              return (
                <div key={engine.id}>
                  <div
                    className="row"
                    data-align="top"
                    role="radio"
                    aria-checked={active}
                    tabIndex={0}
                    onClick={() => choose(engine)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault()
                        choose(engine)
                      }
                    }}
                    style={{ cursor: 'pointer' }}
                  >
                    <div className="info">
                      <div className="label">{engine.name}</div>
                      <div className="hint">{engine.description}</div>
                      <PrivacyTag leavesMachine={engine.leavesMachine} />
                    </div>
                    <div className="radio" data-checked={active} />
                  </div>

                  {active && engine.needsSetup && (
                    <CredentialForm engine={engine} onSaved={engines.reload} />
                  )}
                  {active && engine.ready && quota !== null && (
                    <div className="expanded">
                      <QuotaBar quota={quota} />
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </AsyncBoundary>
    </>
  )
}
