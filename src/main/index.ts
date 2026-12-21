import { app, BrowserWindow, dialog, ipcMain, protocol, shell } from 'electron'
import { extname, join } from 'path'
import { copyFileSync, createReadStream, existsSync, renameSync } from 'fs'
import { stat } from 'fs/promises'
import { Readable } from 'stream'
import { autoUpdater } from 'electron-updater'
import { registerIpcHandlers } from './ipcHandlers'
import { buildMenu } from './menu'
import { loadSettings, saveWindowBounds } from './settingsStore'
import { startNetworkControl, stopNetworkControl } from './networkControl'
import { maybeSendTelemetryPing } from './telemetry'

// Windows-on-ARM devices (Snapdragon X Elite/Adreno GPUs in particular) have
// a history of crashing Chromium's GPU process under the default D3D11/ANGLE
// backend — the window renders black, then the repeated GPU crashes take the
// whole app down. This app has nothing GPU-bound to lose, so fall back to
// software rendering there rather than chase driver bugs. Must run before
// app ready.
if (process.platform === 'win32' && process.arch === 'arm64') {
  app.disableHardwareAcceleration()
}

// media:// streams audio files to <audio> elements so a track with no decoded
// buffer yet can start playing near-instantly instead of waiting for a full
// read+decode. Must be registered before app ready. corsEnabled (plus the
// allow-origin header below and crossOrigin on the <audio> element) is required
// since Electron's custom-protocol CORS fix: without it the renderer treats
// media:// as an opaque cross-origin response and createMediaElementSource
// outputs silence.
protocol.registerSchemesAsPrivileged([
  { scheme: 'media', privileges: { secure: true, supportFetchAPI: true, stream: true, bypassCSP: true, corsEnabled: true } }
])

const MEDIA_MIME: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.webm': 'audio/webm'
}

function registerMediaProtocol(): void {
  protocol.handle('media', async (request) => {
    // URL shape: media:///C:/path/to/file.mp3 (segments URI-encoded by the renderer)
    let filePath = decodeURIComponent(new URL(request.url).pathname)
    if (/^\/[A-Za-z]:/.test(filePath)) filePath = filePath.slice(1)

    let size: number
    try {
      size = (await stat(filePath)).size
    } catch {
      return new Response('Not found', { status: 404 })
    }

    // <audio> seeks (and probes duration) via Range requests — serve them
    // properly or in-point seeking breaks.
    const range = /bytes=(\d*)-(\d*)/.exec(request.headers.get('range') ?? '')
    let start = 0
    let end = size - 1
    if (range) {
      if (range[1]) {
        start = parseInt(range[1], 10)
        if (range[2]) end = Math.min(parseInt(range[2], 10), end)
      } else if (range[2]) {
        // Suffix form "bytes=-N": the last N bytes
        start = Math.max(0, size - parseInt(range[2], 10))
      }
    }
    if (start >= size || start > end) {
      return new Response('Range not satisfiable', {
        status: 416,
        headers: { 'content-range': `bytes */${size}` }
      })
    }

    const stream = Readable.toWeb(createReadStream(filePath, { start, end }))
    return new Response(stream as unknown as ConstructorParameters<typeof Response>[0], {
      status: range ? 206 : 200,
      headers: {
        'content-type': MEDIA_MIME[extname(filePath).toLowerCase()] ?? 'application/octet-stream',
        'accept-ranges': 'bytes',
        'access-control-allow-origin': '*',
        'content-length': String(end - start + 1),
        ...(range ? { 'content-range': `bytes ${start}-${end}/${size}` } : {})
      }
    })
  })
}

