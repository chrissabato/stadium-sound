import { useState, useEffect, useCallback, useRef } from 'react'
import type { AppConfig, AudioDevicePrefs, Bank, Track } from '../types'
import { DEFAULT_CONFIG, DEFAULT_AUDIO_DEVICE_PREFS } from '../types'
import type { NetworkControlPrefs, NetworkControlStatus } from '../../../types/electron'
import { DEFAULT_NORMALIZE_TARGET_LUFS } from './useAudioEngine'

function makeId() {
  return Math.random().toString(36).slice(2) + Date.now().toString(36)
}

function parseSspDuration(t: string): number {
  const [min, sec] = t.split(':').map(Number)
  return (min || 0) * 60 + (sec || 0)
}

export interface ConfigState {
  config: AppConfig
  currentFilePath: string | null
  loaded: boolean
  updateConfig: (next: AppConfig | ((prev: AppConfig) => AppConfig)) => void
  audioDevices: AudioDevicePrefs
  setAudioDevices: (prefs: AudioDevicePrefs) => void
  showTrackTooltips: boolean
  setShowTrackTooltips: (enabled: boolean) => void
  showPlayedIndicator: boolean
  setShowPlayedIndicator: (enabled: boolean) => void
  showMeters: boolean
  setShowMeters: (enabled: boolean) => void
  networkControl: NetworkControlPrefs
  networkStatus: NetworkControlStatus | null
  setNetworkControl: (prefs: NetworkControlPrefs) => Promise<void>
  uiZoom: number
  setUiZoom: (zoom: number) => void
  normalizeTargetLufs: number
  setNormalizeTargetLufs: (lufs: number) => void
  lastSeenChangelogVersion: string
  telemetryOptOut: boolean
  setTelemetryOptOut: (optOut: boolean) => void
  // Travels with the event set (AppConfig.colorLabelNames), not a machine
  // setting — see the field comment in types.ts.
  colorLabelNames: Record<string, string>
  setColorLabelNames: (names: Record<string, string>) => void
  // Gates the Track Colors settings section and the color filter button —
  // machine-level, off by default (see settingsStore.ts).
  enableColorLabels: boolean
  setEnableColorLabels: (enabled: boolean) => void
  // Gates the play-count badge on soundboard buttons and the Play Count
  // Report menu item — machine-level, off by default (see settingsStore.ts).
  enablePlayCounts: boolean
  setEnablePlayCounts: (enabled: boolean) => void
  // What Space/Escape do to the main bus — machine-level, default 'stop'
  // (see settingsStore.ts).
  spacebarAction: 'stop' | 'pause'
  setSpacebarAction: (action: 'stop' | 'pause') => void
  escapeAction: 'stop' | 'pause'
  setEscapeAction: (action: 'stop' | 'pause') => void
  // How far the Talk button ducks the main bus (0-1) — machine-level, see
  // settingsStore.ts.
  talkDuckLevel: number
  setTalkDuckLevel: (level: number) => void
  // User-dragged width (px) of the playlist side panel — machine-level, see
  // settingsStore.ts.
  playlistPanelWidth: number
  setPlaylistPanelWidth: (width: number) => void
  libraryPanelWidth: number
  setLibraryPanelWidth: (width: number) => void
  // Non-null while a File > Import Folder… scan is running in the main
  // process — drives the progress overlay in App.tsx.
  folderImportProgress: { scanned: number; total: number } | null
}

function fileLabel(filePath: string | null): string {
  if (!filePath) return 'Untitled Event Set'
  return filePath.split(/[\\/]/).pop() ?? 'Event Set'
}

function updateWindowTitle(filePath: string | null): void {
  const label = fileLabel(filePath)
  window.electronAPI.eventSet.setTitle(`${label} — Stadium Sound`)
}

