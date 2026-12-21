import { ipcMain, dialog, BrowserWindow, app, shell } from 'electron'
import { autoUpdater } from 'electron-updater'
import { readFile, access } from 'fs/promises'
import { readFileSync, writeFileSync } from 'fs'
import { loadEventSet, saveEventSet, eventSetExists } from './eventSetStore'
import { loadBankFile, saveBankFile } from './bankStore'
import { loadSettings, addRecentFile, clearRecentFiles, saveAudioDevices, saveShowTrackTooltips, saveShowPlayedIndicator, saveShowMeters, saveNetworkControl, saveUiZoom, saveNormalizeTargetLufs, saveLastSeenChangelogVersion, saveTelemetryOptOut, saveEnableColorLabels, saveEnablePlayCounts, saveSpacebarAction, saveEscapeAction, saveTalkDuckLevel, savePlaylistPanelWidth, saveLibraryPanelWidth } from './settingsStore'
import { getNetworkControlStatus, startNetworkControl, stopNetworkControl, updateRemoteState, notifyPlaybackEvent, updateRemainingTime } from './networkControl'
import { isPlaybackEventPayload, isRemainingTimePayload } from './controlProtocol'
import { buildMenu } from './menu'
import { parseSspSet } from './sspImporter'
import { AUDIO_EXTENSIONS, getAudioMetadata, scanFolder } from './libraryScanner'
import { loadLibraries, createLibrary, replaceLibraryTracks, renameLibrary, removeLibrary } from './libraryStore'
import { scanFolderAsBanks } from './folderImporter'

function getWin(): BrowserWindow | null {
  return BrowserWindow.getAllWindows()[0] ?? null
}

// Scans run in the background so the renderer gets an immediate response
// (the new/existing library entry) and then live progress — a full library
// can have hundreds of files, and blocking the IPC call until every one is
// tag-read would leave the UI with no way to show a progress bar.
function runLibraryScan(id: string, folderPath: string): void {
  const send = (channel: string, payload: unknown): void => {
    const win = getWin()
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
  }
  const previous = loadLibraries().find((l) => l.id === id)?.tracks ?? []
  // scanFolder reports progress once per file, which for a library with
  // thousands of files would otherwise mean an IPC message — and a renderer
  // re-render — per file. Throttling to a few sends a second keeps the
  // progress bar smooth without flooding the renderer; the first and last
  // updates are never skipped so the bar still starts and completes exactly.
  const PROGRESS_THROTTLE_MS = 80
  let lastSent = 0
  scanFolder(folderPath, (scanned, total) => {
    const now = Date.now()
    if (scanned === 0 || scanned === total || now - lastSent >= PROGRESS_THROTTLE_MS) {
      lastSent = now
      send('library:scanProgress', { id, scanned, total })
    }
  }, previous)
    .then((tracks) => {
      const all = replaceLibraryTracks(id, tracks)
      send('library:scanComplete', { id, libraries: all })
    })
    .catch(() => {
      send('library:scanComplete', { id, libraries: loadLibraries() })
    })
}

// Same fire-and-forget shape as runLibraryScan: the dialog pick returns
// immediately so the renderer can show a progress overlay while the scan
// (which reads tags file-by-file and can take a while for a whole show's
// worth of folders) runs in the background.
function runFolderImport(folderPath: string): void {
  const send = (channel: string, payload: unknown): void => {
    const win = getWin()
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
  }
  scanFolderAsBanks(folderPath, (scanned, total) => {
    send('folder:importProgress', { scanned, total })
  })
    .then((banks) => {
      send('folder:importComplete', { banks })
    })
    .catch((err) => {
      dialog.showErrorBox(
        'Could Not Import Folder',
        [folderPath, err instanceof Error ? err.message : String(err)].join('\n\n')
      )
      send('folder:importComplete', { banks: [] })
    })
}

function refreshMenu(recentFiles: string[]): void {
  const win = getWin()
  if (win) buildMenu(win, recentFiles)
}

