import { bytesLabel } from '../format'
import type { SetupStatus } from '../../../shared/ipc-contract'
import './setup.css'

// A primeira tela que a pessoa vê.
//
// O TEXTO É O PRODUTO AQUI. Quem abre o Fala.AI quer ditar, e a primeira coisa
// que encontra é um pedido para baixar 1,6 GB. Se o texto não disser em uma
// frase por que isso é necessário e o que ela ganha, ela fecha.
//
// Por isso: nada de "modelo de inferência", "quantização" ou "whisper.cpp". O
// que importa é que o áudio não sai do computador — que é justamente o motivo de
// o arquivo ser grande.

export interface SetupProps {
  readonly status: SetupStatus
  onStart(): void
  onCancel(): void
}

export function Setup({ status, onStart, onCancel }: SetupProps): JSX.Element {
  return (
    <main className="setup">
      <div className="setup-card">
        <h1 className="setup-title">Falta uma coisa antes de começar</h1>

        <p className="setup-lead">
          O Fala.AI transcreve a sua voz <strong>dentro do seu computador</strong> — o
          áudio não é enviado para lugar nenhum. Para isso ele precisa baixar uma vez
          o arquivo que faz o reconhecimento.
        </p>

        {status.phase === 'missing' && <Missing sizeBytes={status.sizeBytes} onStart={onStart} />}
        {status.phase === 'downloading' && <Downloading status={status} onCancel={onCancel} />}
        {status.phase === 'failed' && <Failed reason={status.reason} onStart={onStart} />}
        {status.phase === 'ready' && <p className="setup-done">Tudo pronto.</p>}
      </div>
    </main>
  )
}

function Missing({ sizeBytes, onStart }: { sizeBytes: number; onStart(): void }): JSX.Element {
  return (
    <>
      <p className="setup-meta">
        São <strong>{bytesLabel(sizeBytes)}</strong>, baixados uma única vez. Numa conexão
        comum leva alguns minutos. Você pode continuar usando o computador enquanto isso.
      </p>
      <div className="setup-actions">
        <button type="button" className="setup-button" data-primary="true" onClick={onStart}>
          Baixar agora
        </button>
      </div>
    </>
  )
}

function Downloading(
  { status, onCancel }: { status: Extract<SetupStatus, { phase: 'downloading' }>; onCancel(): void }
): JSX.Element {
  const { receivedBytes, totalBytes, percent } = status.progress
  // Servidor sem `Content-Length`: não dá para saber a porcentagem. A barra vira
  // indeterminada e o texto mostra só o que já veio — inventar um total seria
  // mostrar um número falso subindo.
  const indeterminada = percent === null

  return (
    <>
      <div
        className="setup-bar"
        role="progressbar"
        aria-label="Progresso do download"
        data-indeterminada={indeterminada}
        {...(indeterminada
          ? {}
          : { 'aria-valuenow': percent, 'aria-valuemin': 0, 'aria-valuemax': 100 })}
      >
        <div
          className="setup-bar-fill"
          style={indeterminada ? undefined : { width: `${percent}%` }}
        />
      </div>

      <p className="setup-meta" aria-live="polite">
        {indeterminada
          ? `Baixando… ${bytesLabel(receivedBytes)}`
          : `${percent}% — ${bytesLabel(receivedBytes)} de ${bytesLabel(totalBytes ?? 0)}`}
      </p>

      <div className="setup-actions">
        <button type="button" className="setup-button" onClick={onCancel}>
          Cancelar
        </button>
      </div>
    </>
  )
}

function Failed({ reason, onStart }: { reason: string; onStart(): void }): JSX.Element {
  return (
    <>
      {/* O motivo aparece na íntegra. Trocar por "algo deu errado" tiraria da
          pessoa a única informação que a ajudaria a resolver — e o motivo aqui
          costuma ser algo que ela reconhece, como internet caindo. */}
      <p className="setup-erro" role="alert">
        Não consegui baixar: {reason}
      </p>
      <p className="setup-meta">
        O que já tinha sido baixado foi descartado, então não ficou nada pela metade
        ocupando espaço. Você pode tentar de novo.
      </p>
      <div className="setup-actions">
        <button type="button" className="setup-button" data-primary="true" onClick={onStart}>
          Tentar de novo
        </button>
      </div>
    </>
  )
}
