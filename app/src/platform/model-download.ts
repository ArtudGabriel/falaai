// Baixa o modelo de transcrição na primeira execução.
//
// SÃO ~1,6 GB, E É POR ISSO QUE O ARQUIVO .part EXISTE
//
// Escrever direto no destino final significa que uma queda de rede no meio deixa
// um arquivo truncado com o nome certo. Na próxima abertura o app o encontra,
// conclui que já baixou, e o whisper falha ao carregar um modelo pela metade —
// um erro que não diz nada sobre a causa e que o usuário não tem como resolver
// sem saber apagar o arquivo.
//
// Baixando para `.part` e renomeando só no fim, o nome final só existe quando o
// conteúdo está completo. Renomear no mesmo volume é atômico.
//
// O PROGRESSO NÃO É ENFEITE. É o primeiro uso do app: sem ele, a pessoa aperta o
// atalho, nada acontece por vários minutos, e conclui que está quebrado.

export interface DownloadProgress {
  readonly receivedBytes: number
  /** `null` quando o servidor não mandou Content-Length. */
  readonly totalBytes: number | null
  /** 0–100, ou `null` quando o total é desconhecido. */
  readonly percent: number | null
}

export interface WriteSink {
  write(chunk: Uint8Array): Promise<void>
  close(): Promise<void>
}

export interface ModelDeps {
  exists(path: string): boolean
  ensureDir(dir: string): Promise<void>
  openWrite(path: string): Promise<WriteSink>
  rename(from: string, to: string): Promise<void>
  remove(path: string): Promise<void>
  readonly fetch: typeof fetch
}

export interface ModelOptions {
  readonly url: string
  readonly targetPath: string
  readonly directory: string
  onProgress?(progress: DownloadProgress): void
  readonly signal?: AbortSignal
}

export const PARTIAL_SUFFIX = '.part'

export class ModelDownloadError extends Error {
  // `cause` é o mecanismo padrão do ES2022, não um campo nosso: declarar um
  // homônimo sombrearia o do Error e exigiria `override`. Usar o oficial mantém
  // a cadeia visível em qualquer ferramenta que já saiba lê-la.
  constructor(message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause })
    this.name = 'ModelDownloadError'
  }
}

function toProgress(received: number, total: number | null): DownloadProgress {
  return {
    receivedBytes: received,
    totalBytes: total,
    // Arredonda para BAIXO: mostrar 100% com bytes faltando faria a pessoa achar
    // que travou no fim.
    percent: total === null || total <= 0 ? null : Math.min(100, Math.floor((received / total) * 100))
  }
}

/**
 * Garante o modelo no disco. Devolve o caminho final.
 *
 * Não baixa de novo se ele já estiver lá.
 */
export async function ensureModel(deps: ModelDeps, options: ModelOptions): Promise<string> {
  if (deps.exists(options.targetPath)) return options.targetPath

  await deps.ensureDir(options.directory)

  const partialPath = options.targetPath + PARTIAL_SUFFIX
  // Sobra de uma tentativa anterior: começar por cima produziria um arquivo
  // corrompido de dois downloads intercalados.
  if (deps.exists(partialPath)) await deps.remove(partialPath)

  let response: Response
  try {
    response = await deps.fetch(options.url, options.signal === undefined ? {} : { signal: options.signal })
  } catch (thrown) {
    throw new ModelDownloadError('não consegui alcançar o servidor do modelo', thrown)
  }

  if (!response.ok) {
    throw new ModelDownloadError(`o servidor do modelo respondeu HTTP ${response.status}`)
  }
  if (response.body === null) {
    throw new ModelDownloadError('o servidor do modelo respondeu sem conteúdo')
  }

  const header = response.headers.get('content-length')
  const totalBytes = header === null ? null : Number(header)
  const total = totalBytes !== null && Number.isFinite(totalBytes) && totalBytes > 0 ? totalBytes : null

  const sink = await deps.openWrite(partialPath)
  let received = 0
  options.onProgress?.(toProgress(0, total))

  try {
    const reader = response.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value !== undefined) {
        await sink.write(value)
        received += value.byteLength
        options.onProgress?.(toProgress(received, total))
      }
    }
    await sink.close()
  } catch (thrown) {
    // Fecha e APAGA o parcial. Deixá-lo no disco não ajuda ninguém: não dá para
    // retomar sem suporte a Range, e o arquivo só ocuparia espaço.
    await sink.close().catch(() => {})
    await deps.remove(partialPath).catch(() => {})
    throw new ModelDownloadError('o download do modelo foi interrompido', thrown)
  }

  // Confere o tamanho ANTES de renomear. Uma conexão que fecha limpa no meio
  // termina o laço sem erro — o `done` chega normalmente — e sem esta checagem o
  // arquivo pela metade ganharia o nome definitivo.
  if (total !== null && received !== total) {
    await deps.remove(partialPath).catch(() => {})
    throw new ModelDownloadError(
      `o download terminou incompleto: ${received} de ${total} bytes`
    )
  }

  await deps.rename(partialPath, options.targetPath)
  return options.targetPath
}