function showOpenError(filePath: string, err: unknown, intro?: string): void {
  const detail = err instanceof Error ? err.message : String(err)
  const lines = [intro, filePath, detail].filter(Boolean)
  dialog.showErrorBox('Could Not Open Event Set', lines.join('\n\n'))
}

export function registerIpcHandlers(): void {
  ipcMain.handle('dialog:openAudioFiles', async (_event, defaultPath?: string) => {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      title: 'Select Audio Files',
      defaultPath,
      filters: [
        { name: 'Audio Files', extensions: AUDIO_EXTENSIONS },
        { name: 'All Files', extensions: ['*'] }
      ],
      properties: ['openFile', 'multiSelections']
    })
    return canceled ? [] : filePaths
  })

  ipcMain.handle('fs:readAudioFile', async (_event, filePath: string) => {
    const buffer = await readFile(filePath)
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength)
  })

  ipcMain.handle('meta:getTrackMetadata', async (_event, filePath: string) => {
    return getAudioMetadata(filePath)
  })

  // Returns the initial config + file path to the renderer on startup
  ipcMain.handle('eventSet:getInitialState', () => {
    const settings = loadSettings()
    const audioDevices = {
      outputDeviceId: settings.outputDeviceId,
      monitorDeviceId: settings.monitorDeviceId,
      outputDeviceLabel: settings.outputDeviceLabel,
      monitorDeviceLabel: settings.monitorDeviceLabel
    }
    const showTrackTooltips = settings.showTrackTooltips
    const showPlayedIndicator = settings.showPlayedIndicator
    const showMeters = settings.showMeters
    const networkControl = { enabled: settings.networkControlEnabled, oscPort: settings.oscPort, remotePort: settings.remotePort }
    const uiZoom = settings.uiZoom
    const normalizeTargetLufs = settings.normalizeTargetLufs
    const lastSeenChangelogVersion = settings.lastSeenChangelogVersion
    const telemetryOptOut = settings.telemetryOptOut
    const enableColorLabels = settings.enableColorLabels
    const enablePlayCounts = settings.enablePlayCounts
    const spacebarAction = settings.spacebarAction
    const escapeAction = settings.escapeAction
    const talkDuckLevel = settings.talkDuckLevel
    const playlistPanelWidth = settings.playlistPanelWidth
    const libraryPanelWidth = settings.libraryPanelWidth
    if (settings.lastFile && eventSetExists(settings.lastFile)) {
      try {
        const config = loadEventSet(settings.lastFile)
        return { config, filePath: settings.lastFile, recentFiles: settings.recentFiles, audioDevices, showTrackTooltips, showPlayedIndicator, showMeters, networkControl, uiZoom, normalizeTargetLufs, lastSeenChangelogVersion, telemetryOptOut, enableColorLabels, enablePlayCounts, spacebarAction, escapeAction, talkDuckLevel, playlistPanelWidth, libraryPanelWidth }
      } catch (err) {
        // File exists but is unreadable — tell the user, remove from recents, start blank
        showOpenError(settings.lastFile, err, 'Your last event set could not be reopened.')
        const recentFiles = settings.recentFiles.filter((f) => f !== settings.lastFile)
        return { config: null, filePath: null, recentFiles, audioDevices, showTrackTooltips, showPlayedIndicator, showMeters, networkControl, uiZoom, normalizeTargetLufs, lastSeenChangelogVersion, telemetryOptOut, enableColorLabels, enablePlayCounts, spacebarAction, escapeAction, talkDuckLevel, playlistPanelWidth, libraryPanelWidth }
      }
    }
    return { config: null, filePath: null, recentFiles: settings.recentFiles, audioDevices, showTrackTooltips, showPlayedIndicator, showMeters, networkControl, uiZoom, normalizeTargetLufs, lastSeenChangelogVersion, telemetryOptOut, enableColorLabels, enablePlayCounts, spacebarAction, escapeAction, talkDuckLevel, playlistPanelWidth, libraryPanelWidth }
  })

  // Machine-level audio device preference — saved independently of the event
  // set file so it persists across restarts even for an unsaved show.
  ipcMain.handle('settings:setAudioDevices', (_event, outputDeviceId: string, monitorDeviceId: string, outputDeviceLabel: string, monitorDeviceLabel: string) => {
    saveAudioDevices(outputDeviceId, monitorDeviceId, outputDeviceLabel, monitorDeviceLabel)
  })

  // Machine-level UI preference — same rationale as audio devices above.
  ipcMain.handle('settings:setShowTrackTooltips', (_event, enabled: boolean) => {
    saveShowTrackTooltips(enabled)
  })

  // Machine-level UI preference — same rationale as audio devices above.
  ipcMain.handle('settings:setShowPlayedIndicator', (_event, enabled: boolean) => {
    saveShowPlayedIndicator(enabled)
  })

  // Machine-level UI preference — same rationale as audio devices above.
  ipcMain.handle('settings:setShowMeters', (_event, enabled: boolean) => {
    saveShowMeters(enabled)
  })

  // Machine-level UI preference — same rationale as audio devices above.
  ipcMain.handle('settings:setSpacebarAction', (_event, action: 'stop' | 'pause') => {
    saveSpacebarAction(action)
  })

  // Machine-level UI preference — same rationale as audio devices above.
  ipcMain.handle('settings:setEscapeAction', (_event, action: 'stop' | 'pause') => {
    saveEscapeAction(action)
  })

  // Machine-level UI preference — same rationale as audio devices above.
  ipcMain.handle('settings:setTalkDuckLevel', (_event, level: number) => {
    saveTalkDuckLevel(level)
  })

  // Machine-level UI preference — same rationale as audio devices above.
  ipcMain.handle('settings:setTelemetryOptOut', (_event, optOut: boolean) => {
    saveTelemetryOptOut(optOut)
  })

  ipcMain.handle('settings:setNetworkControl', async (_event, prefs: { enabled: boolean; oscPort: number; remotePort: number }) => {
    saveNetworkControl(prefs.enabled, prefs.oscPort, prefs.remotePort)
    // Re-read rather than trusting prefs directly: saveNetworkControl clamps/validates
    // ports (e.g. a stray fractional value from the number input), and the server must
    // be started with the same values that were actually persisted.
    const settings = loadSettings()
    return prefs.enabled ? startNetworkControl(settings.oscPort, settings.remotePort, settings.remoteToken) : stopNetworkControl()
  })
  ipcMain.handle('network:getStatus', () => getNetworkControlStatus())
  ipcMain.on('network:state', (_event, state) => updateRemoteState(state))
  ipcMain.on('network:event', (_event, payload) => {
    if (isPlaybackEventPayload(payload)) notifyPlaybackEvent(payload.bus, payload.event, payload.trackId)
  })
  ipcMain.on('network:remaining', (_event, payload) => {
    if (isRemainingTimePayload(payload)) {
      updateRemainingTime(payload.remainingSeconds, payload.durationSeconds, payload.monitorRemainingSeconds, payload.monitorDurationSeconds)
    }
  })

  // Records which release's What's New the user has seen, so the dialog only
  // auto-opens once per update.
  ipcMain.handle('settings:setLastSeenChangelogVersion', (_event, version: string) => {
    saveLastSeenChangelogVersion(version)
  })

  // Machine-level UI preference. Applied here (not just saved) so the change
  // is visible immediately while the Settings dialog is still open.
  ipcMain.handle('settings:setUiZoom', (_event, zoom: number) => {
    const clamped = Math.min(3, Math.max(0.5, zoom))
    saveUiZoom(clamped)
    getWin()?.webContents.setZoomFactor(clamped)
  })

  // Machine-level preference — same rationale as audio devices above.
  ipcMain.handle('settings:setNormalizeTargetLufs', (_event, lufs: number) => {
    saveNormalizeTargetLufs(lufs)
  })

  // Machine-level UI preference — only written on drag-end (see the renderer
  // side), not on every pixel, so this isn't a hot path.
  ipcMain.handle('settings:setPlaylistPanelWidth', (_event, width: number) => {
    savePlaylistPanelWidth(width)
  })
  ipcMain.handle('settings:setLibraryPanelWidth', (_event, width: number) => {
    saveLibraryPanelWidth(width)
  })

  // Machine-level UI preference — same rationale as audio devices above.
  ipcMain.handle('settings:setEnableColorLabels', (_event, enabled: boolean) => {
    saveEnableColorLabels(enabled)
  })

  // Machine-level UI preference — same rationale as audio devices above.
  ipcMain.handle('settings:setEnablePlayCounts', (_event, enabled: boolean) => {
    saveEnablePlayCounts(enabled)
  })

  ipcMain.handle('eventSet:open', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      title: 'Open Event Set',
      filters: [{ name: 'Event Sets', extensions: ['eset'] }],
      properties: ['openFile']
    })
    if (canceled || !filePaths[0]) return null
    const filePath = filePaths[0]
    let config: unknown
    try {
      config = loadEventSet(filePath)
    } catch (err) {
      showOpenError(filePath, err)
      return null
    }
    const recentFiles = addRecentFile(filePath)
    refreshMenu(recentFiles)
    return { config, filePath, recentFiles }
  })

  // Auto-save: called when config changes and a file is open
  ipcMain.handle('eventSet:save', (_event, config: unknown, filePath: string) => {
    saveEventSet(config, filePath)
  })

  ipcMain.handle('eventSet:saveAs', async (_event, config: unknown) => {
    const { canceled, filePath } = await dialog.showSaveDialog({
      title: 'Save Event Set As',
      filters: [{ name: 'Event Sets', extensions: ['eset'] }],
      defaultPath: 'My Event Set.eset'
    })
    if (canceled || !filePath) return null
    saveEventSet(config, filePath)
    const recentFiles = addRecentFile(filePath)
    refreshMenu(recentFiles)
    return { filePath, recentFiles }
  })

  ipcMain.handle('report:exportCsv', async (_event, csv: string, defaultFileName: string) => {
    const { canceled, filePath } = await dialog.showSaveDialog({
      title: 'Export Play Count Report',
      filters: [{ name: 'CSV', extensions: ['csv'] }],
      defaultPath: defaultFileName
    })
    if (canceled || !filePath) return false
    writeFileSync(filePath, csv)
    return true
  })

  ipcMain.handle('bank:export', async (_event, bank: { name: string }, colorLabelNames: Record<string, string>) => {
    const safeName = bank.name.replace(/[\\/:*?"<>|]/g, '_')
    const { canceled, filePath } = await dialog.showSaveDialog({
      title: 'Export Bank',
      filters: [{ name: 'Stadium Sound Bank', extensions: ['sbank'] }],
      defaultPath: `${safeName || 'Bank'}.sbank`
    })
    if (canceled || !filePath) return false
    saveBankFile({ stadiumSoundBank: 1, bank, colorLabelNames }, filePath)
    return true
  })

  ipcMain.handle('bank:import', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      title: 'Import Bank',
      filters: [{ name: 'Stadium Sound Bank', extensions: ['sbank'] }],
      properties: ['openFile']
    })
    if (canceled || !filePaths[0]) return null
    try {
      const data = loadBankFile(filePaths[0]) as { bank: unknown; colorLabelNames?: Record<string, string> }
      return { bank: data.bank, colorLabelNames: data.colorLabelNames ?? {} }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      dialog.showErrorBox('Could Not Import Bank', [filePaths[0], detail].join('\n\n'))
      return null
    }
  })

  ipcMain.handle('eventSet:openFile', (_event, filePath: string) => {
    try {
      const config = loadEventSet(filePath)
      const recentFiles = addRecentFile(filePath)
      refreshMenu(recentFiles)
      return { config, filePath, recentFiles }
    } catch (err) {
      showOpenError(filePath, err)
      return null
    }
  })

  ipcMain.handle('eventSet:clearRecent', () => {
    clearRecentFiles()
    refreshMenu([])
  })

  ipcMain.handle('eventSet:setTitle', (_event, title: string) => {
    const win = getWin()
    if (win) win.setTitle(title)
  })

  ipcMain.handle('fs:checkFiles', async (_event, paths: string[]) => {
    return Promise.all(paths.map((p) => access(p).then(() => true).catch(() => false)))
  })

  ipcMain.handle('fs:showItemInFolder', (_event, filePath: string) => {
    shell.showItemInFolder(filePath)
  })

  ipcMain.handle('window:toggleFullscreen', () => {
    const win = getWin()
    if (!win) return false
    win.setFullScreen(!win.isFullScreen())
    return win.isFullScreen()
  })

  ipcMain.handle('app:getVersion', () => app.getVersion())

  ipcMain.handle('app:getPlatform', () => process.platform)

  // Remembered so Settings can show where the updater actually is when it
  // (re)opens — its status listener only exists while the dialog is open, so
  // without this a download finishing in the background was simply invisible.
  let lastUpdateStatus: { state: string; version?: string; percent?: number } = { state: 'idle' }
  function sendUpdateStatus(status: typeof lastUpdateStatus) {
    lastUpdateStatus = status
    getWin()?.webContents.send('app:updateStatus', status)
  }

  ipcMain.handle('app:getUpdateStatus', () => lastUpdateStatus)

  ipcMain.handle('app:checkForUpdate', () => {
    if (!app.isPackaged) {
      sendUpdateStatus({ state: 'dev' })
      return
    }
    sendUpdateStatus({ state: 'checking' })
    // Plain checkForUpdates(), not checkForUpdatesAndNotify(): Settings is
    // already displaying progress for this manual check, so the extra OS
    // notification was just a second, differently-worded voice.
    autoUpdater.checkForUpdates().catch(() => {
      sendUpdateStatus({ state: 'error' })
    })
  })

  ipcMain.handle('app:installUpdate', () => {
    // Goes through the window's close interception first, so the renderer
    // still flushes its debounced event-set autosave before the app swaps.
    autoUpdater.quitAndInstall()
  })

  autoUpdater.on('update-available', (info) => {
    sendUpdateStatus({ state: 'available', version: info.version })
  })
  autoUpdater.on('update-not-available', () => {
    sendUpdateStatus({ state: 'not-available' })
  })
  autoUpdater.on('download-progress', (progress) => {
    sendUpdateStatus({ state: 'downloading', percent: progress.percent })
  })
  autoUpdater.on('update-downloaded', (info) => {
    sendUpdateStatus({ state: 'downloaded', version: info.version })
  })
  autoUpdater.on('error', () => {
    sendUpdateStatus({ state: 'error' })
  })

  ipcMain.handle('ssp:import', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      title: 'Import Sports Sounds Pro Set',
      filters: [{ name: 'Sports Sounds Pro Sets', extensions: ['set'] }],
      properties: ['openFile']
    })
    if (canceled || !filePaths[0]) return null
    // SSP files use Windows-1252 encoding; latin1 covers all byte values safely
    const content = readFileSync(filePaths[0], 'latin1')
    return parseSspSet(content)
  })

  ipcMain.handle('folder:import', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      title: 'Import Folder',
      properties: ['openDirectory']
    })
    if (canceled || !filePaths[0]) return null
    runFolderImport(filePaths[0])
    return true
  })

  ipcMain.handle('library:list', () => loadLibraries())

  ipcMain.handle('library:addFolder', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      title: 'Add Media Library Folder',
      properties: ['openDirectory']
    })
    if (canceled || !filePaths[0]) return null
    const folderPath = filePaths[0]
    const { library, all } = createLibrary(folderPath)
    runLibraryScan(library.id, folderPath)
    return all
  })

  ipcMain.handle('library:rescan', (_event, id: string) => {
    const libraries = loadLibraries()
    const library = libraries.find((l) => l.id === id)
    if (library) runLibraryScan(id, library.folderPath)
    return libraries
  })

  ipcMain.handle('library:rename', (_event, id: string, name: string) => renameLibrary(id, name))

  ipcMain.handle('library:remove', (_event, id: string) => removeLibrary(id))
}
