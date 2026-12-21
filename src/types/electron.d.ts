import type { AppConfig, AudioDevicePrefs, TrackMetadata, MediaLibrary, Bank } from '../renderer/src/types'

export interface EventSetState {
  config: AppConfig | null
  filePath: string | null
  recentFiles: string[]
  audioDevices: AudioDevicePrefs
  showTrackTooltips: boolean
  showPlayedIndicator: boolean
  showMeters: boolean
  networkControl: NetworkControlPrefs
  uiZoom: number
  normalizeTargetLufs: number
  lastSeenChangelogVersion: string
  telemetryOptOut: boolean
  enableColorLabels: boolean
  enablePlayCounts: boolean
  spacebarAction: 'stop' | 'pause'
  escapeAction: 'stop' | 'pause'
  talkDuckLevel: number
  playlistPanelWidth: number
  libraryPanelWidth: number
}

export interface NetworkControlPrefs {
  enabled: boolean
  oscPort: number
  remotePort: number
}

export interface NetworkControlStatus {
  running: boolean
  oscPort: number
  remotePort: number
  addresses: string[]
  token: string
  error?: string
}

export type NetworkCommand =
  | { type: 'play'; trackId: string }
  | { type: 'selectBank'; bank: string | number }
  | { type: 'stop' | 'fade' | 'random' }
  | { type: 'volume'; value: number }
  | { type: 'selectPlaylist'; playlist: string | number }
  | { type: 'playlistPlay' | 'playlistStop' | 'playlistSkip' | 'playlistShuffle' }
  | { type: 'monitorPlay'; trackId: string }
  | { type: 'monitorStop' }

export interface NetworkPlaybackEventPayload {
  bus: 'main' | 'monitor'
  event: 'stopped' | 'ended'
  trackId: string
}

export interface NetworkRemainingTimePayload {
  remainingSeconds: number | null
  durationSeconds: number | null
  monitorRemainingSeconds: number | null
  monitorDurationSeconds: number | null
}

export interface EventSetOpenResult {
  config: AppConfig
  filePath: string
  recentFiles: string[]
}

export interface EventSetSaveAsResult {
  filePath: string
  recentFiles: string[]
}

export interface BankImportResult {
  bank: Bank
  colorLabelNames: Record<string, string>
}

export interface FolderImportTrack {
  filePath: string
  artist: string
  title: string
  duration: number
}

export interface FolderImportBank {
  name: string
  tracks: FolderImportTrack[]
}

// Update lifecycle as shown in Settings. 'available' means found on the feed
// (download starts immediately); only 'downloaded' means a restart installs
// it. 'dev' = running unpackaged, where the updater can't operate.
export interface UpdateStatus {
  state: 'idle' | 'checking' | 'available' | 'not-available' | 'downloading' | 'downloaded' | 'error' | 'dev'
  version?: string
  percent?: number
}

export interface ElectronAPI {
  openAudioFiles: (defaultPath?: string) => Promise<string[]>
  readAudioFile: (filePath: string) => Promise<ArrayBuffer>
  getTrackMetadata: (filePath: string) => Promise<TrackMetadata>
  checkFiles: (paths: string[]) => Promise<boolean[]>
  showItemInFolder: (filePath: string) => Promise<void>
  getPathForFile: (file: unknown) => string
  eventSet: {
    getInitialState: () => Promise<EventSetState>
    open: () => Promise<EventSetOpenResult | null>
    save: (config: AppConfig, filePath: string) => Promise<void>
    saveAs: (config: AppConfig) => Promise<EventSetSaveAsResult | null>
    openFile: (filePath: string) => Promise<EventSetOpenResult | null>
    clearRecent: () => Promise<void>
    setTitle: (title: string) => Promise<void>
  }
  ssp: {
    import: () => Promise<Array<{ name: string; tracks: Array<{ label: string; filePath: string; duration: string; name: string }> }> | null>
  }
  bank: {
    export: (bank: Bank, colorLabelNames: Record<string, string>) => Promise<boolean>
    import: () => Promise<BankImportResult | null>
  }
  folder: {
    import: () => Promise<boolean | null>
    onImportProgress: (callback: (progress: { scanned: number; total: number }) => void) => () => void
    onImportComplete: (callback: (result: { banks: FolderImportBank[] }) => void) => () => void
  }
  library: {
    list: () => Promise<MediaLibrary[]>
    addFolder: () => Promise<MediaLibrary[] | null>
    rescan: (id: string) => Promise<MediaLibrary[]>
    rename: (id: string, name: string) => Promise<MediaLibrary[]>
    remove: (id: string) => Promise<MediaLibrary[]>
    onScanProgress: (callback: (progress: { id: string; scanned: number; total: number }) => void) => () => void
    onScanComplete: (callback: (result: { id: string; libraries: MediaLibrary[] }) => void) => () => void
  }
  settings: {
    setAudioDevices: (outputDeviceId: string, monitorDeviceId: string, outputDeviceLabel: string, monitorDeviceLabel: string) => Promise<void>
    setShowTrackTooltips: (enabled: boolean) => Promise<void>
    setShowPlayedIndicator: (enabled: boolean) => Promise<void>
    setShowMeters: (enabled: boolean) => Promise<void>
    setNetworkControl: (prefs: NetworkControlPrefs) => Promise<NetworkControlStatus>
    setUiZoom: (zoom: number) => Promise<void>
    setNormalizeTargetLufs: (lufs: number) => Promise<void>
    setPlaylistPanelWidth: (width: number) => Promise<void>
    setLibraryPanelWidth: (width: number) => Promise<void>
    setLastSeenChangelogVersion: (version: string) => Promise<void>
    setTelemetryOptOut: (optOut: boolean) => Promise<void>
    setEnableColorLabels: (enabled: boolean) => Promise<void>
    setEnablePlayCounts: (enabled: boolean) => Promise<void>
    setSpacebarAction: (action: 'stop' | 'pause') => Promise<void>
    setEscapeAction: (action: 'stop' | 'pause') => Promise<void>
    setTalkDuckLevel: (level: number) => Promise<void>
  }
  network: {
    getStatus: () => Promise<NetworkControlStatus>
    publishState: (state: unknown) => void
    publishEvent: (payload: NetworkPlaybackEventPayload) => void
    publishRemaining: (payload: NetworkRemainingTimePayload) => void
    onCommand: (callback: (command: NetworkCommand) => void) => () => void
    onStatus: (callback: (status: NetworkControlStatus) => void) => () => void
  }
  app: {
    getVersion: () => Promise<string>
    getPlatform: () => Promise<NodeJS.Platform>
    checkForUpdate: () => Promise<void>
    installUpdate: () => Promise<void>
    getUpdateStatus: () => Promise<UpdateStatus>
    onUpdateStatus: (callback: (status: UpdateStatus) => void) => () => void
    onFlushBeforeQuit: (callback: () => void) => () => void
    flushBeforeQuitDone: (result: { needsSavePrompt: boolean }) => void
    onSaveAsBeforeQuit: (callback: () => void) => () => void
    saveAsBeforeQuitDone: (saved: boolean) => void
  }
  window: {
    toggleFullscreen: () => Promise<boolean>
    onFullscreenChange: (callback: (isFullscreen: boolean) => void) => () => void
  }
  report: {
    exportCsv: (csv: string, defaultFileName: string) => Promise<boolean>
  }
  onMenuAction: (callback: (action: string, data?: string) => void) => () => void
}

declare global {
  interface Window {
    electronAPI: ElectronAPI
  }
}
