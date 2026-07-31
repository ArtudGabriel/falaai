import { app, clipboard, ipcMain, Notification, safeStorage } from 'electron'
import { spawn } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'

import { openDatabase } from '../data/open-database'
import { createDictationRepository } from '../data/dictation-repository'
import { createVocabularyRepository } from '../data/vocabulary-repository'
import { createSnippetRepository } from '../data/snippet-repository'
import { createSessionRepository } from '../data/session-repository'
import { createSettingsRepository } from '../data/settings-repository'
import { createEngineUsageRepository } from '../data/engine-usage-repository'

import { createSession } from '../core/session'
import { createTranscriptionService } from '../core/engines/transcription-service'
import { registerEngines } from '../platform/engines/register-engines'
import { configPath, databasePath } from '../platform/paths'
import { createCredentialStore } from '../platform/credential-store'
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
import { registerHandlers, registerSignalHandlers, DEFAULT_SETTINGS } from './ipc/register-handlers'
import { SETUP_STATUS_CHANNEL, type AppSettings } from '../shared/ipc-contract'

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
  const db = openDatabase(databasePath())

  const dictations = createDictationRepository(db)
  const vocabulary = createVocabularyRepository(db)
  const snippets = createSnippetRepository(db)
  const sessions = createSessionRepository(db)
  const settings = createSettingsRepository(db)
  const usage = createEngineUsageRepository(db)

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

  const session = createSession({
    onStart: (snapshot) => dictation.onStart(snapshot),
    onFinish: (snapshot) => void dictation.onFinish(snapshot),
    onCancel: (snapshot, reason) => dictation.onCancel(snapshot, reason)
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

  const setup = createSetupService({
    modelExists: () => existsSync(MODEL_FILE),
    now: () => Date.now(),
    emit: (status) => panelWindow.send(SETUP_STATUS_CHANNEL, status),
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

  // Sem o modelo, a tela precisa aparecer sozinha: quem acabou de instalar não
  // sabe que existe um ícone na bandeja para clicar.
  if (setup.status().phase !== 'ready') panelWindow.open()

  registerHandlers(ipcMain, {
    setup,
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
    audioChunk: () => {},
    audio: (webm) => dictation.submitAudio(new Uint8Array(webm))
  })

  // Sessão longa que ficou aberta: o app caiu no meio de uma reunião e os
  // trechos já transcritos estão no disco.
  const recoverable = sessions.openSessions()
  if (recoverable.length > 0) {
    new Notification({
      title: 'Uma reunião ficou pela metade',
      body: 'O Fala.AI guardou o que já tinha transcrito. Abra as Preferências para ver.'
    }).show()
  }

  app.on('before-quit', () => {
    tray.destroy()
    signalWindow.destroy()
    db.close()
  })
})

// No Windows o app vive na bandeja: fechar as Preferências não encerra nada.
app.on('window-all-closed', () => {})
