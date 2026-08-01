import { useCallback, useEffect, useState } from 'react'
import { AsyncBoundary } from '../async-boundary'
import { useAsyncList } from '../../hooks/use-async'
import { dayLabel, durationLabel, tailSummary, timeLabel } from '../../format'
import type { Session } from '../../../../data/session-repository'
import type { Preset, Summary } from '../../../../data/preset-repository'
import type { MeetingState, SummaryState } from '../../../../shared/ipc-contract'

// Reuniões: a que está acontecendo agora, e as que já aconteceram.
//
// AS DUAS NA MESMA TELA de propósito. Quem abre esta seção durante uma reunião
// quer ver que ela está andando; quem abre depois quer ler o que saiu. Separar em
// duas telas obrigaria a pessoa a adivinhar em qual delas está o que ela procura.

export function MeetingsSection() {
  const [meeting, setMeeting] = useState<MeetingState>({ phase: 'off' })
  const [aberta, setAberta] = useState<number | null>(null)
  const [texto, setTexto] = useState<string>('')
  const [renomeando, setRenomeando] = useState<number | null>(null)
  const [presets, setPresets] = useState<Preset[]>([])
  const [presetId, setPresetId] = useState<number | null>(null)
  const [resumo, setResumo] = useState<Summary | null>(null)
  const [estruturando, setEstruturando] = useState<SummaryState>({ phase: 'idle' })
  const [titulo, setTitulo] = useState('')

  const lista = useAsyncList<Session>(
    // `status: 'closed'` e não a lista toda: uma reunião DESCARTADA continua no
    // banco (a exclusão é lógica, como em todo model do projeto) e apareceria
    // aqui como uma linha vazia que a pessoa não pediu para guardar.
    useCallback(() => window.fala.sessions.list({ status: 'closed', pageSize: 100 }), []),
    []
  )

  useEffect(() => {
    // A inscrição vem ANTES da pergunta: entre uma e outra a reunião pode mudar
    // de fase, e um aviso perdido aí deixaria a tela parada até o próximo.
    const cancelar = window.fala.sessions.onMeetingState(setMeeting)
    void window.fala.sessions.meetingState().then(setMeeting)
    return cancelar
  }, [])

  useEffect(() => {
    const cancelar = window.fala.sessions.onSummaryState(setEstruturando)
    void window.fala.sessions.summaryState().then(setEstruturando)
    void window.fala.presets.list().then((lista) => {
      setPresets(lista)
      setPresetId((atual) => atual ?? lista[0]?.id ?? null)
    })
    return cancelar
  }, [])

  // A estruturação terminou: recarrega o texto da reunião aberta. Sem isto a
  // pessoa clicaria em "Organizar", veria o botão voltar ao normal, e nada
  // apareceria até fechar e abrir a reunião.
  const trabalhando = estruturando.phase === 'working'
  useEffect(() => {
    if (trabalhando || aberta === null) return
    void window.fala.sessions.summaryFor(aberta).then(setResumo)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trabalhando, aberta])

  // A reunião terminou: a lista ganhou uma linha nova. Recarregar aqui é o que
  // faz a tela mostrar o resultado sem a pessoa ter que sair e voltar.
  const emReuniao = meeting.phase !== 'off'
  useEffect(() => {
    if (!emReuniao) lista.reload()
    // `lista` muda de identidade a cada render do hook; incluí-la aqui faria o
    // efeito rodar em laço.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [emReuniao])

  async function abrir(sessao: Session) {
    if (aberta === sessao.id) {
      setAberta(null)
      return
    }
    setAberta(sessao.id)
    setTexto(await window.fala.sessions.fullText(sessao.id))
    setResumo(await window.fala.sessions.summaryFor(sessao.id))
  }

  async function salvarTitulo(id: number) {
    await window.fala.sessions.rename(id, titulo)
    setRenomeando(null)
    lista.reload()
  }

  async function apagar(id: number) {
    await window.fala.sessions.remove(id)
    if (aberta === id) setAberta(null)
    lista.reload()
  }

  return (
    <>
      <div className="panel-header">
        <h1 className="panel-title">Reuniões</h1>
      </div>

      <LiveMeeting state={meeting} />

      <AsyncBoundary
        state={lista.state}
        firstLoad={lista.firstLoad}
        refreshing={lista.refreshing}
        empty={lista.empty}
        onRetry={lista.reload}
        emptyView={
          <>
            <span className="headline">Nenhuma reunião ainda</span>
            Comece uma pelo botão acima, ou pelo ícone do Fala.AI ao lado do relógio.
          </>
        }
      >
        {(page) => (
          <div className="group">
            {page.items.map((sessao) => (
              <article key={sessao.id} className="meeting">
                <header className="meeting-top">
                  {renomeando === sessao.id
                    ? (
                        <input
                          className="field"
                          autoFocus
                          value={titulo}
                          aria-label="Nome da reunião"
                          onChange={(e) => setTitulo(e.target.value)}
                          onBlur={() => void salvarTitulo(sessao.id)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') void salvarTitulo(sessao.id)
                            if (e.key === 'Escape') setRenomeando(null)
                          }}
                        />
                      )
                    : (
                        <button
                          type="button"
                          className="meeting-name"
                          aria-expanded={aberta === sessao.id}
                          onClick={() => void abrir(sessao)}
                        >
                          {sessao.title ?? `Reunião de ${dayLabel(sessao.createdAt).toLowerCase()}`}
                        </button>
                      )}

                  <span className="meeting-meta">
                    {timeLabel(sessao.createdAt)} · {durationLabel(sessao.durationMs)}
                  </span>
                </header>

                {aberta === sessao.id && (
                  <div className="meeting-body">
                    <Estruturacao
                      sessionId={sessao.id}
                      presets={presets}
                      presetId={presetId}
                      onPresetChange={setPresetId}
                      resumo={resumo}
                      estado={estruturando}
                      onRefazer={() => { setResumo(null) }}
                    />

                    {/* Texto pré-formatado: os trechos vêm em parágrafos, e um
                        `<p>` por trecho perderia a separação que a pessoa espera. */}
                    <p className="meeting-text">{texto === '' ? 'Sem texto.' : texto}</p>
                    <div className="meeting-actions">
                      <button
                        type="button"
                        className="button"
                        onClick={() => { void navigator.clipboard.writeText(texto) }}
                      >
                        Copiar tudo
                      </button>
                      <button
                        type="button"
                        className="button"
                        onClick={() => {
                          setTitulo(sessao.title ?? '')
                          setRenomeando(sessao.id)
                        }}
                      >
                        Renomear
                      </button>
                      <button
                        type="button"
                        className="button"
                        data-tone="danger"
                        onClick={() => void apagar(sessao.id)}
                      >
                        Apagar
                      </button>
                    </div>
                  </div>
                )}
              </article>
            ))}
          </div>
        )}
      </AsyncBoundary>
    </>
  )
}

/** O cartão da reunião em curso. Fica no topo porque é o que muda. */
function LiveMeeting({ state }: { state: MeetingState }) {
  if (state.phase === 'off') {
    return (
      <div className="live" data-active="false">
        <div className="live-text">
          <strong>Gravar uma reunião</strong>
          <span>
            O Fala.AI transcreve enquanto a conversa acontece e guarda o texto aqui.
            Nada é colado no que você estiver escrevendo.
          </span>
        </div>
        <button
          type="button"
          className="button"
          data-primary="true"
          onClick={() => { void window.fala.sessions.startMeeting() }}
        >
          Começar
        </button>
      </div>
    )
  }

  const pausada = state.phase === 'paused'

  return (
    <div className="live" data-active="true" data-paused={pausada}>
      <div className="live-text">
        {/* `aria-live` polido: o contador muda a cada trecho, e assertivo
            interromperia o leitor de tela a cada vinte segundos. */}
        {/* A duração só aparece depois de existir. `durationLabel(0)` devolve
            travessão, e "Gravando · —" no primeiro segundo lê como erro. */}
        <strong aria-live="polite">
          {pausada ? 'Reunião pausada' : 'Gravando'}
          {state.meeting.durationMs > 0 ? ` · ${durationLabel(state.meeting.durationMs)}` : ''}
        </strong>
        <span>
          {state.meeting.chunks === 0
            ? 'Aguardando o primeiro trecho…'
            : `${state.meeting.chunks} trecho${state.meeting.chunks === 1 ? '' : 's'} transcrito${state.meeting.chunks === 1 ? '' : 's'}`}
          {state.meeting.lastText === '' ? '' : ` — “${tailSummary(state.meeting.lastText)}”`}
        </span>
      </div>

      {/* O AVISO QUE EVITA PERDER UMA REUNIÃO INTEIRA.
          Sem o áudio do sistema, só a sua voz é gravada. Descobrir isso no fim
          de quarenta minutos não tem conserto; aqui ainda dá tempo. */}
      {!state.meeting.hearingOthers && (
        <span className="live-alerta" role="alert">
          Só o seu microfone está sendo gravado — o áudio da reunião não foi
          capturado. Encerre e comece de novo, ou siga sabendo que só a sua fala
          entra no texto.
        </span>
      )}

      <div className="live-actions">
        <button
          type="button"
          className="button"
          onClick={() => {
            void (pausada
              ? window.fala.sessions.resumeMeeting()
              : window.fala.sessions.pauseMeeting())
          }}
        >
          {pausada ? 'Retomar' : 'Pausar'}
        </button>
        <button
          type="button"
          className="button"
          data-primary="true"
          onClick={() => { void window.fala.sessions.finishMeeting() }}
        >
          Encerrar
        </button>
      </div>
    </div>
  )
}

interface EstruturacaoProps {
  readonly sessionId: number
  readonly presets: Preset[]
  readonly presetId: number | null
  onPresetChange(id: number): void
  readonly resumo: Summary | null
  readonly estado: SummaryState
  onRefazer(): void
}

/**
 * A estruturação por tópicos.
 *
 * Fica ACIMA da transcrição crua quando existe, porque é o que a pessoa vai ler.
 * Mas a transcrição continua logo abaixo, inteira: o resumo é artefato derivado,
 * e se o modelo inventar é o texto original que vale.
 */
function Estruturacao(props: EstruturacaoProps) {
  const { sessionId, presets, presetId, onPresetChange, resumo, estado, onRefazer } = props

  const trabalhandoAqui = estado.phase === 'working' && estado.sessionId === sessionId
  const falhouAqui = estado.phase === 'failed' && estado.sessionId === sessionId

  async function organizar() {
    if (presetId === null) return
    await window.fala.sessions.summarize(sessionId, presetId)
  }

  async function apagar() {
    await window.fala.sessions.removeSummary(sessionId)
    onRefazer()
  }

  return (
    <div className="resumo">
      <div className="resumo-controles">
        <label className="resumo-rotulo" htmlFor={`preset-${sessionId}`}>
          Organizar como
        </label>
        <select
          id={`preset-${sessionId}`}
          className="field"
          value={presetId ?? ''}
          disabled={trabalhandoAqui}
          onChange={(e) => onPresetChange(Number(e.target.value))}
        >
          {presets.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>

        <button
          type="button"
          className="button"
          data-primary="true"
          disabled={trabalhandoAqui || presetId === null}
          onClick={() => { void organizar() }}
        >
          {trabalhandoAqui ? 'Organizando…' : resumo === null ? 'Organizar' : 'Refazer'}
        </button>

        {resumo !== null && !trabalhandoAqui && (
          <button type="button" className="button" onClick={() => { void apagar() }}>
            Apagar organização
          </button>
        )}
      </div>

      {falhouAqui && (
        <p className="resumo-erro" role="alert">{estado.reason}</p>
      )}

      {resumo !== null && (
        <div className="resumo-texto">
          <div className="resumo-cabecalho">
            <span className="resumo-preset">{resumo.presetName}</span>
            <button
              type="button"
              className="button"
              onClick={() => { void navigator.clipboard.writeText(resumo.text) }}
            >
              Copiar
            </button>
          </div>
          {/* Markdown mostrado como texto pré-formatado.
              Renderizar exigiria uma biblioteca e um sanitizador — este texto vem
              de um modelo, e injetar HTML gerado por IA numa janela com acesso ao
              bridge é o tipo de porta que não se abre por conveniência. */}
          <p className="resumo-corpo">{resumo.text}</p>
        </div>
      )}
    </div>
  )
}
