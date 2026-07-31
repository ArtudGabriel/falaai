import { useCallback, useEffect, useRef, useState } from 'react'
import { AsyncBoundary } from '../async-boundary'
import { useAsync } from '../../hooks/use-async'
import type { AppSettings, SettingKey } from '../../../../shared/ipc-contract'

// Captura de atalho: o botão mostra a combinação atual e, clicado, escuta o
// próximo `keydown`.
//
// O ouvinte é global e em fase de CAPTURA, com preventDefault: enquanto o modo
// está ligado, nada mais na janela reage ao teclado. Sem isso, gravar "Ctrl+A"
// selecionaria o texto da tela junto, e gravar "Tab" moveria o foco para fora do
// próprio botão que está capturando.

const MODIFIERS = new Set(['Control', 'Shift', 'Alt', 'Meta'])

function describeEvent(event: KeyboardEvent): string {
  const parts: string[] = []
  if (event.ctrlKey) parts.push('ctrl')
  if (event.shiftKey) parts.push('shift')
  if (event.altKey) parts.push('alt')
  if (event.metaKey) parts.push('win')
  parts.push(event.code.replace(/^Key|^Digit/, '').toLowerCase())
  return parts.join('+')
}

function ShortcutCapture({ value, onSave }: {
  readonly value: string
  readonly onSave: (spec: string) => void
}) {
  const [capturing, setCapturing] = useState(false)
  const [refusal, setRefusal] = useState<string | null>(null)
  const button = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!capturing) return

    async function onKeyDown(event: KeyboardEvent) {
      event.preventDefault()
      event.stopPropagation()

      // Esc SOZINHO cancela. Com modificador é combinação legítima, então não
      // pode ser sequestrado pelo cancelamento.
      if (event.code === 'Escape' && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey) {
        setCapturing(false)
        setRefusal(null)
        return
      }
      // Só modificadores segurados: a pessoa está no meio da combinação.
      if (MODIFIERS.has(event.key)) return

      const spec = describeEvent(event)
      const verdict = await window.fala.settings.validateShortcut(spec)
      if (!verdict.ok) {
        // A recusa NÃO sai do modo de captura: quem acabou de descobrir a regra
        // quer tentar outra tecla agora.
        setRefusal(verdict.reason ?? 'Essa combinação não pode ser usada.')
        return
      }
      setCapturing(false)
      setRefusal(null)
      onSave(spec)
    }

    // Saídas que não são o teclado. Enquanto o modo está ligado a janela fica
    // surda: sem elas, um clique fora ou um alt-tab deixariam a pessoa sem
    // conseguir digitar em lugar nenhum, e sem pista do porquê.
    function leave() {
      setCapturing(false)
      setRefusal(null)
    }
    function onMouseDown(event: MouseEvent) {
      if (button.current?.contains(event.target as Node) !== true) leave()
    }

    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('mousedown', onMouseDown, true)
    window.addEventListener('blur', leave)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('mousedown', onMouseDown, true)
      window.removeEventListener('blur', leave)
    }
  }, [capturing, onSave])

  return (
    <div className="control" style={{ flexDirection: 'column', alignItems: 'flex-end' }}>
      <button
        ref={button}
        type="button"
        className="shortcut-capture"
        data-capturing={capturing}
        onClick={() => {
          setRefusal(null)
          setCapturing(!capturing)
        }}
      >
        {capturing ? 'Pressione a combinação…' : value}
      </button>
      {capturing && refusal === null && <span className="hint">Esc cancela</span>}
      {refusal !== null && (
        <span className="notice" data-tone="danger" role="alert">
          {refusal}
        </span>
      )}
    </div>
  )
}

export function ShortcutsSection() {
  const settings = useAsync(useCallback(() => window.fala.settings.all(), []), [])

  const update = useCallback(
    async <K extends SettingKey>(key: K, value: AppSettings[K]) => {
      await window.fala.settings.set(key, value)
      settings.reload()
    },
    [settings]
  )

  return (
    <>
      <h1 className="panel-title">Atalhos</h1>
      <p className="panel-lede">Como você liga a gravação sem tirar as mãos do teclado.</p>

      <AsyncBoundary
        state={settings.state}
        firstLoad={settings.firstLoad}
        refreshing={settings.refreshing}
        onRetry={settings.reload}
        skeletonRows={4}
      >
        {(current) => (
          <>
            <div className="group">
              <div className="row">
                <div className="info">
                  <div className="label">Atalho principal</div>
                  <div className="hint">Aperte uma vez para gravar, de novo para transcrever.</div>
                </div>
                <ShortcutCapture
                  value={current.toggleShortcut}
                  onSave={(spec) => update('toggleShortcut', spec)}
                />
              </div>

              <div className="row">
                <div className="info">
                  <div className="label">Segurar para falar</div>
                  <div className="hint">Grava enquanto a tecla estiver pressionada.</div>
                </div>
                <ShortcutCapture
                  value={current.pushToTalkShortcut}
                  onSave={(spec) => update('pushToTalkShortcut', spec)}
                />
              </div>

              <div className="row">
                <div className="hint">
                  <span className="kbd">Esc</span> cancela a gravação em andamento.
                </div>
              </div>
            </div>

            <h2 className="group-title">Ditado</h2>
            <div className="group">
              <div className="row">
                <div className="info">
                  <div className="label">Idioma</div>
                  <div className="hint">Trocar reinicia o motor de transcrição.</div>
                </div>
                <select
                  className="select"
                  aria-label="Idioma do ditado"
                  value={current.language}
                  onChange={(event) => update('language', event.target.value as AppSettings['language'])}
                >
                  <option value="pt">Português</option>
                  <option value="en">English</option>
                  <option value="auto">Detectar automaticamente</option>
                </select>
              </div>

              <div className="row">
                <div className="info">
                  <div className="label">Comandos de voz</div>
                  <div className="hint">
                    Falar “vírgula”, “nova linha” ou “apaga isso” vira pontuação e edição.
                  </div>
                </div>
                <button
                  type="button"
                  className="switch"
                  role="switch"
                  aria-checked={current.voiceCommandsEnabled}
                  aria-label="Comandos de voz"
                  onClick={() => update('voiceCommandsEnabled', !current.voiceCommandsEnabled)}
                />
              </div>

              <div className="row">
                <div className="info">
                  <div className="label">Abrir junto com o Windows</div>
                  <div className="hint">O Fala.AI fica pronto assim que você liga o computador.</div>
                </div>
                <button
                  type="button"
                  className="switch"
                  role="switch"
                  aria-checked={current.launchAtLogin}
                  aria-label="Abrir junto com o Windows"
                  onClick={() => update('launchAtLogin', !current.launchAtLogin)}
                />
              </div>
            </div>
          </>
        )}
      </AsyncBoundary>
    </>
  )
}
