import { app, clipboard, desktopCapturer, ipcMain, Notification, safeStorage, session as electronSession } from 'electron'
import { spawn } from 'node:child_process'
import { accessSync, constants, createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { dirname, join } from 'node:path'

import { openDatabase } from '../data/open-database'
import { createDictationRepository } from '../data/dictation-repository'
import { createVocabularyRepository } from '../data/vocabulary-repository'
import { createSnippetRepository } from '../data/snippet-repository'
import { createSessionRepository } from '../data/session-repository'
import { createSettingsRepository } from '../data/settings-repository'
import { createEngineUsageRepository } from '../data/engine-usage-repository'
import { createPresetRepository } from '../data/preset-repository'

import { createSession } from '../core/session'
import { createTranscriptionService } from '../core/engines/transcription-service'
import { registerEngines } from '../platform/engines/register-engines'
import { askGemini } from '../platform/engines/gemini-engine'
import { configPath, databasePath } from '../platform/paths'
import { createCredentialStore } from '../platform/credential-store'
import { BACKEND_ORDER } from '../platform/whisper-server'
import { anyWhisperBackend, whisperBinaryPath } from '../platform/whisper-path'
import { ensureModel } from '../platform/model-download'
import { modelDir } from '../platform/paths'
import { helperPath, hotkeyArgs } from '../platform/helper-path'
import { createHelperRunner } from '../platform/run-helper'
import { createPaster } from '../platform/paste'
import { startKeyboardHelper, type KeyboardHelper } from '../platform/keyboard-helper'

import { createSignalWindow } from './windows/signal-window'
import { createPanelWindowController } from './windows/panel-window'
import { createTray } from './tray'
import { createDictationController } from './dictation-controller'
import { createSetupService, MODEL_URL } from './setup-service'
import { createMeetingController } from './meeting-controller'
import { createSummaryService } from './summary-service'
import { createWhisperLifecycle } from './whisper-lifecycle'
import { registerHandlers, registerSignalHandlers, DEFAULT_SETTINGS } from './ipc/register-handlers'
import { MEETING_STATE_CHANNEL, SETUP_STATUS_CHANNEL, SUMMARY_STATE_CHANNEL, type AppSettings } from '../shared/ipc-contract'

// Fiação. Nenhuma decisão mora aqui — todas estão nos módulos que este arquivo
// junta, e é por isso que elas têm teste. Se algo neste arquivo ficar
// interessante demais, é sinal de que deveria ter saído para um módulo próprio.

// Segunda instância não abre outra janela: traz as Preferências da primeira para
// frente. Duas cópias do app disputariam o mesmo atalho global e o mesmo banco.
if (!app.requestSingleInstanceLock()) {
  app.quit()
}

const PRELOAD = join(__dirname, '../preload/index.js')
const RENDERER = join(__dirname, '../renderer')

function rendererUrl(page: 'signal' | 'panel'): string {
  const dev = process.env.ELECTRON_RENDERER_URL
  return dev === undefined
    ? `file://${join(RENDERER, `${page}.html`)}`
    : `${dev}/${page}.html`
}

app.whenReady().then(() => {
  // AUTORIZA O ÁUDIO DO SISTEMA.
  //
  // Sem este handler o `getDisplayMedia` do renderer é recusado de saída, e a
  // reunião grava só o microfone — ou seja, só metade da conversa.
  //
  // `audio: 'loopback'` captura o que sai pelos alto-falantes SEM silenciá-los;
  // a variante `loopbackWithMute` emudeceria a reunião para quem está ouvindo.
  // Só funciona no Windows, que é o único alvo do app.
  //
  // O vídeo é pedido porque o Chromium recusa um `getDisplayMedia` sem ele. A
  // faixa é descartada no renderer assim que chega — ver `audio/capture.ts`.
  electronSession.defaultSession.setDisplayMediaRequestHandler((_request, callback) => {
    desktopCapturer.getSources({ types: ['screen'] })
      .then((sources) => {
        const tela = sources[0]
        if (tela === undefined) {
          // Sem tela para oferecer não há como montar o pedido. Recusar é melhor
          // que devolver algo inválido: o renderer trata a recusa e segue com o
          // microfone.
          callback({})
          return
        }
        callback({ video: tela, audio: 'loopback' })
      })
      .catch(() => callback({}))
  })

  const db = openDatabase(databasePath())

  const dictations = createDictationRepository(db)
  const vocabulary = createVocabularyRepository(db)
  const snippets = createSnippetRepository(db)
  const sessions = createSessionRepository(db)
  const settings = createSettingsRepository(db)
  const usage = createEngineUsageRepository(db)
  const presets = createPresetRepository(db)

  const engines = registerEngines()
  const credentials = createCredentialStore({ vault: safeStorage, filePath: configPath() })

  const helperExe = helperPath({
    packaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    projectRoot: join(app.getAppPath(), '..')
  })
  const helperRunner = helperExe === null ? null : createHelperRunner(helperExe)

  const signalWindow = createSignalWindow({ preloadPath: PRELOAD, url: rendererUrl('signal') })
  const panelWindow = createPanelWindowController({ preloadPath: PRELOAD, url: rendererUrl('panel') })

  const tray = createTray(join(process.resourcesPath, 'tray.ico'), {
    onOpenPreferences: () => panelWindow.open(),
    onToggleMeeting: () => {
      if (meeting.isRunning()) meeting.finish()
      else meeting.start()
    },
    onQuit: () => app.quit()
  })

  app.on('second-instance', () => panelWindow.open())

  const transcription = createTranscriptionService({
    registry: engines,
    selectedEngineId: () => settings.getString('engineId', DEFAULT_SETTINGS.engineId),
    configFor: (id) => credentials.get(id),
    quotaFor: (id) => {
      const engine = engines.get(id)
      return engine.quota === undefined ? null : usage.state(id, engine.quota)
    },
    recordUsage: (id) => {
      const engine = engines.get(id)
      if (engine.quota !== undefined) usage.increment(id, engine.quota)
    },
    vocabulary: () => vocabulary.activeTerms(),
    snippets: () => snippets.activeSnippets(),
    language: () => settings.getString('language', DEFAULT_SETTINGS.language),
    voiceCommandsEnabled: () =>
      settings.getBoolean('voiceCommandsEnabled', DEFAULT_SETTINGS.voiceCommandsEnabled),
    save: (entry) => {
      dictations.save({
        text: entry.text,
        rawText: entry.rawText,
        engine: entry.engineId,
        mode: entry.mode,
        durationMs: entry.durationMs,
        ...(entry.targetApp === undefined ? {} : { targetApp: entry.targetApp })
      })
    }
  })

  // A máquina e o controlador se referenciam: a máquina avisa o controlador, o
  // controlador devolve eventos para ela. A referência tardia resolve o laço.
  let dictation: ReturnType<typeof createDictationController>

  // O ditado curto e a reunião compartilham a MESMA máquina de sessão — é ela
  // que garante que os dois não rodem ao mesmo tempo. O que muda é para quem os
  // eventos vão, e a única coisa que decide isso é o modo no instantâneo.
  let meeting: ReturnType<typeof createMeetingController>

  const session = createSession({
    onStart: (snapshot) => {
      if (snapshot.mode === 'longform') {
        meeting.onStart(snapshot)
        signalWindow.showAt()
        signalWindow.send({
          type: 'start',
          engineId: settings.getString('engineId', DEFAULT_SETTINGS.engineId),
          streaming: false,
          mode: 'longform'
        })
        return
      }
      dictation.onStart(snapshot)
    },
    onFinish: (snapshot) => {
      if (snapshot.mode === 'longform') {
        // `stop` primeiro: é ele que faz o renderer parar de recortar e mandar o
        // último pedaço. Esconder antes perderia os segundos finais.
        signalWindow.send({ type: 'stop' })
        signalWindow.send({ type: 'close' })
        signalWindow.hide()
        meeting.onFinish(snapshot)
        return
      }
      void dictation.onFinish(snapshot)
    },
    onCancel: (snapshot, reason) => {
      if (snapshot.mode === 'longform') {
        signalWindow.send({ type: 'close' })
        signalWindow.hide()
        meeting.onFinish(snapshot)
        return
      }
      dictation.onCancel(snapshot, reason)
    },
    onPause: (snapshot) => {
      meeting.onPause(snapshot)
      // A janela do sinal FICA na tela, mostrando que parou. Escondê-la deixaria
      // a pessoa sem nenhuma pista de que a reunião pausou — e sem caminho de
      // volta que não passe por abrir as Preferências.
      signalWindow.send({ type: 'paused' })
    },
    onResume: (snapshot) => {
      meeting.onResume(snapshot)
      signalWindow.send({ type: 'resumed' })
    }
  })

  // O helper de atalhos é criado depois do controlador porque ele precisa
  // despachar para a sessão; a referência tardia resolve o laço.
  let keyboard: KeyboardHelper | null = null

  const paste = helperRunner === null
    ? async (): Promise<boolean> => false
    : createPaster({
        readClipboard: () => clipboard.readText(),
        writeClipboard: (text) => clipboard.writeText(text),
        runHelper: (args) => helperRunner.run(args),
        schedule: (fn, ms) => { setTimeout(fn, ms) }
      })

  dictation = createDictationController({
    signal: (command) => signalWindow.send(command),
    showSignal: () => signalWindow.showAt(),
    hideSignal: () => signalWindow.hide(),
    resizeSignal: (tall) => signalWindow.resize(tall),
    setHelperRecording: (on) => keyboard?.setRecording(on),
    frontApp: async () => helperRunner?.capture(['frontapp']) ?? '',
    transcribe: (input) => transcription.transcribe(input),
    paste: (text) => paste(text),
    copy: (text) => clipboard.writeText(text),
    engineInfo: () => {
      const id = settings.getString('engineId', DEFAULT_SETTINGS.engineId)
      return { id, streaming: engines.get(id).mode === 'streaming' }
    },
    schedule: (fn, ms) => { setTimeout(fn, ms) },
    dispatch: (event) => { session.handle(event) }
  })

  meeting = createMeetingController({
    openSession: () => sessions.open({
      engine: settings.getString('engineId', DEFAULT_SETTINGS.engineId)
    }),
    appendChunk: (sessionId, text, speaker) => { sessions.appendChunk(sessionId, text, speaker) },
    closeSession: (sessionId, durationMs) => { sessions.close(sessionId, durationMs) },
    discardSession: (sessionId) => { sessions.discard(sessionId) },
    transcribe: (input) => transcription.transcribe(input),
    emit: (state) => {
      panelWindow.send(MEETING_STATE_CHANNEL, state)
      // A bandeja precisa saber junto: é por ela que a reunião se encerra, e um
      // rótulo dizendo "Gravar uma reunião" durante a gravação deixaria a pessoa
      // sem caminho para parar.
      tray.setMeetingRunning(state.phase !== 'off')
    },
    dispatch: (event) => { session.handle(event) }
  })

  // Sobe o helper de atalhos. Sem binário, o app continua utilizável pela
  // bandeja — só não responde a atalho, e a bandeja mostra isso.
  if (helperExe !== null) {
    keyboard = startKeyboardHelper({
      spawn: () => spawn(
        helperExe,
        hotkeyArgs(
          settings.getString('toggleShortcut', DEFAULT_SETTINGS.toggleShortcut),
          settings.getString('pushToTalkShortcut', DEFAULT_SETTINGS.pushToTalkShortcut)
        ),
        // `windowsHide`: o helper é app de CONSOLE e vive a sessão inteira.
        { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true }
      ),
      onSessionEvent: (event) => { session.handle(event) },
      onReady: () => tray.setHealthy(true),
      onNoPermission: () => {
        new Notification({
          title: 'O Fala.AI não conseguiu registrar o atalho',
          body: 'Feche outros programas que capturam o teclado e reabra o Fala.AI.'
        }).show()
      },
      // Sem isto o app fica aberto, com ícone na bandeja, parecendo saudável e
      // sem responder a nada. Silêncio é o pior estado possível aqui.
      onGaveUp: () => {
        tray.setHealthy(false)
        new Notification({
          title: 'Os atalhos do Fala.AI pararam',
          body: 'O componente de teclado caiu e não voltou. Feche e abra o Fala.AI.'
        }).show()
      }
    })
  } else {
    tray.setHealthy(false)
  }

  // Primeira execução. O modelo do motor local não cabe no instalador; sem ele o
  // app abre, aceita o atalho e não transcreve nada.
  const MODEL_FILE = join(modelDir(), 'ggml-large-v3-turbo.bin')

  let whisperPronto: () => void = () => {}

  const setup = createSetupService({
    modelExists: () => existsSync(MODEL_FILE),
    now: () => Date.now(),
    emit: (status) => {
      panelWindow.send(SETUP_STATUS_CHANNEL, status)
      // O download acabou: o servidor local pode subir agora. Sem isto ele só
      // subiria na próxima abertura do app, e quem acabou de esperar 1,6 GB
      // levaria "não consegui transcrever" no primeiro ditado.
      if (status.phase === 'ready') whisperPronto()
    },
    download: ({ onProgress, signal }) =>
      ensureModel(
        {
          exists: existsSync,
          ensureDir: async (dir) => { mkdirSync(dir, { recursive: true }) },
          openWrite: async (path) => {
            const stream = createWriteStream(path)
            return {
              write: (chunk) => new Promise<void>((resolve, reject) => {
                // Respeitar o `false` do `write` é o que segura a memória: sem
                // isso 1,6 GB entram na fila interna do stream mais rápido do que
                // o disco escreve, e o processo cresce até o sistema reclamar.
                stream.write(chunk, (err) => (err == null ? resolve() : reject(err)))
              }),
              close: () => new Promise<void>((resolve) => stream.end(resolve))
            }
          },
          rename: async (from, to) => { renameSync(from, to) },
          remove: async (path) => { rmSync(path, { force: true }) },
          fetch
        },
        { url: MODEL_URL, targetPath: MODEL_FILE, directory: modelDir(), onProgress, signal }
      ).then(() => {})
  })

  const whisperPathOptions = {
    packaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    // Um nível acima de app/, igual ao helper: é onde mora resources/.
    projectRoot: join(app.getAppPath(), '..')
  }

  const whisper = createWhisperLifecycle({
    whisper: {
      binaryFor: (backend) => whisperBinaryPath(backend, whisperPathOptions),
      exists: existsSync,
      modelReadable: () => {
        // Existir não basta: um arquivo que o antivírus travou ou que sobrou de
        // um download interrompido está lá e não abre. Descobrir isso agora dá
        // uma mensagem certa; descobrir no spawn dá "morreu ao subir".
        try {
          accessSync(MODEL_FILE, constants.R_OK)
          return true
        } catch {
          return false
        }
      },
      portFree: (port) => new Promise<boolean>((resolve) => {
        const teste = createServer()
        teste.once('error', () => resolve(false))
        teste.once('listening', () => teste.close(() => resolve(true)))
        teste.listen(port, '127.0.0.1')
      }),
      spawn: (binario, args, opcoes) => spawn(binario, [...args], {
        ...opcoes,
        stdio: [...opcoes.stdio],
        // O servidor carrega as DLLs ao lado do executável. Sem o cwd certo,
        // `ggml-cpu-*.dll` não é encontrada e o processo morre sem dizer o quê.
        cwd: dirname(binario)
      }),
      ping: async (port) => {
        try {
          // 404 é resposta: significa que há um servidor HTTP de pé. O que
          // interessa é responder, não o código.
          await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(2000) })
          return true
        } catch {
          return false
        }
      },
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      now: () => Date.now()
    },
    options: () => ({
      modelPath: MODEL_FILE,
      language: settings.getString('language', DEFAULT_SETTINGS.language),
      // O vocabulário é lido A CADA subida: um termo cadastrado depois do boot
      // passaria a valer só no próximo reinício se fosse capturado uma vez.
      prompt: vocabulary.activeTerms().map((t) => t.term).join(', ')
    }),
    modelReady: () => existsSync(MODEL_FILE),
    hasBackend: () => anyWhisperBackend(BACKEND_ORDER, whisperPathOptions),
    onState: (estado) => {
      if (estado.kind === 'failed') {
        tray.setHealthy(false)
        new Notification({
          title: 'A transcrição no seu computador não está disponível',
          body: estado.reason
        }).show()
      }
    },
    schedule: (fn, ms) => {
      const id = setTimeout(fn, ms)
      return () => clearTimeout(id)
    }
  })

  // Sem `await`: carregar 1,6 GB leva dezenas de segundos e o app precisa estar
  // utilizável antes disso — a bandeja, as Preferências e o motor remoto não
  // dependem do servidor local.
  whisperPronto = () => { void whisper.start() }
  void whisper.start()

  // Sem o modelo, a tela precisa aparecer sozinha: quem acabou de instalar não
  // sabe que existe um ícone na bandeja para clicar.
  if (setup.status().phase !== 'ready') panelWindow.open()

  const summaries = createSummaryService({
    transcriptOf: (sessionId) => sessions.fullText(sessionId),
    titleOf: (sessionId) => sessions.findById(sessionId)?.title ?? null,
    presetById: (presetId) => {
      const preset = presets.findById(presetId)
      return preset === null ? null : { name: preset.name, instructions: preset.instructions }
    },
    // A estruturação usa a MESMA chave do motor de transcrição. Pedir uma
    // segunda chave para o mesmo provedor seria burocracia sem ganho.
    ask: (prompt) => askGemini(credentials.get('gemini').apiKey ?? '', prompt),
    saveSummary: (sessionId, presetName, text) => { presets.saveSummary(sessionId, presetName, text) },
    emit: (state) => panelWindow.send(SUMMARY_STATE_CHANNEL, state)
  })

  registerHandlers(ipcMain, {
    setup,
    meeting,
    summaries,
    presets,
    dictations, vocabulary, snippets, sessions, settings, usage, engines,
    credentials: {
      save: (engineId, field, value) => credentials.save(engineId, field, value),
      clear: (engineId) => credentials.clear(engineId),
      configured: () => credentials.configured()
    },
    clipboard,
    validateShortcut: (spec) =>
      spec.trim() === '' ? { ok: false, reason: 'combinação vazia' } : { ok: true },
    onSettingChanged: (key: keyof AppSettings) => {
      if (key === 'launchAtLogin' && app.isPackaged) {
        app.setLoginItemSettings({
          openAtLogin: settings.getBoolean('launchAtLogin', DEFAULT_SETTINGS.launchAtLogin)
        })
      }
    }
  })

  registerSignalHandlers(ipcMain, {
    finish: () => { session.handle({ type: 'finish' }) },
    cancel: () => { session.handle({ type: 'discard' }) },
    dismiss: () => signalWindow.hide(),
    undo: () => {
      const text = dictation.lastText()
      if (text !== null) clipboard.writeText(text)
      signalWindow.hide()
    },
    audioChunk: (wav, speaker) => meeting.submitChunk(new Uint8Array(wav), speaker),
    reportCapture: (ouvindo) => meeting.reportCapture(ouvindo),
    audio: (webm) => dictation.submitAudio(new Uint8Array(webm))
  })

  // Sessão longa que ficou aberta: o app caiu no meio de uma reunião e os
  // trechos já transcritos estão no disco.
  //
  // Elas são FECHADAS aqui, no boot. Retomar é impossível — o áudio de uma
  // reunião interrompida não existe mais — e deixá-las abertas as manteria fora
  // da lista de Reuniões, que mostra as encerradas. O texto já transcrito seria
  // preservado no banco e invisível na tela, que é o pior dos dois mundos.
  const recoverable = sessions.openSessions()
  for (const aberta of recoverable) sessions.close(aberta.id, aberta.durationMs)
  if (recoverable.length > 0) {
    new Notification({
      title: 'Uma reunião ficou pela metade',
      body: 'O Fala.AI guardou o que já tinha transcrito. Está em Preferências → Reuniões.'
    }).show()
  }

  app.on('before-quit', () => {
    // Reunião aberta vira sessão fantasma no banco: na próxima abertura o app
    // avisaria "uma reunião ficou pela metade" para algo que a pessoa encerrou
    // fechando o programa.
    if (meeting.isRunning()) session.handle({ type: 'finish' })

    // ANTES do resto: um whisper-server órfão segura a porta e 1,6 GB de
    // memória depois de o app fechar, e só some no reinício da máquina.
    whisper.stop()
    tray.destroy()
    signalWindow.destroy()
    db.close()
  })
})

// No Windows o app vive na bandeja: fechar as Preferências não encerra nada.
app.on('window-all-closed', () => {})