export function useConfig(): ConfigState {
  const [config, setConfig] = useState<AppConfig>(DEFAULT_CONFIG)
  const [currentFilePath, setCurrentFilePath] = useState<string | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [audioDevices, setAudioDevicesState] = useState<AudioDevicePrefs>(DEFAULT_AUDIO_DEVICE_PREFS)
  const [showTrackTooltips, setShowTrackTooltipsState] = useState(true)
  const [showPlayedIndicator, setShowPlayedIndicatorState] = useState(true)
  const [showMeters, setShowMetersState] = useState(true)
  const [networkControl, setNetworkControlState] = useState<NetworkControlPrefs>({ enabled: false, oscPort: 9000, remotePort: 9001 })
  const [networkStatus, setNetworkStatus] = useState<NetworkControlStatus | null>(null)
  const [uiZoom, setUiZoomState] = useState(1)
  const [normalizeTargetLufs, setNormalizeTargetLufsState] = useState(DEFAULT_NORMALIZE_TARGET_LUFS)
  const [lastSeenChangelogVersion, setLastSeenChangelogVersion] = useState('')
  const [telemetryOptOut, setTelemetryOptOutState] = useState(false)
  const [enableColorLabels, setEnableColorLabelsState] = useState(false)
  const [enablePlayCounts, setEnablePlayCountsState] = useState(false)
  const [spacebarAction, setSpacebarActionState] = useState<'stop' | 'pause'>('stop')
  const [escapeAction, setEscapeActionState] = useState<'stop' | 'pause'>('stop')
  const [talkDuckLevel, setTalkDuckLevelState] = useState(0.2)
  const [playlistPanelWidth, setPlaylistPanelWidthState] = useState(260)
  const [libraryPanelWidth, setLibraryPanelWidthState] = useState(560)
  const [folderImportProgress, setFolderImportProgress] = useState<{ scanned: number; total: number } | null>(null)

  const configRef = useRef<AppConfig>(DEFAULT_CONFIG)
  const filePathRef = useRef<string | null>(null)
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => { configRef.current = config }, [config])
  useEffect(() => { filePathRef.current = currentFilePath }, [currentFilePath])

  function applyState(cfg: AppConfig, fp: string | null): void {
    setConfig(cfg)
    setCurrentFilePath(fp)
    updateWindowTitle(fp)
  }

  // Load on mount
  useEffect(() => {
    const removeStatus = window.electronAPI.network.onStatus(setNetworkStatus)
    window.electronAPI.eventSet.getInitialState().then((state) => {
      if (state.config) {
        applyState(state.config as AppConfig, state.filePath)
      } else {
        updateWindowTitle(null)
      }
      setAudioDevicesState(state.audioDevices)
      setShowTrackTooltipsState(state.showTrackTooltips)
      setShowPlayedIndicatorState(state.showPlayedIndicator)
      setShowMetersState(state.showMeters)
      setNetworkControlState(state.networkControl)
      window.electronAPI.network.getStatus().then(setNetworkStatus).catch(() => {})
      setUiZoomState(state.uiZoom)
      setNormalizeTargetLufsState(state.normalizeTargetLufs)
      setLastSeenChangelogVersion(state.lastSeenChangelogVersion)
      setTelemetryOptOutState(state.telemetryOptOut)
      setEnableColorLabelsState(state.enableColorLabels)
      setEnablePlayCountsState(state.enablePlayCounts)
      setSpacebarActionState(state.spacebarAction)
      setEscapeActionState(state.escapeAction)
      setTalkDuckLevelState(state.talkDuckLevel)
      setPlaylistPanelWidthState(state.playlistPanelWidth)
      setLibraryPanelWidthState(state.libraryPanelWidth)
      setLoaded(true)
    })
    return removeStatus
  }, [])

  const setAudioDevices = useCallback((prefs: AudioDevicePrefs) => {
    setAudioDevicesState(prefs)
    window.electronAPI.settings.setAudioDevices(prefs.outputDeviceId, prefs.monitorDeviceId, prefs.outputDeviceLabel, prefs.monitorDeviceLabel)
  }, [])

  const setShowTrackTooltips = useCallback((enabled: boolean) => {
    setShowTrackTooltipsState(enabled)
    window.electronAPI.settings.setShowTrackTooltips(enabled)
  }, [])

  const setShowPlayedIndicator = useCallback((enabled: boolean) => {
    setShowPlayedIndicatorState(enabled)
    window.electronAPI.settings.setShowPlayedIndicator(enabled)
  }, [])

  const setShowMeters = useCallback((enabled: boolean) => {
    setShowMetersState(enabled)
    window.electronAPI.settings.setShowMeters(enabled)
  }, [])

  const setTelemetryOptOut = useCallback((optOut: boolean) => {
    setTelemetryOptOutState(optOut)
    window.electronAPI.settings.setTelemetryOptOut(optOut)
  }, [])

  const setEnableColorLabels = useCallback((enabled: boolean) => {
    setEnableColorLabelsState(enabled)
    window.electronAPI.settings.setEnableColorLabels(enabled)
  }, [])

  const setEnablePlayCounts = useCallback((enabled: boolean) => {
    setEnablePlayCountsState(enabled)
    window.electronAPI.settings.setEnablePlayCounts(enabled)
  }, [])

  const setSpacebarAction = useCallback((action: 'stop' | 'pause') => {
    setSpacebarActionState(action)
    window.electronAPI.settings.setSpacebarAction(action)
  }, [])

  const setEscapeAction = useCallback((action: 'stop' | 'pause') => {
    setEscapeActionState(action)
    window.electronAPI.settings.setEscapeAction(action)
  }, [])

  const setTalkDuckLevel = useCallback((level: number) => {
    setTalkDuckLevelState(level)
    window.electronAPI.settings.setTalkDuckLevel(level)
  }, [])

  // Called only on drag-end (see PlaylistPanel's resize handle), not on every
  // pixel, so this doesn't need its own debouncing.
  const setLibraryPanelWidth = useCallback((width: number) => {
    setLibraryPanelWidthState(width)
    window.electronAPI.settings.setLibraryPanelWidth(width)
  }, [])

  const setPlaylistPanelWidth = useCallback((width: number) => {
    setPlaylistPanelWidthState(width)
    window.electronAPI.settings.setPlaylistPanelWidth(width)
  }, [])

  const setNetworkControl = useCallback(async (prefs: NetworkControlPrefs) => {
    setNetworkControlState(prefs)
    setNetworkStatus(await window.electronAPI.settings.setNetworkControl(prefs))
  }, [])

  const setUiZoom = useCallback((zoom: number) => {
    setUiZoomState(zoom)
    window.electronAPI.settings.setUiZoom(zoom)
  }, [])

  const setNormalizeTargetLufs = useCallback((lufs: number) => {
    setNormalizeTargetLufsState(lufs)
    window.electronAPI.settings.setNormalizeTargetLufs(lufs)
  }, [])

  const scheduleAutoSave = useCallback((updated: AppConfig) => {
    const fp = filePathRef.current
    if (!fp) return
    if (saveTimer.current) clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(() => {
      if (filePathRef.current) {
        window.electronAPI.eventSet.save(updated, filePathRef.current)
      }
    }, 400)
  }, [])

  const updateConfig = useCallback(
    (next: AppConfig | ((prev: AppConfig) => AppConfig)) => {
      setConfig((prev) => {
        const updated = typeof next === 'function' ? next(prev) : next
        scheduleAutoSave(updated)
        return updated
      })
    },
    [scheduleAutoSave]
  )

  const colorLabelNames = config.colorLabelNames ?? {}

  const setColorLabelNames = useCallback((names: Record<string, string>) => {
    updateConfig((c) => ({ ...c, colorLabelNames: names }))
  }, [updateConfig])

  // Main process asks us to flush any pending debounced autosave before
  // the window actually closes (see main's `close` handler). A new event
  // set with no file yet has nowhere to autosave to, so instead we report
  // back whether it has unsaved content — main then prompts the user.
  useEffect(() => {
    const remove = window.electronAPI.app.onFlushBeforeQuit(async () => {
      if (saveTimer.current) {
        clearTimeout(saveTimer.current)
        saveTimer.current = null
      }
      try {
        const fp = filePathRef.current
        if (fp) {
          await window.electronAPI.eventSet.save(configRef.current, fp)
          window.electronAPI.app.flushBeforeQuitDone({ needsSavePrompt: false })
          return
        }
        const cfg = configRef.current
        const hasContent = cfg.banks.length > 0 || cfg.playlists.length > 0
        window.electronAPI.app.flushBeforeQuitDone({ needsSavePrompt: hasContent })
      } catch {
        window.electronAPI.app.flushBeforeQuitDone({ needsSavePrompt: false })
      }
    })
    return remove
  }, [])

  // Main process asks us to run the Save As flow (same as the File > Save As
  // menu action) when the user picks "Save…" from the unsaved-changes prompt
  // shown on close.
  useEffect(() => {
    const remove = window.electronAPI.app.onSaveAsBeforeQuit(async () => {
      const result = await window.electronAPI.eventSet.saveAs(configRef.current)
      if (result) {
        setCurrentFilePath(result.filePath)
        updateWindowTitle(result.filePath)
      }
      window.electronAPI.app.saveAsBeforeQuitDone(!!result)
    })
    return remove
  }, [])

  // Folder import (File > Import Folder…) runs in the main process and
  // reports back over these two channels rather than a single IPC response,
  // since scanning a whole show's worth of folders can take a while.
  useEffect(() => {
    const offProgress = window.electronAPI.folder.onImportProgress(setFolderImportProgress)
    const offComplete = window.electronAPI.folder.onImportComplete(({ banks }) => {
      setFolderImportProgress(null)
      if (!banks || banks.length === 0) return
      const newBanks: Bank[] = banks.map((b) => ({
        id: makeId(),
        name: b.name,
        tracks: b.tracks.map((t): Track => ({
          id: makeId(),
          filePath: t.filePath,
          title: t.title,
          artist: t.artist,
          duration: t.duration,
          inPoint: 0,
          outPoint: t.duration
        }))
      }))
      updateConfig((c) => ({
        ...c,
        banks: [...c.banks, ...newBanks],
        selectedBankId: newBanks[0]?.id ?? c.selectedBankId
      }))
    })
    return () => { offProgress(); offComplete() }
  }, [updateConfig])

  // Native menu actions from main process
  useEffect(() => {
    const remove = window.electronAPI.onMenuAction(async (action, data) => {
      if (action === 'new') {
        applyState(DEFAULT_CONFIG, null)
      } else if (action === 'open') {
        const result = await window.electronAPI.eventSet.open()
        if (result) applyState(result.config, result.filePath)
      } else if (action === 'save') {
        const fp = filePathRef.current
        if (fp) {
          window.electronAPI.eventSet.save(configRef.current, fp)
        } else {
          const result = await window.electronAPI.eventSet.saveAs(configRef.current)
          if (result) {
            setCurrentFilePath(result.filePath)
            updateWindowTitle(result.filePath)
          }
        }
      } else if (action === 'saveAs') {
        const result = await window.electronAPI.eventSet.saveAs(configRef.current)
        if (result) {
          setCurrentFilePath(result.filePath)
          updateWindowTitle(result.filePath)
        }
      } else if (action === 'openRecent' && data) {
        const result = await window.electronAPI.eventSet.openFile(data)
        if (result) applyState(result.config, result.filePath)
      } else if (action === 'clearRecent') {
        await window.electronAPI.eventSet.clearRecent()
      } else if (action === 'importSsp') {
        const pages = await window.electronAPI.ssp.import()
        if (!pages || pages.length === 0) return
        const newBanks: Bank[] = pages.map((page) => ({
          id: makeId(),
          name: page.name,
          tracks: page.tracks.map((t): Track => {
            const duration = parseSspDuration(t.duration)
            const title = t.label || t.name
            const artist = t.name && t.name !== t.label ? t.name : ''
            return {
              id: makeId(),
              filePath: t.filePath,
              title,
              artist,
              duration,
              inPoint: 0,
              outPoint: duration
            }
          })
        }))
        const updated: AppConfig = {
          ...DEFAULT_CONFIG,
          banks: newBanks,
          selectedBankId: newBanks[0]?.id ?? ''
        }
        applyState(updated, null)
        scheduleAutoSave(updated)
      } else if (action === 'importBank') {
        const result = await window.electronAPI.bank.import()
        if (!result) return
        const existingHotkeys = new Set(
          configRef.current.banks.flatMap((b) => b.tracks).map((t) => t.hotkey).filter((h): h is string => !!h)
        )
        const bank: Bank = {
          id: makeId(),
          name: result.bank.name,
          tracks: result.bank.tracks.map((t) => {
            const id = makeId()
            const hotkey = t.hotkey && !existingHotkeys.has(t.hotkey) ? t.hotkey : undefined
            if (hotkey) existingHotkeys.add(hotkey)
            return { ...t, id, hotkey }
          })
        }
        updateConfig((c) => ({
          ...c,
          banks: [...c.banks, bank],
          selectedBankId: bank.id,
          colorLabelNames: { ...result.colorLabelNames, ...c.colorLabelNames }
        }))
      } else if (action === 'importFolder') {
        const started = await window.electronAPI.folder.import()
        if (started) setFolderImportProgress({ scanned: 0, total: 0 })
      }
    })
    return remove
  }, [])

  return { config, currentFilePath, loaded, updateConfig, audioDevices, setAudioDevices, showTrackTooltips, setShowTrackTooltips, showPlayedIndicator, setShowPlayedIndicator, showMeters, setShowMeters, networkControl, networkStatus, setNetworkControl, uiZoom, setUiZoom, normalizeTargetLufs, setNormalizeTargetLufs, lastSeenChangelogVersion, telemetryOptOut, setTelemetryOptOut, colorLabelNames, setColorLabelNames, enableColorLabels, setEnableColorLabels, enablePlayCounts, setEnablePlayCounts, spacebarAction, setSpacebarAction, escapeAction, setEscapeAction, talkDuckLevel, setTalkDuckLevel, playlistPanelWidth, setPlaylistPanelWidth, libraryPanelWidth, setLibraryPanelWidth, folderImportProgress }
}