function createWindow(): void {
  const { windowBounds, isMaximized, uiZoom } = loadSettings()

  const win = new BrowserWindow({
    width: windowBounds?.width ?? 1280,
    height: windowBounds?.height ?? 800,
    x: windowBounds?.x,
    y: windowBounds?.y,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#0f172a',
    title: 'Stadium Sound',
    icon: join(__dirname, '../../resources/icon.ico'),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: false,
      backgroundThrottling: false,
      zoomFactor: uiZoom
    }
  })

  if (isMaximized) win.maximize()

  // Intercept close (fires on every quit path — close button, Cmd+Q, File
  // > Quit — while webContents is still alive) so the renderer gets a
  // chance to flush its debounced autosave before the window disappears.
  // A brand-new event set with no file yet has nowhere for that autosave to
  // go, so the renderer instead reports back whether there's unsaved content
  // (`needsSavePrompt`) and we ask the user Save/Don't Save/Cancel here.
  let closing = false
  win.on('close', (e) => {
    if (closing) return
    e.preventDefault()

    const bounds = win.isMaximized() ? win.getNormalBounds() : win.getBounds()
    saveWindowBounds(bounds, win.isMaximized())

    let settled = false
    const finish = (): void => {
      if (settled) return
      settled = true
      closing = true
      win.close()
    }

    // Only guards the fast flush/check round trip below — cleared as soon as
    // that responds, before any user-facing dialog can appear, so it never
    // force-closes the window out from under an open confirm/save dialog.
    const fallback = setTimeout(finish, 1000)

    ipcMain.once('app:flushBeforeQuitDone', async (_event, result: { needsSavePrompt: boolean }) => {
      clearTimeout(fallback)
      if (settled) return
      if (!result?.needsSavePrompt) {
        finish()
        return
      }

      const { response } = await dialog.showMessageBox(win, {
        type: 'warning',
        buttons: ['Save…', "Don't Save", 'Cancel'],
        defaultId: 0,
        cancelId: 2,
        message: 'Save changes to this event set before closing?',
        detail: "This event set hasn't been saved to a file yet. If you don't save, your changes will be lost."
      })
      if (settled) return
      if (response === 2) return // Cancel — leave the window open
      if (response === 1) {
        finish()
        return
      }
      // Save…
      ipcMain.once('app:saveAsBeforeQuitDone', (_e2, saved: boolean) => {
        if (saved) finish()
        // else: user canceled the save-file dialog too — leave window open
      })
      win.webContents.send('app:saveAsBeforeQuit')
    })
    win.webContents.send('app:flushBeforeQuit')
  })

  // Keeps the renderer's fullscreen button in sync when fullscreen is
  // entered/exited by some other means (OS shortcut, window controls).
  // Also hides the menu bar in fullscreen — it only holds the File menu,
  // which isn't needed during a show.
  win.on('enter-full-screen', () => {
    win.setMenuBarVisibility(false)
    win.webContents.send('window:fullscreenChanged', true)
  })
  win.on('leave-full-screen', () => {
    win.setMenuBarVisibility(true)
    win.webContents.send('window:fullscreenChanged', false)
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url)
    return { action: 'deny' }
  })

  // If the renderer/GPU process still goes down (crash, killed, OOM), reload
  // instead of leaving a dead black window — losing in-memory playback state
  // is better than a frozen app that looks alive but isn't.
  win.webContents.on('render-process-gone', (_e, details) => {
    if (!win.isDestroyed() && details.reason !== 'clean-exit') win.reload()
  })

  const { recentFiles } = loadSettings()
  buildMenu(win, recentFiles)

  if (process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

// Releases through v0.2.11 ran under the package name "audio-player", so
// existing installs keep their settings in %APPDATA%/audio-player. The app
// identity is now "Stadium Sound"; adopt the old data the first time this
// version runs. Must happen before app ready, while Electron has not yet
// created anything under the new userData path.
// STADIUMSOUND_MIGRATE_TEST=1 lets the (unpackaged) test harness exercise this.
function migrateLegacyUserData(): void {
  if (!app.isPackaged && process.env.STADIUMSOUND_MIGRATE_TEST !== '1') return
  const oldDir = join(app.getPath('appData'), 'audio-player')
  const newDir = app.getPath('userData')
  const oldSettings = join(oldDir, 'settings.json')
  const newSettings = join(newDir, 'settings.json')
  if (existsSync(newSettings) || !existsSync(oldSettings)) return
  try {
    if (existsSync(newDir)) {
      // Something (e.g. a dev run) already created the new dir without ever
      // writing settings; salvage the settings file, leave the old caches.
      copyFileSync(oldSettings, newSettings)
    } else {
      renameSync(oldDir, newDir)
    }
  } catch {
    // Worst case the app starts with first-run defaults and the old
    // directory is left untouched.
  }
}
migrateLegacyUserData()

registerIpcHandlers()

app.whenReady().then(() => {
  // Matches the appId in electron-builder.yml so Windows attributes update
  // toasts to the installed "Stadium Sound" shortcut.
  app.setAppUserModelId('com.venue.audioplayer')
  registerMediaProtocol()
  createWindow()
  const network = loadSettings()
  if (network.networkControlEnabled) startNetworkControl(network.oscPort, network.remotePort, network.remoteToken)
  if (app.isPackaged) {
    autoUpdater.checkForUpdatesAndNotify({
      title: 'Stadium Sound update ready',
      body: 'Stadium Sound {version} has been downloaded and will be installed when you quit.'
    })
    maybeSendTelemetryPing()
  }
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  stopNetworkControl()
  if (process.platform !== 'darwin') app.quit()
})
