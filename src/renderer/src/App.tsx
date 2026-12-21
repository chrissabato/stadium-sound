import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAudioEngine, CLIP_DECODE_MAX_SECONDS, type AudioBus } from './hooks/useAudioEngine'
import { useConfig } from './hooks/useConfig'
import { useLibraries } from './hooks/useLibraries'
import { Toolbar } from './components/Toolbar'
import type { TrackSearchHandle } from './components/TrackSearch'
import { Sidebar } from './components/Sidebar'
import { TrackGrid } from './components/TrackGrid'
import { NowPlayingBar } from './components/NowPlayingBar'
import { LevelMeters } from './components/LevelMeters'
import { TrackEditor } from './components/TrackEditor'
import { Settings } from './components/Settings'
import { FeedbackModal } from './components/FeedbackModal'
import { PlaylistPanel } from './components/PlaylistPanel'
import { ShortcutsModal } from './components/ShortcutsModal'
import { ChangelogModal } from './components/ChangelogModal'
import { FolderImportProgress } from './components/FolderImportProgress'
import { LoudnessReportModal } from './components/LoudnessReportModal'
import { PlayCountReportModal } from './components/PlayCountReportModal'
import { CHANGELOG } from './changelog'
import { LibraryManager } from './components/LibraryManager'
import { AddFromLibraryModal } from './components/AddFromLibraryModal'
import { LibraryBrowser } from './components/LibraryBrowser'
import { ConfirmDialog } from './components/ConfirmDialog'
import type { AppConfig, Bank, Track, Playlist, PlaylistTrack, LibraryTrack } from './types'
import { normalizeHotkeyEvent, TRACK_COLORS, getColorLabelName } from './types'
import type { NetworkCommand } from '../../types/electron'

function makeId() {
  return Math.random().toString(36).slice(2) + Date.now().toString(36)
}

// Resolves a persisted device selection against what's currently enumerated.
// A direct id match is authoritative (and refreshes the remembered label in
// case it changed). Otherwise — e.g. a USB interface handed a freshly
// generated endpoint id by Windows after a sleep/reboot — fall back to the
// last-known label; a unique label match lets the id self-heal silently.
// No match at all leaves the stale id in place and reports unmatched, so the
// caller can warn instead of staying silent while audio quietly falls back
// to the system default.
function resolveStoredDevice(
  id: string,
  label: string,
  outputs: MediaDeviceInfo[]
): { id: string; label: string; matched: boolean } {
  if (id === '') return { id: '', label: '', matched: true }
  const byId = outputs.find((d) => d.deviceId === id)
  if (byId) return { id, label: byId.label, matched: true }
  if (label) {
    const candidates = outputs.filter((d) => d.deviceId !== 'default' && d.deviceId !== 'communications' && d.label === label)
    if (candidates.length === 1) return { id: candidates[0].deviceId, label, matched: true }
  }
  return { id, label, matched: false }
}

const EMPTY_PLAYED_IDS = new Set<string>()

// The event set autosaves on every change, so a deletion is committed to disk
// the moment it happens — destructive actions go through a ConfirmDialog first.
type ConfirmRequest = {
  title: string
  message: string
  confirmLabel: string
  action: () => void
}

// Only short played ranges are worth decoding to PCM — full songs stream from
// disk. Unknown duration (failed metadata read) is treated as long, i.e.
// streamed, until a reprobe can self-heal it.
function shouldDecode(t: { duration: number; inPoint?: number; outPoint?: number }): boolean {
  const inPoint = t.inPoint ?? 0
  const outPoint = t.outPoint || t.duration
  const played = outPoint - inPoint
  return played > 0 && played <= CLIP_DECODE_MAX_SECONDS
}

type DecodeRange = {
  duration: number | Promise<number>
  inPoint?: number
  outPoint?: number
}

// Mirrors NowPlayingBar's progress math, but for the network broadcast rather
// than a per-frame rAF loop. While paused, ctx.currentTime keeps advancing
// even though playback doesn't — useAudioEngine already records the exact
// ctxTime a bus was paused at (pauseCtxTime), so using that instead of the
// live clock gives the exact pause position rather than one stale by up to a
// tick interval.
function remainingSecondsFor(
  ctx: AudioContext | null,
  startCtxTime: number | null,
  pauseCtxTime: number | null,
  duration: number | null,
  paused: boolean
): number | null {
  if (duration === null || !ctx || startCtxTime === null) return null
  const now = paused && pauseCtxTime !== null ? pauseCtxTime : ctx.currentTime
  const elapsed = Math.min(Math.max(0, now - startCtxTime), duration)
  return Math.max(0, duration - elapsed)
}

// Runs `tasks` with at most `limit` in flight at once. Keeping background
// buffer pre-loads capped (rather than firing all of them at once) leaves
// decode capacity free so an on-demand click for a not-yet-started track
// can jump the queue instead of waiting behind a big burst of decodes.
async function runWithConcurrency(tasks: (() => Promise<unknown>)[], limit: number): Promise<void> {
  let next = 0
  async function worker() {
    while (next < tasks.length) {
      const task = tasks[next++]
      await task().catch(() => {})
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker))
}

export default function App() {
  const { config, currentFilePath, updateConfig, loaded, audioDevices, setAudioDevices, showTrackTooltips, setShowTrackTooltips, showPlayedIndicator, setShowPlayedIndicator, showMeters, setShowMeters, networkControl, networkStatus, setNetworkControl, uiZoom, setUiZoom, normalizeTargetLufs, setNormalizeTargetLufs, lastSeenChangelogVersion, telemetryOptOut, setTelemetryOptOut, colorLabelNames, setColorLabelNames, enableColorLabels, setEnableColorLabels, enablePlayCounts, setEnablePlayCounts, spacebarAction, setSpacebarAction, escapeAction, setEscapeAction, talkDuckLevel, setTalkDuckLevel, playlistPanelWidth, setPlaylistPanelWidth, libraryPanelWidth, setLibraryPanelWidth, folderImportProgress } = useConfig()
  const audio = useAudioEngine((bus, event, trackId) => {
    if (networkControl.enabled) window.electronAPI.network.publishEvent({ bus, event, trackId })
  })
  const libraries = useLibraries()
  const [editingTrack, setEditingTrack] = useState<Track | null>(null)
  const [nowPlayingTrack, setNowPlayingTrack] = useState<Track | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [feedbackOpen, setFeedbackOpen] = useState(false)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [loudnessReportOpen, setLoudnessReportOpen] = useState(false)
  const [playCountReportOpen, setPlayCountReportOpen] = useState(false)
  const [changelogOpen, setChangelogOpen] = useState(false)
  const [appVersion, setAppVersion] = useState('')
  const [libraryManagerOpen, setLibraryManagerOpen] = useState(false)
  const [addFromLibraryTarget, setAddFromLibraryTarget] = useState<'bank' | 'playlist' | null>(null)
  const [addMenuOpen, setAddMenuOpen] = useState(false)
  const [colorFilter, setColorFilter] = useState<string | null>(null)
  const [colorFilterOpen, setColorFilterOpen] = useState(false)
  const [isReordering, setIsReordering] = useState(false)
  const [isAutoMode, setIsAutoMode] = useState(false)
  const [missingFileIds, setMissingFileIds] = useState<Set<string>>(new Set())
  const [showPlaylistPanel, setShowPlaylistPanel] = useState(false)
  const [showLibraryPanel, setShowLibraryPanel] = useState(false)
  const [isAddToPlaylistMode, setIsAddToPlaylistMode] = useState(false)
  const [playingPlaylistId, setPlayingPlaylistId] = useState<string | null>(null)
  const [playlistIndex, setPlaylistIndex] = useState(-1)
  const [selectedTrackIndex, setSelectedTrackIndex] = useState(-1)
  const [highlightedTrackId, setHighlightedTrackId] = useState<string | null>(null)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(null)
  const suppressPlaylistAdvanceRef = useRef(false)
  const lastAutoTrackIdRef = useRef<string | null>(null)
  const searchRef = useRef<TrackSearchHandle>(null)

  // Turning the feature off mid-session shouldn't leave the grid stuck
  // showing a cross-bank filtered view with no way to see the button that
  // controls it.
  useEffect(() => {
    if (!enableColorLabels) {
      setColorFilter(null)
      setColorFilterOpen(false)
    }
  }, [enableColorLabels])

  // Mirrors resetAllPlayCounts above, but for the played flag — independent
  // of playCount, which this never touches.
  const resetPlayed = () => {
    updateConfig((c) => ({
      ...c,
      banks: c.banks.map((bank) => ({
        ...bank,
        tracks: bank.tracks.map((t) => t.playedThisEvent ? { ...t, playedThisEvent: undefined } : t)
      })),
      playlists: (c.playlists ?? []).map((p) => ({
        ...p,
        tracks: p.tracks.map((t) => t.playedThisEvent ? { ...t, playedThisEvent: undefined } : t)
      }))
    }))
  }

  const verifyTracks = async () => {
    const allTracks = config.banks.flatMap((b) => b.tracks)
    const paths = allTracks.map((t) => t.filePath)
    const results = await window.electronAPI.checkFiles(paths)
    const missing = new Set(allTracks.filter((_, i) => !results[i]).map((t) => t.id))
    setMissingFileIds(missing)
  }

  // Bulk apply from the Loudness Report's "Normalize Out-of-Range" button —
  // sets Audio Level the same way the per-track Normalize button does, just
  // for many tracks (across any bank) at once.
  const applyNormalizeGains = (updates: { trackId: string; volume: number }[]) => {
    if (updates.length === 0) return
    const byId = new Map(updates.map((u) => [u.trackId, u.volume]))
    updateConfig((c) => ({
      ...c,
      banks: c.banks.map((bank) => ({
        ...bank,
        tracks: bank.tracks.map((t) => {
          const volume = byId.get(t.id)
          if (volume === undefined) return t
          return { ...t, volume: volume !== 1 ? volume : undefined }
        })
      }))
    }))
  }

  // Counts main-bus plays only — a monitor audition is a private cue and
  // must never inflate the total used for E+ audio-log submissions.
  //
  // A track added to a playlist from a bank button keeps that bank track's
  // id (see addTrackToPlaylist), but a track added to a playlist straight
  // from a library search gets its own fresh id with no bank counterpart —
  // so playCount can't live solely on the bank copy. Every object sharing
  // this id (in any bank, in any playlist) is kept mirrored to the same
  // count instead, so however a track gets triggered, one running total.
  function findPlayCount(c: AppConfig, trackId: string): number {
    return c.banks.flatMap((b) => b.tracks).find((t) => t.id === trackId)?.playCount
      ?? (c.playlists ?? []).flatMap((p) => p.tracks).find((t) => t.id === trackId)?.playCount
      ?? 0
  }

  function applyPlayCount(c: AppConfig, trackId: string, value: number | undefined): AppConfig {
    return {
      ...c,
      banks: c.banks.map((bank) => ({
        ...bank,
        tracks: bank.tracks.map((t) => t.id === trackId ? { ...t, playCount: value } : t)
      })),
      playlists: (c.playlists ?? []).map((p) => ({
        ...p,
        tracks: p.tracks.map((t) => t.id === trackId ? { ...t, playCount: value } : t)
      }))
    }
  }

  function incrementPlayCount(trackId: string) {
    updateConfig((c) => applyPlayCount(c, trackId, findPlayCount(c, trackId) + 1))
  }

  // Undoes the optimistic increment above once the async file-existence
  // check (see playTrackForce) confirms the track never actually played.
  function decrementPlayCount(trackId: string) {
    updateConfig((c) => {
      const current = findPlayCount(c, trackId)
      if (!current) return c
      const next = current - 1
      return applyPlayCount(c, trackId, next > 0 ? next : undefined)
    })
  }

  // Bulk reset from the Play Count Report — the only way playCount ever
  // goes back to zero; nothing else in the app auto-clears it.
  const resetAllPlayCounts = () => {
    updateConfig((c) => ({
      ...c,
      banks: c.banks.map((bank) => ({
        ...bank,
        tracks: bank.tracks.map((t) => t.playCount ? { ...t, playCount: undefined } : t)
      })),
      playlists: (c.playlists ?? []).map((p) => ({
        ...p,
        tracks: p.tracks.map((t) => t.playCount ? { ...t, playCount: undefined } : t)
      }))
    }))
  }

  // Mirrors findPlayCount/applyPlayCount above — same reason a track's
  // played flag has to be kept in sync across every bank/playlist copy
  // sharing its id.
  function findPlayed(c: AppConfig, trackId: string): boolean {
    return c.banks.flatMap((b) => b.tracks).find((t) => t.id === trackId)?.playedThisEvent
      ?? (c.playlists ?? []).flatMap((p) => p.tracks).find((t) => t.id === trackId)?.playedThisEvent
      ?? false
  }

  function applyPlayed(c: AppConfig, trackId: string, value: boolean | undefined): AppConfig {
    return {
      ...c,
      banks: c.banks.map((bank) => ({
        ...bank,
        tracks: bank.tracks.map((t) => t.id === trackId ? { ...t, playedThisEvent: value } : t)
      })),
      playlists: (c.playlists ?? []).map((p) => ({
        ...p,
        tracks: p.tracks.map((t) => t.id === trackId ? { ...t, playedThisEvent: value } : t)
      }))
    }
  }

  function markPlayed(trackId: string) {
    updateConfig((c) => findPlayed(c, trackId) ? c : applyPlayed(c, trackId, true))
  }

  function unmarkPlayed(trackId: string) {
    updateConfig((c) => findPlayed(c, trackId) ? applyPlayed(c, trackId, undefined) : c)
  }

  useEffect(() => {
    return window.electronAPI.window.onFullscreenChange(setIsFullscreen)
  }, [])

  // Pop What's New once after an update. A blank recorded version means a
  // fresh install (or first run of the release that introduced this) — record
  // silently so new users aren't greeted with a changelog.
  useEffect(() => {
    if (!loaded) return
    window.electronAPI.app.getVersion().then((v) => {
      setAppVersion(v)
      if (lastSeenChangelogVersion === v) return
      if (lastSeenChangelogVersion && CHANGELOG.some((r) => r.version === v)) setChangelogOpen(true)
      window.electronAPI.settings.setLastSeenChangelogVersion(v)
    }).catch(() => {})
  }, [loaded])

  // Keep audio engine in sync with persisted fade settings
  useEffect(() => {
    audio.setFadeSettings({
      fadeIn: config.fadeIn ?? 0,
      fadeOut: config.fadeOut ?? 0,
      crossFade: config.crossFade ?? 0
    })
  }, [config.fadeIn, config.fadeOut, config.crossFade])

  // Keep audio engine in sync with output device selection
  useEffect(() => {
    audio.setOutputDevices(audioDevices.outputDeviceId, audioDevices.monitorDeviceId)
  }, [audioDevices.outputDeviceId, audioDevices.monitorDeviceId])

  // Keep audio engine in sync with the configured Talk duck level
  useEffect(() => {
    audio.setTalkDuckLevel(talkDuckLevel)
  }, [talkDuckLevel])

  // Settings stores '' for "System Default" (legacy configs may hold Chromium's
  // synthetic 'default'/'communications' ids). To tell whether the monitor and
  // main outputs are physically the same device, resolve those aliases to the
  // concrete device backing the system default — matched via the synthetic
  // 'default' entry's groupId, falling back to its "Default - <label>" label.
  const [systemDefaultDeviceId, setSystemDefaultDeviceId] = useState<string | null>(null)
  // True once enumeration has run and found no match (by id or remembered
  // label) for that bus's persisted device — surfaced as a warning in the
  // Toolbar/Settings instead of staying silent while it falls back to default.
  const [audioDeviceUnmatched, setAudioDeviceUnmatched] = useState({ output: false, monitor: false })
  useEffect(() => {
    let cancelled = false
    async function refresh() {
      try {
        const outputs = (await navigator.mediaDevices.enumerateDevices())
          .filter((d) => d.kind === 'audiooutput')
        if (cancelled) return

        const def = outputs.find((d) => d.deviceId === 'default')
        const real = def && outputs.find((d) =>
          d.deviceId !== 'default' && d.deviceId !== 'communications' &&
          (d.groupId === def.groupId || (d.label !== '' && def.label.endsWith(d.label))))
        setSystemDefaultDeviceId(real?.deviceId ?? null)

        const output = resolveStoredDevice(audioDevices.outputDeviceId, audioDevices.outputDeviceLabel, outputs)
        const monitor = resolveStoredDevice(audioDevices.monitorDeviceId, audioDevices.monitorDeviceLabel, outputs)
        setAudioDeviceUnmatched({ output: !output.matched, monitor: !monitor.matched })
        // A label re-match (or a refreshed label on a still-valid id) found
        // something different from what's persisted — adopt it so Settings
        // and the next launch see it as a normal, known selection.
        if (output.id !== audioDevices.outputDeviceId || output.label !== audioDevices.outputDeviceLabel ||
            monitor.id !== audioDevices.monitorDeviceId || monitor.label !== audioDevices.monitorDeviceLabel) {
          setAudioDevices({
            outputDeviceId: output.id,
            outputDeviceLabel: output.label,
            monitorDeviceId: monitor.id,
            monitorDeviceLabel: monitor.label
          })
        }
      } catch {
        if (!cancelled) setSystemDefaultDeviceId(null)
      }
    }
    refresh()
    navigator.mediaDevices.addEventListener('devicechange', refresh)
    return () => {
      cancelled = true
      navigator.mediaDevices.removeEventListener('devicechange', refresh)
    }
  }, [audioDevices.outputDeviceId, audioDevices.outputDeviceLabel, audioDevices.monitorDeviceId, audioDevices.monitorDeviceLabel])

  const resolveDeviceId = (id: string) =>
    id === '' || id === 'default' || id === 'communications' ? systemDefaultDeviceId : id
  // Both selections pointing at the default alias always count as the same
  // device, even when the default couldn't be resolved (null === null).
  const monitorMatchesOutput =
    resolveDeviceId(audioDevices.outputDeviceId) === resolveDeviceId(audioDevices.monitorDeviceId)

  // If a device change (or settings edit) collapses monitor and main onto the
  // same device while the monitor bus is armed, disarm it — the button is
  // disabled in that state, so it could never be un-armed by hand.
  useEffect(() => {
    if (monitorMatchesOutput && audio.isMonitorMode) audio.setMonitorMode(false)
  }, [monitorMatchesOutput, audio.isMonitorMode])

  // Keep audio engine in sync with the persisted master volume — without this
  // the engine plays at full volume after a restart until the slider is moved.
  useEffect(() => {
    audio.setMasterVolume(config.masterVolume ?? 1)
  }, [config.masterVolume])

  const selectedBank = config.banks.find((b) => b.id === config.selectedBankId) ?? null
  const selectedPlaylist = (config.playlists ?? []).find((p) => p.id === config.selectedPlaylistId) ?? null
  // Derived from the persisted playedThisEvent flag (not local state) so the
  // "already played" tint survives an app restart — see types.ts:Track.
  const playedIds = useMemo(
    () => new Set((selectedBank?.tracks ?? []).filter((t) => t.playedThisEvent).map((t) => t.id)),
    [selectedBank]
  )
  const hasUnplayedTracks = !!selectedBank?.tracks.some((t) => !playedIds.has(t.id) && !missingFileIds.has(t.id))
  // A color filter searches every bank, not just the selected one — Reorder
  // is disabled whenever it's active (see the button below) since dragging
  // to reorder a cross-bank list has no single array to write back to.
  const totalTracksAllBanks = config.banks.reduce((sum, b) => sum + b.tracks.length, 0)
  const displayedTracks = colorFilter
    ? config.banks.flatMap((b) => b.tracks.filter((t) => t.colorLabel === colorFilter))
    : (selectedBank?.tracks ?? [])
  const displayedTrackBankNames = colorFilter
    ? new Map(config.banks.flatMap((b) => b.tracks.filter((t) => t.colorLabel === colorFilter).map((t) => [t.id, b.name] as const)))
    : null

  // Lets the Sidebar flag which bank owns the track currently cued on the
  // monitor bus, so it stays visible even after switching to a different bank.
  const monitorPlayingBankId = audio.monitorPlayingTrackId
    ? config.banks.find((b) => b.tracks.some((t) => t.id === audio.monitorPlayingTrackId))?.id ?? null
    : null

  // Same idea for the main bus: flag the bank that owns the track currently
  // playing on main, so it's still visible if the user has switched away.
  const mainPlayingBankId = audio.playingTrackId
    ? config.banks.find((b) => b.tracks.some((t) => t.id === audio.playingTrackId))?.id ?? null
    : null

  function selectBank(id: string) {
    setIsReordering(false)
    updateConfig((c) => ({ ...c, selectedBankId: id }))
  }

  function jumpToSearchResult(bankId: string, track: Track) {
    selectBank(bankId)
    setHighlightedTrackId(track.id)
  }

  // Auto-fade the search-result highlight after a few seconds.
  useEffect(() => {
    if (!highlightedTrackId) return
    const t = setTimeout(() => setHighlightedTrackId(null), 2500)
    return () => clearTimeout(t)
  }, [highlightedTrackId])

  function addBank(name: string) {
    const bank: Bank = { id: makeId(), name, tracks: [] }
    updateConfig((c) => ({
      ...c,
      banks: [...c.banks, bank],
      selectedBankId: bank.id
    }))
  }

  function exportBank(bank: Bank) {
    const usedColors = new Set(bank.tracks.map((t) => t.colorLabel).filter((c): c is string => !!c))
    const colorLabelNames = Object.fromEntries(
      Object.entries(config.colorLabelNames ?? {}).filter(([hex]) => usedColors.has(hex))
    )
    window.electronAPI.bank.export(bank, colorLabelNames)
  }

  function renameBank(id: string, name: string) {
    updateConfig((c) => ({
      ...c,
      banks: c.banks.map((b) => b.id === id ? { ...b, name } : b)
    }))
  }

  function deleteBank(id: string) {
    updateConfig((c) => {
      const banks = c.banks.filter((b) => b.id !== id)
      const selectedBankId = c.selectedBankId === id ? (banks[0]?.id ?? '') : c.selectedBankId
      return { ...c, banks, selectedBankId }
    })
    if (audio.playingTrackId) {
      const track = selectedBank?.tracks.find((t) => t.id === audio.playingTrackId)
      if (track) { breakPlaylistChain(); audio.stopAll(); setNowPlayingTrack(null) }
    }
  }

  async function addTracksByPaths(paths: string[]) {
    if (!paths.length || !config.selectedBankId) return

    const newTracks: Track[] = await Promise.all(
      paths.map(async (filePath) => {
        const meta = await window.electronAPI.getTrackMetadata(filePath)
        const id = makeId()
        // Pre-decode short clips so their first click is sample-accurate;
        // songs stream on demand.
        if (shouldDecode(meta)) audio.loadBuffer(id, filePath).catch(() => {})
        return {
          id,
          filePath,
          artist: meta.artist,
          title: meta.title,
          duration: meta.duration,
          inPoint: 0,
          outPoint: meta.duration
        }
      })
    )

    updateConfig((c) => ({
      ...c,
      banks: c.banks.map((b) =>
        b.id === c.selectedBankId ? { ...b, tracks: [...b.tracks, ...newTracks] } : b
      )
    }))
    warmClips(newTracks)
  }

  async function addTracks() {
    const paths = await window.electronAPI.openAudioFiles()
    await addTracksByPaths(paths)
  }

  // bankId defaults to the selected bank; the Library browser's drop onto a
  // sidebar bank row passes its own.
  function addLibraryTracksToBank(libTracks: LibraryTrack[], bankId: string = config.selectedBankId) {
    if (!bankId || libTracks.length === 0) return
    const newTracks: Track[] = libTracks.map((t) => {
      const id = makeId()
      if (shouldDecode(t)) audio.loadBuffer(id, t.filePath).catch(() => {})
      return {
        id,
        filePath: t.filePath,
        artist: t.artist,
        title: t.title,
        duration: t.duration,
        inPoint: 0,
        outPoint: t.duration
      }
    })
    updateConfig((c) => ({
      ...c,
      banks: c.banks.map((b) =>
        b.id === bankId ? { ...b, tracks: [...b.tracks, ...newTracks] } : b
      )
    }))
    warmClips(newTracks)
  }

  // Library-browser drags carry file paths only; resolve them back to the
  // indexed entries (which already have metadata, so no re-probe is needed).
  const libraryTrackByPath = useMemo(() => {
    const map = new Map<string, LibraryTrack>()
    for (const lib of libraries.libraries) for (const t of lib.tracks) map.set(t.filePath, t)
    return map
  }, [libraries.libraries])

  function addLibraryPathsToBank(paths: string[], bankId?: string) {
    const tracks = paths.map((p) => libraryTrackByPath.get(p)).filter((t): t is LibraryTrack => !!t)
    addLibraryTracksToBank(tracks, bankId)
  }

  // Library previews run on the monitor bus under a synthetic id so they can
  // never collide with a bank track's id (and never touch the main output).
  const LIBRARY_PREVIEW_PREFIX = 'library-preview:'
  const previewingLibraryPath = audio.monitorPlayingTrackId?.startsWith(LIBRARY_PREVIEW_PREFIX)
    ? audio.monitorPlayingTrackId.slice(LIBRARY_PREVIEW_PREFIX.length)
    : null

  function previewLibraryTrack(t: LibraryTrack) {
    if (monitorMatchesOutput) return
    if (previewingLibraryPath === t.filePath) {
      audio.stopMonitor()
      return
    }
    audio.playTrack(
      LIBRARY_PREVIEW_PREFIX + t.filePath,
      { inPoint: 0, outPoint: t.duration, filePath: t.filePath },
      { force: true, bus: 'monitor' }
    )
  }

  function addLibraryTracksToPlaylist(libTracks: LibraryTrack[]) {
    if (!config.selectedPlaylistId) return
    const newTracks: PlaylistTrack[] = libTracks.map((t) => {
      const id = makeId()
      if (shouldDecode(t)) audio.loadBuffer(id, t.filePath).catch(() => {})
      return {
        id,
        itemId: id,
        filePath: t.filePath,
        artist: t.artist,
        title: t.title,
        duration: t.duration,
        inPoint: 0,
        outPoint: t.duration
      }
    })
    updateConfig((c) => ({
      ...c,
      playlists: (c.playlists ?? []).map((p) =>
        p.id === c.selectedPlaylistId ? { ...p, tracks: [...p.tracks, ...newTracks] } : p
      )
    }))
    warmClips(newTracks)
  }

  // Always (re)starts playback of this track, bypassing the toggle-off shortcut —
  // used by the playlist transport, which should never silently no-op even if
  // engine state looks like this track is already playing (e.g. it stalled).
  // bus defaults to 'main' so playlist call sites (which never pass it) are
  // always unaffected by whether Monitor mode is currently armed.
  function playTrackForce(track: Track, bus: AudioBus = 'main') {
    // Re-check this track's file on every press — the same check Verify Tracks
    // runs — without delaying the play attempt. A vanished file flips the cell
    // to the missing styling right away instead of failing silently; a
    // restored one sheds a stale missing mark.
    window.electronAPI.checkFiles([track.filePath]).then(([exists]) => {
      if (!exists) {
        setMissingFileIds((prev) => prev.has(track.id) ? prev : new Set(prev).add(track.id))
        // A track whose file is gone never actually played, and the played
        // tint wins over the missing styling in TrackCell — undo the
        // optimistic played mark below so the missing state is visible.
        unmarkPlayed(track.id)
        decrementPlayCount(track.id)
      } else {
        setMissingFileIds((prev) => {
          if (!prev.has(track.id)) return prev
          const next = new Set(prev)
          next.delete(track.id)
          return next
        })
      }
    }).catch(() => {})
    // Every track streams from disk instantly when it has no decoded buffer.
    // Only short clips get a background decode kicked off here, so their
    // *next* play uses the sample-accurate buffer path — decoding full songs
    // costs ~22 MB of PCM per minute for no audible benefit.
    if (shouldDecode(track) && !audio.getBuffer(track.filePath)) {
      audio.loadBuffer(track.id, track.filePath).catch(() => {})
    } else if (track.duration === 0 && track.filePath) {
      reprobeTrackDuration(track).then((updated) => {
        if (updated && shouldDecode(updated) && !audio.getBuffer(updated.filePath)) {
          audio.loadBuffer(updated.id, updated.filePath).catch(() => {})
        }
      }).catch(() => {})
    }
    audio.playTrack(
      track.id,
      { inPoint: track.inPoint, outPoint: track.outPoint || track.duration, filePath: track.filePath, volume: track.volume },
      { force: true, bus }
    )
    // NowPlayingBar and the "played" tint both reflect main-bus/PA activity —
    // a monitor audition is a private cue and must never affect either.
    if (bus === 'main') {
      setNowPlayingTrack(track)
      markPlayed(track.id)
      incrementPlayCount(track.id)
    }
  }

  // Excludes tracks already played this event (see playedIds) and tracks whose
  // file is known missing, so Random never re-triggers something just heard
  // or silently no-ops on a broken file.
  function playRandomTrack(): boolean {
    if (!selectedBank) return false
    const candidates = selectedBank.tracks.filter((t) => !playedIds.has(t.id) && !missingFileIds.has(t.id))
    if (candidates.length === 0) return false
    const track = candidates[Math.floor(Math.random() * candidates.length)]
    lastAutoTrackIdRef.current = track.id
    playTrack(track)
    return true
  }

  // Auto mode only arms the status — it never plays anything itself. Once on,
  // the auto-advance effect below picks a random unplayed track whenever the
  // current one ends naturally (whatever started it), and turns the mode back
  // off once nothing unplayed is left or playback is hijacked/stopped.
  function toggleAutoMode() {
    setIsAutoMode((v) => {
      const next = !v
      if (next) {
        setIsReordering(false)
        setIsAddToPlaylistMode(false)
      }
      return next
    })
  }

  function playTrack(track: Track) {
    // A track cued on the monitor bus always toggles off from there when
    // clicked again — even after Monitor mode has been disarmed — rather
    // than starting a redundant main-bus play.
    if (audio.monitorPlayingTrackId === track.id) {
      audio.stopMonitor()
      return
    }
    if (audio.isMonitorMode) {
      playTrackForce(track, 'monitor')
      return
    }
    if (audio.playingTrackId === track.id) {
      breakPlaylistChain()
      setIsAutoMode(false)
      audio.stopAll()
      return
    }
    playTrackForce(track)
  }

  // Sync nowPlayingTrack when audio stops on its own (track ended)
  useEffect(() => {
    if (!audio.playingTrackId) {
      setNowPlayingTrack(null)
    }
  }, [audio.playingTrackId])

  function breakPlaylistChain() {
    setPlayingPlaylistId(null)
    setPlaylistIndex(-1)
  }

  // Move the visible selection past the track that was just stopped, so the
  // next Play continues the playlist instead of replaying the same track.
  function advancePastStoppedTrack() {
    if (playingPlaylistId === null) return
    const playlist = (config.playlists ?? []).find((p) => p.id === playingPlaylistId)
    if (!playlist || playlist.id !== config.selectedPlaylistId) return
    const next = playlistIndex + 1
    setSelectedTrackIndex(next < playlist.tracks.length ? next : 0)
  }

  function playPlaylistTrackAt(playlist: Playlist, index: number) {
    const t = playlist.tracks[index]
    if (!t) {
      // Ran past the end of the playlist — wrap the selection back to the top
      // so the next Play starts a fresh run-through.
      if (playlist.id === config.selectedPlaylistId) setSelectedTrackIndex(0)
      breakPlaylistChain()
      return
    }
    setPlayingPlaylistId(playlist.id)
    setPlaylistIndex(index)
    // Keep the visible selection in lockstep with playback as it advances.
    if (playlist.id === config.selectedPlaylistId) setSelectedTrackIndex(index)
    playTrackForce(t)
  }

  // Clicking a row only selects it (sets where the next Play press will start) —
  // it does not touch the audio engine.
  function selectPlaylistTrack(index: number) {
    setSelectedTrackIndex(index)
  }

  // Reset the selection when the visible playlist changes, so it doesn't silently
  // point at a row in a different playlist.
  useEffect(() => {
    setSelectedTrackIndex(-1)
  }, [config.selectedPlaylistId])

  // Auto-advance through a playing playlist when each track ends naturally;
  // break the chain if the single audio slot gets hijacked by something else.
  useEffect(() => {
    if (playingPlaylistId === null) return
    const playlist = (config.playlists ?? []).find((p) => p.id === playingPlaylistId)
    if (!playlist) { breakPlaylistChain(); return }
    const expected = playlist.tracks[playlistIndex]

    if (audio.playingTrackId === null) {
      if (suppressPlaylistAdvanceRef.current) {
        suppressPlaylistAdvanceRef.current = false
        return
      }
      playPlaylistTrackAt(playlist, playlistIndex + 1)
    } else if (!expected || audio.playingTrackId !== expected.id) {
      breakPlaylistChain()
    }
  }, [audio.playingTrackId])

  // Auto mode: same shape as the playlist auto-advance above — pick another
  // random unplayed track once the current one ends naturally, and bail out
  // (turning the mode off) if the single audio slot gets hijacked instead.
  useEffect(() => {
    if (!isAutoMode) return

    if (audio.playingTrackId === null) {
      if (!playRandomTrack()) setIsAutoMode(false)
    } else if (audio.playingTrackId !== lastAutoTrackIdRef.current) {
      setIsAutoMode(false)
    }
  }, [audio.playingTrackId])

  function stopAll() {
    advancePastStoppedTrack()
    breakPlaylistChain()
    setIsAutoMode(false)
    audio.stopImmediate()
    audio.stopMonitorImmediate()
  }

  function stopWithFade() {
    advancePastStoppedTrack()
    breakPlaylistChain()
    setIsAutoMode(false)
    audio.stopAll()
  }

  // No advancePastStoppedTrack/breakPlaylistChain here, unlike the stop
  // functions above — pausing leaves audio.playingTrackId set, so the
  // playlist auto-advance effect (which only reacts to it going null)
  // correctly leaves the playlist alone.
  function togglePause() {
    if (audio.isPaused) audio.resume()
    else audio.pause()
  }

  function saveEditedTrack(updated: Track) {
    updateConfig((c) => ({
      ...c,
      // Hotkeys are global (fire from any bank) — reassigning one here strips it
      // from whichever other track, in any bank, previously held it.
      banks: c.banks.map((b) => ({
        ...b,
        tracks: b.tracks.map((t) => {
          if (t.id === updated.id) return updated
          if (updated.hotkey && t.hotkey === updated.hotkey) return { ...t, hotkey: undefined }
          return t
        })
      }))
    }))
    if (updated.filePath && shouldDecode(updated) && !audio.getBuffer(updated.filePath)) {
      audio.loadBuffer(updated.id, updated.filePath).catch(() => {})
    }
    if (nowPlayingTrack?.id === updated.id) setNowPlayingTrack(updated)
  }

  // Which other track (in any bank) currently holds this hotkey — shown as a
  // warning in the editor, resolved by saveEditedTrack on save.
  function hotkeyOwner(hotkey: string): string | null {
    if (!editingTrack) return null
    const owner = config.banks
      .flatMap((b) => b.tracks)
      .find((t) => t.id !== editingTrack.id && t.hotkey === hotkey)
    return owner ? (owner.title || owner.filePath) : null
  }

  function reorderBanks(newBanks: Bank[]) {
    updateConfig((c) => ({ ...c, banks: newBanks }))
  }

  function reorderTracks(newTracks: Track[]) {
    if (!selectedBank) return
    const bankId = selectedBank.id
    updateConfig((c) => ({
      ...c,
      banks: c.banks.map((b) => b.id === bankId ? { ...b, tracks: newTracks } : b)
    }))
  }

  // "Filename" has no dedicated field on Track — derive a basename from filePath.
  function sortTracks(field: 'artist' | 'title' | 'filename') {
    if (!selectedBank) return
    const key = (t: Track) => field === 'filename' ? t.filePath.split(/[\\/]/).pop() ?? '' : t[field]
    reorderTracks([...selectedBank.tracks].sort((a, b) => key(a).localeCompare(key(b))))
  }

  // Dragging a track cell (reorder mode) onto a different bank in the sidebar
  // relocates it there, appended to the end — a no-op if dropped on its own bank.
  function moveTrackToBank(trackId: string, targetBankId: string) {
    updateConfig((c) => {
      const sourceBank = c.banks.find((b) => b.tracks.some((t) => t.id === trackId))
      if (!sourceBank || sourceBank.id === targetBankId) return c
      const track = sourceBank.tracks.find((t) => t.id === trackId)!
      return {
        ...c,
        banks: c.banks.map((b) => {
          if (b.id === sourceBank.id) return { ...b, tracks: b.tracks.filter((t) => t.id !== trackId) }
          if (b.id === targetBankId) return { ...b, tracks: [...b.tracks, track] }
          return b
        })
      }
    })
  }

  function removeTrack(id: string) {
    if (nowPlayingTrack?.id === id) {
      breakPlaylistChain()
      audio.stopImmediate()
      setNowPlayingTrack(null)
    }
    updateConfig((c) => ({
      ...c,
      banks: c.banks.map((b) => ({
        ...b,
        tracks: b.tracks.filter((t) => t.id !== id)
      }))
    }))
  }

  function selectPlaylist(id: string) {
    updateConfig((c) => ({ ...c, selectedPlaylistId: id }))
  }

  function addPlaylist(name: string) {
    const playlist: Playlist = { id: makeId(), name, tracks: [] }
    updateConfig((c) => ({
      ...c,
      playlists: [...(c.playlists ?? []), playlist],
      selectedPlaylistId: playlist.id
    }))
  }

  function renamePlaylist(id: string, name: string) {
    updateConfig((c) => ({
      ...c,
      playlists: (c.playlists ?? []).map((p) => p.id === id ? { ...p, name } : p)
    }))
  }

  function deletePlaylist(id: string) {
    if (playingPlaylistId === id) {
      breakPlaylistChain()
      audio.stopImmediate()
    }
    updateConfig((c) => {
      const playlists = (c.playlists ?? []).filter((p) => p.id !== id)
      const selectedPlaylistId = c.selectedPlaylistId === id ? (playlists[0]?.id ?? '') : c.selectedPlaylistId
      return { ...c, playlists, selectedPlaylistId }
    })
  }

  function reorderPlaylists(newPlaylists: Playlist[]) {
    updateConfig((c) => ({ ...c, playlists: newPlaylists }))
  }

  async function addTracksToPlaylist() {
    const paths = await window.electronAPI.openAudioFiles()
    if (!paths.length || !config.selectedPlaylistId) return

    const newTracks: PlaylistTrack[] = await Promise.all(
      paths.map(async (filePath) => {
        const meta = await window.electronAPI.getTrackMetadata(filePath)
        const id = makeId()
        if (shouldDecode(meta)) audio.loadBuffer(id, filePath).catch(() => {})
        return {
          id,
          itemId: id,
          filePath,
          artist: meta.artist,
          title: meta.title,
          duration: meta.duration,
          inPoint: 0,
          outPoint: meta.duration
        }
      })
    )

    updateConfig((c) => ({
      ...c,
      playlists: (c.playlists ?? []).map((p) =>
        p.id === c.selectedPlaylistId ? { ...p, tracks: [...p.tracks, ...newTracks] } : p
      )
    }))
    warmClips(newTracks)
  }

  function addTrackToPlaylist(track: Track) {
    if (!config.selectedPlaylistId) return
    const playlistTrack: PlaylistTrack = { ...track, itemId: makeId() }
    updateConfig((c) => ({
      ...c,
      playlists: (c.playlists ?? []).map((p) =>
        p.id === c.selectedPlaylistId ? { ...p, tracks: [...p.tracks, playlistTrack] } : p
      )
    }))
  }

  function addCurrentBankToPlaylist() {
    if (!config.selectedPlaylistId || !selectedBank || selectedBank.tracks.length === 0) return
    const newTracks: PlaylistTrack[] = selectedBank.tracks.map((t) => ({ ...t, itemId: makeId() }))
    updateConfig((c) => ({
      ...c,
      playlists: (c.playlists ?? []).map((p) =>
        p.id === c.selectedPlaylistId ? { ...p, tracks: [...p.tracks, ...newTracks] } : p
      )
    }))
    warmClips(newTracks)
  }

  function removePlaylistTrack(itemId: string) {
    if (!selectedPlaylist) return
    if (playingPlaylistId === selectedPlaylist.id) {
      breakPlaylistChain()
      audio.stopImmediate()
    }
    updateConfig((c) => ({
      ...c,
      playlists: (c.playlists ?? []).map((p) => ({
        ...p,
        tracks: p.tracks.filter((t) => t.itemId !== itemId)
      }))
    }))
  }

  function reorderPlaylistTracks(newTracks: PlaylistTrack[]) {
    if (!selectedPlaylist) return
    const playlistId = selectedPlaylist.id
    if (playingPlaylistId === playlistId) {
      breakPlaylistChain()
      audio.stopImmediate()
    }
    updateConfig((c) => ({
      ...c,
      playlists: (c.playlists ?? []).map((p) => p.id === playlistId ? { ...p, tracks: newTracks } : p)
    }))
  }

  function shufflePlaylistTracks(playlist: Playlist) {
    const shuffled = [...playlist.tracks]
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]
    }
    if (playingPlaylistId === playlist.id) {
      breakPlaylistChain()
      audio.stopImmediate()
    }
    if (playlist.id === config.selectedPlaylistId) setSelectedTrackIndex(-1)
    updateConfig((c) => ({
      ...c,
      playlists: (c.playlists ?? []).map((p) => p.id === playlist.id ? { ...p, tracks: shuffled } : p)
    }))
  }

  function trackLabel(t: { artist: string; title: string; filePath: string }): string {
    return t.title ? (t.artist ? `${t.artist} — ${t.title}` : t.title) : t.filePath
  }

  const AUTOSAVE_WARNING = 'The event set saves automatically, so this can\'t be undone.'

  function requestDeleteBank(id: string) {
    const bank = config.banks.find((b) => b.id === id)
    if (!bank) return
    // An empty bank loses nothing but its name — no confirmation needed.
    if (bank.tracks.length === 0) { deleteBank(id); return }
    setConfirmRequest({
      title: 'Delete Bank',
      message: `Delete "${bank.name}" and its ${bank.tracks.length} track${bank.tracks.length === 1 ? '' : 's'}? ${AUTOSAVE_WARNING}`,
      confirmLabel: 'Delete Bank',
      action: () => deleteBank(id)
    })
  }

  function requestRemoveTrack(id: string) {
    const track = config.banks.flatMap((b) => b.tracks).find((t) => t.id === id)
    if (!track) return
    setConfirmRequest({
      title: 'Delete Track',
      message: `Delete "${trackLabel(track)}" from this bank? ${AUTOSAVE_WARNING}`,
      confirmLabel: 'Delete Track',
      action: () => removeTrack(id)
    })
  }

  function requestDeletePlaylist(id: string) {
    const playlist = (config.playlists ?? []).find((p) => p.id === id)
    if (!playlist) return
    if (playlist.tracks.length === 0) { deletePlaylist(id); return }
    setConfirmRequest({
      title: 'Delete Playlist',
      message: `Delete "${playlist.name}" and its ${playlist.tracks.length} track${playlist.tracks.length === 1 ? '' : 's'}? ${AUTOSAVE_WARNING}`,
      confirmLabel: 'Delete Playlist',
      action: () => deletePlaylist(id)
    })
  }

  function requestRemovePlaylistTrack(itemId: string) {
    const track = selectedPlaylist?.tracks.find((t) => t.itemId === itemId)
    if (!track || !selectedPlaylist) return
    setConfirmRequest({
      title: 'Remove Track',
      message: `Remove "${trackLabel(track)}" from "${selectedPlaylist.name}"? ${AUTOSAVE_WARNING}`,
      confirmLabel: 'Remove',
      action: () => removePlaylistTrack(itemId)
    })
  }

  function requestRemoveLibrary(id: string) {
    const lib = libraries.libraries.find((l) => l.id === id)
    if (!lib) return
    setConfirmRequest({
      title: 'Remove Library',
      message: `Remove the library "${lib.name}"? Your audio files stay on disk, and tracks already added to banks or playlists are unaffected.`,
      confirmLabel: 'Remove Library',
      action: () => libraries.remove(id)
    })
  }

  const [resettingMetadata, setResettingMetadata] = useState(false)

  // Re-reads artist/title tags from disk for every track that has a file,
  // overwriting whatever's currently stored (manual edits included). Scoped
  // to banks only — playlists just reference the same track ids and pick up
  // the change on their own read (see setTrackDuration for the same pattern).
  async function resetAllTrackMetadataFromFiles() {
    setResettingMetadata(true)
    try {
      const tracks = config.banks.flatMap((b) => b.tracks).filter((t) => t.filePath)
      const results = new Map<string, { artist: string; title: string }>()
      const tasks = tracks.map((t) => async () => {
        const meta = await window.electronAPI.getTrackMetadata(t.filePath)
        results.set(t.id, { artist: meta.artist, title: meta.title })
      })
      await runWithConcurrency(tasks, 6)
      updateConfig((c) => ({
        ...c,
        banks: c.banks.map((b) => ({
          ...b,
          tracks: b.tracks.map((t) => {
            const meta = results.get(t.id)
            return meta ? { ...t, artist: meta.artist, title: meta.title } : t
          })
        }))
      }))
    } finally {
      setResettingMetadata(false)
    }
  }

  function requestResetAllTrackMetadata() {
    const count = config.banks.reduce((n, b) => n + b.tracks.filter((t) => t.filePath).length, 0)
    if (count === 0) return
    setConfirmRequest({
      title: 'Reset Artist & Title From Files',
      message: `Re-read artist and title from each file's metadata for all ${count} track${count === 1 ? '' : 's'} across all banks, overwriting any manual edits? ${AUTOSAVE_WARNING}`,
      confirmLabel: 'Reset Metadata',
      action: () => { resetAllTrackMetadataFromFiles() }
    })
  }

  function toggleAddToPlaylistMode() {
    setIsAddToPlaylistMode((v) => {
      const next = !v
      if (next) {
        setIsReordering(false)
        setIsAutoMode(false)
      }
      return next
    })
  }

  function playlistPlay(playlist: Playlist) {
    if (playingPlaylistId === playlist.id && playlistIndex >= 0) {
      // (Re)start the current position. Using the force-play path means this also
      // self-heals a stalled/stuck track instead of silently no-op'ing.
      playPlaylistTrackAt(playlist, playlistIndex)
    } else {
      // Start from the selected row (if one was clicked), else from the top.
      const startIndex = selectedTrackIndex >= 0 && selectedTrackIndex < playlist.tracks.length
        ? selectedTrackIndex
        : 0
      playPlaylistTrackAt(playlist, startIndex)
    }
  }

  function playlistPause(playlist: Playlist) {
    if (playingPlaylistId !== playlist.id) return
    suppressPlaylistAdvanceRef.current = true
    audio.stopImmediate()
  }

  function playlistSkip(playlist: Playlist) {
    if (playingPlaylistId !== playlist.id) return
    playPlaylistTrackAt(playlist, playlistIndex + 1)
  }

  const getMainAnalysers = useCallback(() => audio.getBusAnalysers('main'), [audio.getBusAnalysers])

  const handleVolumeChange = useCallback((v: number) => {
    audio.setMasterVolume(v)
    updateConfig((c) => ({ ...c, masterVolume: v }))
  }, [audio, updateConfig])

  // The editor needs a full decode for its waveform regardless of length, but
  // only short clips belong in the LRU playback cache — a full song's PCM
  // would evict the warmed clip buffers. Long (or unknown-length) files get a
  // transient decode instead.
  function loadEditorBuffer(id: string, filePath: string, range: DecodeRange) {
    if (typeof range.duration === 'number') {
      return shouldDecode({ duration: range.duration, inPoint: range.inPoint, outPoint: range.outPoint })
        ? audio.loadBuffer(id, filePath)
        : audio.decodeTransient(filePath)
    }

    const decoded = audio.decodeTransient(filePath)
    decoded.catch(() => {})
    return (async () => {
      let resolvedDuration: number
      try {
        resolvedDuration = await range.duration
      } catch (error) {
        throw error
      }
      return shouldDecode({ duration: resolvedDuration, inPoint: range.inPoint, outPoint: range.outPoint })
        ? audio.loadBuffer(id, filePath)
        : decoded
    })()
  }

  // Warm the decoded cache for the selected bank's *short clips* in the
  // background. Full songs are never pre-decoded — they stream on demand —
  // so startup and bank switches are instant regardless of bank size, and
  // RAM stays bounded (a full event set decoded up front was measured to
  // swamp a 16GB machine).
  //
  // Capped concurrency: a track the user actually clicks is loaded on-demand
  // via audio.loadBuffer directly (see playTrackForce), which either reuses
  // an already-in-flight decode or — if this queue hasn't reached that track
  // yet — starts immediately outside the queue. Keeping the queue's own
  // concurrency low is what leaves room for that to jump ahead.
  const PRELOAD_CONCURRENCY = 3

  // Persist a re-probed duration everywhere the track appears (banks and
  // playlists share ids for copied tracks); outPoint 0 means "unset", so it
  // gets the real end too.
  function setTrackDuration(id: string, duration: number) {
    updateConfig((c) => ({
      ...c,
      banks: c.banks.map((b) => ({
        ...b,
        tracks: b.tracks.map((t) => t.id === id ? { ...t, duration, outPoint: t.outPoint || duration } : t)
      })),
      playlists: (c.playlists ?? []).map((p) => ({
        ...p,
        tracks: p.tracks.map((t) => t.id === id ? { ...t, duration, outPoint: t.outPoint || duration } : t)
      }))
    }))
  }

  async function reprobeTrackDuration<T extends Track>(track: T): Promise<T | null> {
    if (!track.filePath || track.duration !== 0) return track
    const meta = await window.electronAPI.getTrackMetadata(track.filePath)
    if (meta.duration <= 0) return null
    setTrackDuration(track.id, meta.duration)
    return { ...track, duration: meta.duration, outPoint: track.outPoint || meta.duration }
  }

  // Tracks persisted with duration 0 (SSP imports without timing info, failed
  // metadata reads) are re-probed first and the result persisted — without
  // this they'd be permanently misclassified as songs and never decode, even
  // when they're really 3-second stingers.
  function warmClips(tracks: Track[]) {
    const tasks = tracks
      .filter((t) => t.filePath && (shouldDecode(t) || t.duration === 0))
      .map((t) => async () => {
        const track = await reprobeTrackDuration(t)
        if (track && shouldDecode(track) && !audio.getBuffer(track.filePath)) {
          await audio.loadBuffer(track.id, track.filePath)
        }
      })
    runWithConcurrency(tasks, PRELOAD_CONCURRENCY)
  }

  useEffect(() => {
    // Config hasn't loaded yet, so selectedBank is still the DEFAULT_CONFIG
    // placeholder (null) — wait rather than treating that as "nothing to load".
    if (!loaded || !selectedBank) return
    warmClips(selectedBank.tracks)
  }, [loaded, config.selectedBankId])

  // Same short-clip warm-up when the selected playlist switches
  useEffect(() => {
    if (!selectedPlaylist) return
    warmClips(selectedPlaylist.tracks)
  }, [config.selectedPlaylistId])

  // Keyboard shortcuts: per-track hotkeys (scoped to the selected bank) plus a
  // fixed set of global transport keys. Disabled while a modal is open or while
  // typing in a text field so hotkeys never hijack normal text entry.
  //
  // The listener is attached once; latestKeyHandlerRef is reassigned every render
  // so it always closes over current state without re-subscribing on every keystroke
  // or playback change (which would otherwise mean a stale playingTrackId/playlistIndex).
  const latestKeyHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {})

  latestKeyHandlerRef.current = function onKeyDown(e: KeyboardEvent) {
    function isTypingTarget(target: EventTarget | null): boolean {
      if (!(target instanceof HTMLElement)) return false
      if (target.tagName === 'TEXTAREA' || target.isContentEditable) return true
      if (target.tagName !== 'INPUT') return false
      // Click-style inputs (the volume slider, checkboxes…) keep focus after
      // use but never take typed text — shortcuts must keep working there.
      // Unknown types stay "typing" so a future text-like input fails safe.
      const NON_TYPING_TYPES = ['range', 'checkbox', 'radio', 'button', 'submit', 'reset', 'color', 'file']
      return !NON_TYPING_TYPES.includes((target as HTMLInputElement).type)
    }

    if (e.repeat || isTypingTarget(e.target) || editingTrack || settingsOpen || confirmRequest) return

    if (shortcutsOpen) {
      if (e.key === 'Escape') { e.preventDefault(); setShortcutsOpen(false) }
      return
    }
    if (changelogOpen) {
      if (e.key === 'Escape') { e.preventDefault(); setChangelogOpen(false) }
      return
    }
    if (e.key === '?') {
      e.preventDefault()
      setShortcutsOpen(true)
      return
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      if (escapeAction === 'pause') togglePause()
      else stopAll()
      return
    }
    if (e.code === 'Space') {
      e.preventDefault()
      if (spacebarAction === 'pause') togglePause()
      else stopWithFade()
      return
    }
    if (e.key === 'ArrowRight') {
      if (!selectedPlaylist || playingPlaylistId !== selectedPlaylist.id) return
      e.preventDefault()
      playlistSkip(selectedPlaylist)
      return
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'm') {
      e.preventDefault()
      if (!monitorMatchesOutput) audio.setMonitorMode(!audio.isMonitorMode)
      return
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
      e.preventDefault()
      searchRef.current?.focus()
      return
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'l') {
      e.preventDefault()
      setShowLibraryPanel((v) => !v)
      return
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'r') {
      e.preventDefault()
      playRandomTrack()
      return
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 't') {
      e.preventDefault()
      audio.setTalk(!audio.isTalking)
      return
    }
    if (e.key === 'F11') {
      e.preventDefault()
      window.electronAPI.window.toggleFullscreen()
      return
    }

    const key = normalizeHotkeyEvent(e)
    if (!key) return
    // Hotkeys are global — search every bank, not just the one currently displayed.
    const track = config.banks.flatMap((b) => b.tracks).find((t) => t.hotkey === key)
    if (!track) return
    e.preventDefault()
    // Reorder/add-to-playlist modes only affect clicks on the visible grid, so they
    // only intercept a hotkey when it belongs to a track in that same visible bank.
    const inSelectedBank = !!selectedBank?.tracks.some((t) => t.id === track.id)
    if (inSelectedBank && isReordering) return
    if (inSelectedBank && isAddToPlaylistMode) addTrackToPlaylist(track)
    else playTrack(track)
  }

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      latestKeyHandlerRef.current(e)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  // OSC, Companion, and the web remote all enter through the same command
  // stream. Commands must always resolve against the currently loaded banks
  // and playback state, but config/playedIds/missingFileIds change on nearly
  // every user action — routing through a ref (same pattern as the keydown
  // handler above) means that stays fresh without tearing down and
  // re-registering the Electron IPC listener on every one of those changes.
  const latestCommandHandlerRef = useRef<(command: NetworkCommand) => void>(() => {})

  latestCommandHandlerRef.current = function onNetworkCommand(command) {
    if (command.type === 'stop') stopAll()
    else if (command.type === 'fade') stopWithFade()
    else if (command.type === 'random') playRandomTrack()
    else if (command.type === 'volume') handleVolumeChange(Math.max(0, Math.min(1, command.value)))
    else if (command.type === 'selectBank') {
      const bank = typeof command.bank === 'number'
        ? config.banks[Math.max(0, Math.floor(command.bank) - 1)]
        : config.banks.find((candidate) => candidate.id === command.bank || candidate.name === command.bank)
      if (bank) selectBank(bank.id)
    } else if (command.type === 'play') {
      const track = config.banks.flatMap((bank) => bank.tracks).find((candidate) => candidate.id === command.trackId)
      if (track) {
        // Mirror playTrack()'s toggle so tapping the currently-playing track's
        // remote button stops it instead of restarting it — but skip
        // playTrack()'s Monitor Mode branch, which is a local audition concept
        // that shouldn't apply to a networked command controlling the main bus.
        if (audio.playingTrackId === track.id) {
          breakPlaylistChain()
          audio.stopAll()
        } else {
          playTrackForce(track)
        }
      }
    } else if (command.type === 'monitorPlay') {
      const track = config.banks.flatMap((bank) => bank.tracks).find((candidate) => candidate.id === command.trackId)
      if (track) {
        if (audio.monitorPlayingTrackId === track.id) audio.stopMonitor()
        else playTrackForce(track, 'monitor')
      }
    } else if (command.type === 'monitorStop') {
      // Immediate, matching /stadium-sound/stop → stopAll()'s use of
      // stopImmediate() below and the documented "stop immediately" behavior
      // — unlike the toggle-off above, this is an explicit stop command, not
      // a re-click of the same track.
      audio.stopMonitorImmediate()
    } else if (command.type === 'selectPlaylist') {
      const playlists = config.playlists ?? []
      const playlist = typeof command.playlist === 'number'
        ? playlists[Math.max(0, Math.floor(command.playlist) - 1)]
        : playlists.find((candidate) => candidate.id === command.playlist || candidate.name === command.playlist)
      if (playlist) selectPlaylist(playlist.id)
    } else if (command.type === 'playlistPlay') {
      if (selectedPlaylist) playlistPlay(selectedPlaylist)
    } else if (command.type === 'playlistStop') {
      if (selectedPlaylist) playlistPause(selectedPlaylist)
    } else if (command.type === 'playlistSkip') {
      if (selectedPlaylist) playlistSkip(selectedPlaylist)
    } else if (command.type === 'playlistShuffle') {
      if (selectedPlaylist) shufflePlaylistTracks(selectedPlaylist)
    }
  }

  useEffect(() => window.electronAPI.network.onCommand((command) => latestCommandHandlerRef.current(command)), [])

  // Ticks once a second, only while a bus is actually audible (playing and
  // not paused), to push the live countdown — deliberately NOT React state:
  // bumping state here would re-render all of App, remap the whole
  // banks/playlists catalog, and force a full state rebroadcast (OSC +
  // WebSocket) every second purely to move a number. publishRemaining is a
  // separate, lightweight IPC call that only updates the timing fields —
  // see its doc comment in networkControl.ts.
  useEffect(() => {
    if (!networkControl.enabled) return
    const mainActive = !!audio.playingTrackId && !audio.isPaused
    const monitorActive = !!audio.monitorPlayingTrackId && !audio.isMonitorPaused
    if (!mainActive && !monitorActive) return
    const id = setInterval(() => {
      window.electronAPI.network.publishRemaining({
        remainingSeconds: remainingSecondsFor(audio.audioCtx, audio.playStartCtxTime, audio.pauseCtxTime, audio.durationSeconds, audio.isPaused),
        durationSeconds: audio.durationSeconds,
        monitorRemainingSeconds: remainingSecondsFor(audio.monitorAudioCtx, audio.monitorPlayStartCtxTime, audio.monitorPauseCtxTime, audio.monitorDurationSeconds, audio.isMonitorPaused),
        monitorDurationSeconds: audio.monitorDurationSeconds
      })
    }, 1000)
    return () => clearInterval(id)
  }, [
    networkControl.enabled, audio.playingTrackId, audio.monitorPlayingTrackId, audio.isPaused, audio.isMonitorPaused,
    audio.playStartCtxTime, audio.pauseCtxTime, audio.durationSeconds,
    audio.monitorPlayStartCtxTime, audio.monitorPauseCtxTime, audio.monitorDurationSeconds
  ])

  useEffect(() => {
    if (!loaded || !networkControl.enabled) return
    window.electronAPI.network.publishState({
      banks: config.banks.map((bank) => ({
        id: bank.id,
        name: bank.name,
        tracks: bank.tracks.map(({ id, title, artist, colorLabel, playerNumber, playerFirstName, playerLastName }) =>
          ({ id, title, artist, colorLabel, playerNumber, playerFirstName, playerLastName }))
      })),
      selectedBankId: config.selectedBankId,
      playingTrackId: audio.playingTrackId,
      remainingSeconds: remainingSecondsFor(audio.audioCtx, audio.playStartCtxTime, audio.pauseCtxTime, audio.durationSeconds, audio.isPaused),
      durationSeconds: audio.durationSeconds,
      masterVolume: config.masterVolume,
      playlists: (config.playlists ?? []).map((playlist) => ({
        id: playlist.id,
        name: playlist.name,
        tracks: playlist.tracks.map(({ itemId, title, artist }) => ({ id: itemId, title, artist }))
      })),
      selectedPlaylistId: config.selectedPlaylistId ?? '',
      playingPlaylistId,
      playlistIndex,
      monitorPlayingTrackId: audio.monitorPlayingTrackId,
      monitorRemainingSeconds: remainingSecondsFor(audio.monitorAudioCtx, audio.monitorPlayStartCtxTime, audio.monitorPauseCtxTime, audio.monitorDurationSeconds, audio.isMonitorPaused),
      monitorDurationSeconds: audio.monitorDurationSeconds
    })
  }, [
    loaded, networkControl.enabled, config.banks, config.selectedBankId, config.masterVolume,
    audio.playingTrackId, audio.monitorPlayingTrackId, audio.isPaused, audio.isMonitorPaused,
    audio.playStartCtxTime, audio.durationSeconds, audio.monitorPlayStartCtxTime, audio.monitorDurationSeconds,
    config.playlists, config.selectedPlaylistId, playingPlaylistId, playlistIndex
  ])

  // Only the (fast) config read gates first paint — audio is never a startup
  // blocker: songs stream on demand and short clips warm in the background.
  if (!loaded) {
    return (
      <div style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        flex: 1,
        color: '#94a3b8',
        fontSize: 14
      }}>
        Loading…
      </div>
    )
  }

  return (
    <>
      <Toolbar
        currentFilePath={currentFilePath}
        masterVolume={config.masterVolume}
        isMonitorMode={audio.isMonitorMode}
        monitorDisabled={monitorMatchesOutput}
        audioDeviceUnmatched={audioDeviceUnmatched}
        showPlaylistPanel={showPlaylistPanel}
        showLibraryPanel={showLibraryPanel}
        onToggleLibraryPanel={() => setShowLibraryPanel((v) => !v)}
        isFullscreen={isFullscreen}
        banks={config.banks}
        libraries={libraries.libraries}
        searchRef={searchRef}
        onVolumeChange={handleVolumeChange}
        onStopAll={stopAll}
        onToggleMonitor={() => audio.setMonitorMode(!audio.isMonitorMode)}
        onToggleFullscreen={() => window.electronAPI.window.toggleFullscreen()}
        onTogglePlaylistPanel={() => setShowPlaylistPanel((v) => {
          const next = !v
          if (!next) setIsAddToPlaylistMode(false)
          return next
        })}
        onOpenSettings={() => setSettingsOpen(true)}
        showPlayedIndicator={showPlayedIndicator}
        onResetPlayed={resetPlayed}
        onVerifyTracks={verifyTracks}
        onOpenLoudnessReport={() => setLoudnessReportOpen(true)}
        enablePlayCounts={enablePlayCounts}
        onOpenPlayCountReport={() => setPlayCountReportOpen(true)}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        onOpenFeedback={() => setFeedbackOpen(true)}
        onOpenLibraries={() => setLibraryManagerOpen(true)}
        onSelectSearchResult={jumpToSearchResult}
        onAddLibraryTrack={(t) => addLibraryTracksToBank([t])}
      />

      <div style={{ display: 'flex', flex: 1, overflow: 'hidden' }}>
        {!colorFilter && (
          <Sidebar
            banks={config.banks}
            selectedBankId={config.selectedBankId}
            monitorPlayingBankId={monitorPlayingBankId}
            mainPlayingBankId={mainPlayingBankId}
            isReordering={isReordering}
            missingFileIds={missingFileIds}
            onSelectBank={selectBank}
            onAddBank={addBank}
            onRenameBank={renameBank}
            onDeleteBank={requestDeleteBank}
            onReorderBanks={reorderBanks}
            onDropTrackOnBank={moveTrackToBank}
            onDropLibraryPathsOnBank={addLibraryPathsToBank}
            onExportBank={exportBank}
          />
        )}

        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          {/* Bank header with Add Tracks button */}
          {selectedBank && (
            <div style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '8px 16px',
              background: '#0f172a',
              borderBottom: '1px solid #1e293b',
              flexShrink: 0
            }}>
              <span style={{ fontSize: 14, fontWeight: 600, color: '#f1f5f9' }}>{colorFilter ? 'All Banks' : selectedBank.name}</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 12, color: '#64748b' }}>
                  {colorFilter
                    ? `${displayedTracks.length} of ${totalTracksAllBanks} tracks, all banks`
                    : `${selectedBank.tracks.length} tracks`}
                </span>
                {enableColorLabels && (
                <div style={{ position: 'relative' }}>
                  <button
                    onClick={() => setColorFilterOpen((v) => !v)}
                    disabled={isReordering || isAutoMode}
                    title="Filter by color"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 5,
                      padding: '5px 10px',
                      background: colorFilterOpen ? '#1e3a5f' : '#1e293b',
                      border: `1px solid ${colorFilterOpen ? '#3b82f6' : '#334155'}`,
                      borderRadius: 4,
                      color: (isReordering || isAutoMode) ? '#475569' : (colorFilterOpen ? '#93c5fd' : '#94a3b8'),
                      fontSize: 12,
                      cursor: (isReordering || isAutoMode) ? 'default' : 'pointer'
                    }}
                  >
                    <span style={{
                      width: 10,
                      height: 10,
                      borderRadius: '50%',
                      background: colorFilter || 'transparent',
                      border: colorFilter ? 'none' : '1.5px solid currentColor',
                      flexShrink: 0
                    }} />
                    {colorFilter ? getColorLabelName(colorFilter, colorLabelNames) : 'Color'}
                  </button>
                  {colorFilterOpen && (
                    <>
                      <div
                        onClick={() => setColorFilterOpen(false)}
                        style={{ position: 'fixed', inset: 0, zIndex: 10 }}
                      />
                      <div style={{
                        position: 'absolute',
                        top: '100%',
                        left: 0,
                        marginTop: 4,
                        zIndex: 11,
                        background: '#1e293b',
                        border: '1px solid #334155',
                        borderRadius: 4,
                        boxShadow: '0 4px 12px rgba(0,0,0,0.4)',
                        display: 'flex',
                        flexDirection: 'column',
                        minWidth: 170,
                        overflow: 'hidden'
                      }}>
                        <button
                          onClick={() => { setColorFilter(null); setColorFilterOpen(false) }}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 8,
                            padding: '7px 12px',
                            background: !colorFilter ? '#1e3a5f' : 'transparent',
                            border: 'none',
                            textAlign: 'left',
                            color: !colorFilter ? '#93c5fd' : '#e2e8f0',
                            fontSize: 12,
                            fontWeight: !colorFilter ? 600 : 400,
                            cursor: 'pointer'
                          }}
                        >
                          <span style={{ width: 12, height: 12, borderRadius: '50%', border: '1px solid #475569', flexShrink: 0 }} />
                          All Colors
                        </button>
                        {TRACK_COLORS.map((color) => (
                          <button
                            key={color}
                            onClick={() => { setColorFilter(color); setColorFilterOpen(false) }}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 8,
                              padding: '7px 12px',
                              background: colorFilter === color ? '#1e3a5f' : 'transparent',
                              border: 'none',
                              borderTop: '1px solid #334155',
                              textAlign: 'left',
                              color: colorFilter === color ? '#93c5fd' : '#e2e8f0',
                              fontSize: 12,
                              fontWeight: colorFilter === color ? 600 : 400,
                              cursor: 'pointer'
                            }}
                          >
                            <span style={{ width: 12, height: 12, borderRadius: '50%', background: color, flexShrink: 0 }} />
                            {getColorLabelName(color, colorLabelNames)}
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </div>
                )}
                <button
                  onClick={playRandomTrack}
                  disabled={!hasUnplayedTracks || isAutoMode}
                  title={hasUnplayedTracks ? 'Play a random track that hasn\'t played yet (Ctrl/Cmd+R)' : 'All tracks in this bank have played'}
                  style={{
                    padding: '5px 12px',
                    background: '#1e293b',
                    border: '1px solid #334155',
                    borderRadius: 4,
                    color: (hasUnplayedTracks && !isAutoMode) ? '#94a3b8' : '#475569',
                    fontSize: 12,
                    cursor: (hasUnplayedTracks && !isAutoMode) ? 'pointer' : 'default'
                  }}
                >
                  ▶ Random
                </button>
                <button
                  onClick={toggleAutoMode}
                  disabled={!isAutoMode && !hasUnplayedTracks}
                  title={isAutoMode ? 'Stop auto-playing random tracks' : 'Automatically play random unplayed tracks one after another'}
                  style={{
                    padding: '5px 12px',
                    background: isAutoMode ? '#15803d' : '#1e293b',
                    border: `1px solid ${isAutoMode ? '#22c55e' : '#334155'}`,
                    borderRadius: 4,
                    color: isAutoMode ? '#dcfce7' : (hasUnplayedTracks ? '#94a3b8' : '#475569'),
                    fontSize: 12,
                    fontWeight: isAutoMode ? 600 : 400,
                    cursor: (isAutoMode || hasUnplayedTracks) ? 'pointer' : 'default'
                  }}
                >
                  {isAutoMode ? '● Auto' : '⟳ Auto'}
                </button>
                <button
                  onClick={() => setIsReordering((v) => {
                    const next = !v
                    if (next) {
                      setIsAddToPlaylistMode(false)
                      setIsAutoMode(false)
                    }
                    return next
                  })}
                  disabled={isAutoMode || (!isReordering && !!colorFilter)}
                  title={colorFilter && !isReordering ? 'Clear the color filter to reorder tracks' : undefined}
                  style={{
                    padding: '5px 12px',
                    background: isReordering ? '#1e3a5f' : '#1e293b',
                    border: `1px solid ${isReordering ? '#3b82f6' : '#334155'}`,
                    borderRadius: 4,
                    color: isReordering ? '#93c5fd' : colorFilter ? '#475569' : '#94a3b8',
                    fontSize: 12,
                    fontWeight: isReordering ? 600 : 400,
                    cursor: !isReordering && colorFilter ? 'default' : 'pointer'
                  }}
                >
                  {isReordering ? '✓ Done Reordering' : '⇅ Reorder'}
                </button>
                {isReordering && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    <span style={{ fontSize: 11, color: '#64748b' }}>Sort:</span>
                    {(['artist', 'title', 'filename'] as const).map((field) => (
                      <button
                        key={field}
                        onClick={() => sortTracks(field)}
                        title={`Sort tracks in this bank by ${field}`}
                        style={{
                          padding: '5px 12px',
                          background: '#1e293b',
                          border: '1px solid #334155',
                          borderRadius: 4,
                          color: '#94a3b8',
                          fontSize: 12,
                          cursor: 'pointer',
                          textTransform: 'capitalize'
                        }}
                      >
                        {field}
                      </button>
                    ))}
                  </div>
                )}
                <div style={{ position: 'relative' }}>
                  <button
                    onClick={() => setAddMenuOpen((v) => !v)}
                    disabled={isAutoMode}
                    title="Add tracks"
                    style={{
                      padding: '5px 12px',
                      background: addMenuOpen ? '#1e3a5f' : '#1e293b',
                      border: `1px solid ${addMenuOpen ? '#3b82f6' : '#334155'}`,
                      borderRadius: 4,
                      color: isAutoMode ? '#475569' : (addMenuOpen ? '#93c5fd' : '#94a3b8'),
                      fontSize: 12,
                      cursor: isAutoMode ? 'default' : 'pointer'
                    }}
                  >
                    +
                  </button>
                  {addMenuOpen && (
                    <>
                      <div
                        onClick={() => setAddMenuOpen(false)}
                        style={{ position: 'fixed', inset: 0, zIndex: 10 }}
                      />
                      <div style={{
                        position: 'absolute',
                        top: '100%',
                        right: 0,
                        marginTop: 4,
                        zIndex: 11,
                        background: '#1e293b',
                        border: '1px solid #334155',
                        borderRadius: 4,
                        boxShadow: '0 4px 12px rgba(0,0,0,0.4)',
                        display: 'flex',
                        flexDirection: 'column',
                        minWidth: 160,
                        overflow: 'hidden'
                      }}>
                        <button
                          onClick={() => { addTracks(); setAddMenuOpen(false) }}
                          style={{
                            padding: '8px 12px',
                            background: 'transparent',
                            border: 'none',
                            textAlign: 'left',
                            color: '#e2e8f0',
                            fontSize: 12,
                            cursor: 'pointer'
                          }}
                        >
                          🗋 Select File
                        </button>
                        <button
                          onClick={() => { setAddFromLibraryTarget('bank'); setAddMenuOpen(false) }}
                          style={{
                            padding: '8px 12px',
                            background: 'transparent',
                            border: 'none',
                            borderTop: '1px solid #334155',
                            textAlign: 'left',
                            color: '#e2e8f0',
                            fontSize: 12,
                            cursor: 'pointer'
                          }}
                        >
                          🗀 From Library
                        </button>
                      </div>
                    </>
                  )}
                </div>
              </div>
            </div>
          )}

          {selectedBank && isAddToPlaylistMode && (
            <div style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              padding: '6px 16px',
              background: '#1e3a5f',
              borderBottom: '1px solid #3b82f6',
              flexShrink: 0
            }}>
              <span style={{ fontSize: 12, fontWeight: 600, color: '#93c5fd' }}>
                Adding to “{selectedPlaylist?.name ?? 'playlist'}” — click a button to add it
              </span>
              <button
                onClick={() => setIsAddToPlaylistMode(false)}
                style={{
                  padding: '4px 12px',
                  background: '#3b82f6',
                  border: '1px solid #3b82f6',
                  borderRadius: 4,
                  color: '#f8fafc',
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: 'pointer'
                }}
              >
                ✓ Done
              </button>
            </div>
          )}

          {selectedBank && isAutoMode && (
            <div style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              padding: '6px 16px',
              background: '#14532d',
              borderBottom: '1px solid #22c55e',
              flexShrink: 0
            }}>
              <span style={{ fontSize: 12, fontWeight: 600, color: '#dcfce7' }}>
                ● Auto — playing random unplayed tracks from “{selectedBank.name}”
              </span>
              <button
                onClick={() => setIsAutoMode(false)}
                style={{
                  padding: '4px 12px',
                  background: '#22c55e',
                  border: '1px solid #22c55e',
                  borderRadius: 4,
                  color: '#052e16',
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: 'pointer'
                }}
              >
                ✓ Done
              </button>
            </div>
          )}

          {selectedBank ? (
            <TrackGrid
              tracks={displayedTracks}
              playingTrackId={audio.playingTrackId}
              monitorPlayingTrackId={audio.monitorPlayingTrackId}
              playStartWallTime={audio.playStartWallTime}
              isPaused={audio.isPaused}
              playedIds={showPlayedIndicator ? playedIds : EMPTY_PLAYED_IDS}
              missingFileIds={missingFileIds}
              loadingIds={audio.loadingIds}
              isMonitorMode={audio.isMonitorMode}
              isReordering={isReordering}
              isAddToPlaylistMode={isAddToPlaylistMode}
              isAutoMode={isAutoMode}
              showTrackTooltips={showTrackTooltips}
              showPlayCounts={enablePlayCounts}
              highlightedTrackId={highlightedTrackId}
              trackBankNames={displayedTrackBankNames}
              isColorFiltered={!!colorFilter}
              colorLabelNames={colorLabelNames}
              onPlayTrack={playTrack}
              onEditTrack={setEditingTrack}
              onDeleteTrack={(track) => requestRemoveTrack(track.id)}
              onAddTracks={addTracks}
              onAddFromLibrary={() => setAddFromLibraryTarget('bank')}
              onDropFiles={addTracksByPaths}
              onDropLibraryPaths={(paths) => addLibraryPathsToBank(paths)}
              onReorder={reorderTracks}
              onAddToPlaylist={addTrackToPlaylist}
            />
          ) : (
            <div style={{
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 12,
              color: '#475569'
            }}>
              <div style={{ fontSize: 14 }}>No bank selected</div>
              <div style={{ fontSize: 12, color: '#334155' }}>Add a bank using the sidebar to get started</div>
            </div>
          )}
        </div>

        {showMeters && <LevelMeters getAnalysers={getMainAnalysers} />}

        {showLibraryPanel && (
          <LibraryBrowser
            width={libraryPanelWidth}
            onWidthChange={setLibraryPanelWidth}
            libraries={libraries.libraries}
            scanProgress={libraries.scanProgress}
            banks={config.banks}
            currentBankName={selectedBank?.name ?? null}
            currentPlaylistName={showPlaylistPanel ? (selectedPlaylist?.name ?? null) : null}
            previewingPath={previewingLibraryPath}
            canPreview={!monitorMatchesOutput}
            onPreview={previewLibraryTrack}
            onAddToBank={(tracks) => addLibraryTracksToBank(tracks)}
            onAddToPlaylist={addLibraryTracksToPlaylist}
            onManageLibraries={() => setLibraryManagerOpen(true)}
            onClose={() => setShowLibraryPanel(false)}
          />
        )}

        {showPlaylistPanel && (
          <PlaylistPanel
            width={playlistPanelWidth}
            onWidthChange={setPlaylistPanelWidth}
            playlists={config.playlists ?? []}
            selectedPlaylistId={config.selectedPlaylistId ?? ''}
            isAddToPlaylistMode={isAddToPlaylistMode}
            playingPlaylistId={playingPlaylistId}
            playlistIndex={playlistIndex}
            isTrackPlaying={!!audio.playingTrackId}
            onSelectPlaylist={selectPlaylist}
            onAddPlaylist={addPlaylist}
            onRenamePlaylist={renamePlaylist}
            onDeletePlaylist={requestDeletePlaylist}
            onReorderPlaylists={reorderPlaylists}
            onToggleAddMode={toggleAddToPlaylistMode}
            onAddTracksFromFile={addTracksToPlaylist}
            onAddFromLibrary={() => setAddFromLibraryTarget('playlist')}
            onAddCurrentBank={addCurrentBankToPlaylist}
            currentBankName={selectedBank?.name ?? null}
            onRemoveTrack={requestRemovePlaylistTrack}
            onReorderTracks={reorderPlaylistTracks}
            selectedTrackIndex={selectedTrackIndex}
            onSelectRow={selectPlaylistTrack}
            onPlaylistPlay={() => selectedPlaylist && playlistPlay(selectedPlaylist)}
            onPlaylistPause={() => selectedPlaylist && playlistPause(selectedPlaylist)}
            onPlaylistSkip={() => selectedPlaylist && playlistSkip(selectedPlaylist)}
            onPlaylistShuffle={() => selectedPlaylist && shufflePlaylistTracks(selectedPlaylist)}
          />
        )}
      </div>

      <NowPlayingBar
        track={nowPlayingTrack}
        isPlaying={!!audio.playingTrackId}
        isPaused={audio.isPaused}
        audioCtx={audio.audioCtx}
        startTime={audio.playStartCtxTime}
        inPoint={nowPlayingTrack?.inPoint ?? 0}
        outPoint={nowPlayingTrack?.outPoint ?? nowPlayingTrack?.duration ?? 0}
        onStop={stopWithFade}
        onPause={audio.pause}
        onResume={audio.resume}
        isTalking={audio.isTalking}
        onToggleTalk={audio.setTalk}
      />

      <TrackEditor
        track={editingTrack}
        onSave={saveEditedTrack}
        onRemove={requestRemoveTrack}
        onClose={() => setEditingTrack(null)}
        loadBuffer={loadEditorBuffer}
        getBuffer={audio.getBuffer}
        hotkeyOwner={hotkeyOwner}
        normalizeTargetLufs={normalizeTargetLufs}
        colorLabelNames={colorLabelNames}
        monitorDeviceId={audioDevices.monitorDeviceId}
      />

      <Settings
        open={settingsOpen}
        config={{
          fadeIn: config.fadeIn ?? 0,
          fadeOut: config.fadeOut ?? 0,
          crossFade: config.crossFade ?? 0,
          outputDeviceId: audioDevices.outputDeviceId,
          monitorDeviceId: audioDevices.monitorDeviceId,
          outputDeviceLabel: audioDevices.outputDeviceLabel,
          monitorDeviceLabel: audioDevices.monitorDeviceLabel
        }}
        audioDeviceUnmatched={audioDeviceUnmatched}
        onChange={(s) => {
          updateConfig((c) => ({ ...c, fadeIn: s.fadeIn, fadeOut: s.fadeOut, crossFade: s.crossFade }))
          // Fade sliders fire this on every drag tick (dozens/sec) but never
          // touch device ids — only push a device change (which does a
          // synchronous settings write + IPC round-trip) when one actually
          // changed, instead of flooding the main process on every pixel.
          if (s.outputDeviceId !== audioDevices.outputDeviceId || s.monitorDeviceId !== audioDevices.monitorDeviceId) {
            setAudioDevices({
              outputDeviceId: s.outputDeviceId,
              monitorDeviceId: s.monitorDeviceId,
              outputDeviceLabel: s.outputDeviceLabel,
              monitorDeviceLabel: s.monitorDeviceLabel
            })
          }
        }}
        showTrackTooltips={showTrackTooltips}
        onShowTrackTooltipsChange={setShowTrackTooltips}
        showPlayedIndicator={showPlayedIndicator}
        onShowPlayedIndicatorChange={setShowPlayedIndicator}
        enablePlayCounts={enablePlayCounts}
        onEnablePlayCountsChange={setEnablePlayCounts}
        spacebarAction={spacebarAction}
        onSpacebarActionChange={setSpacebarAction}
        escapeAction={escapeAction}
        onEscapeActionChange={setEscapeAction}
        showMeters={showMeters}
        onShowMetersChange={setShowMeters}
        telemetryOptOut={telemetryOptOut}
        onTelemetryOptOutChange={setTelemetryOptOut}
        networkControl={networkControl}
        networkStatus={networkStatus}
        onNetworkControlChange={setNetworkControl}
        uiZoom={uiZoom}
        onUiZoomChange={setUiZoom}
        normalizeTargetLufs={normalizeTargetLufs}
        onNormalizeTargetLufsChange={setNormalizeTargetLufs}
        talkDuckLevel={talkDuckLevel}
        onTalkDuckLevelChange={setTalkDuckLevel}
        colorLabelNames={colorLabelNames}
        onColorLabelNamesChange={setColorLabelNames}
        enableColorLabels={enableColorLabels}
        onEnableColorLabelsChange={setEnableColorLabels}
        onResetAllTrackMetadata={requestResetAllTrackMetadata}
        resettingMetadata={resettingMetadata}
        onShowChangelog={() => setChangelogOpen(true)}
        onClose={() => setSettingsOpen(false)}
      />

      <FeedbackModal
        open={feedbackOpen}
        onClose={() => setFeedbackOpen(false)}
      />

      <ShortcutsModal
        open={shortcutsOpen}
        banks={config.banks}
        onClose={() => setShortcutsOpen(false)}
      />

      <ChangelogModal
        open={changelogOpen}
        currentVersion={appVersion}
        onClose={() => setChangelogOpen(false)}
      />

      {folderImportProgress && (
        <FolderImportProgress scanned={folderImportProgress.scanned} total={folderImportProgress.total} />
      )}

      <LoudnessReportModal
        open={loudnessReportOpen}
        banks={config.banks}
        decode={audio.decodeTransient}
        targetLufs={normalizeTargetLufs}
        onTargetChange={setNormalizeTargetLufs}
        onNormalizeTracks={applyNormalizeGains}
        onClose={() => setLoudnessReportOpen(false)}
      />

      <PlayCountReportModal
        open={playCountReportOpen}
        banks={config.banks}
        playlists={config.playlists ?? []}
        onResetAll={resetAllPlayCounts}
        onClose={() => setPlayCountReportOpen(false)}
      />

      <LibraryManager
        open={libraryManagerOpen}
        libraries={libraries.libraries}
        scanProgress={libraries.scanProgress}
        onAddFolder={libraries.addFolder}
        onRescan={libraries.rescan}
        onRename={libraries.rename}
        onRemove={requestRemoveLibrary}
        onClose={() => setLibraryManagerOpen(false)}
      />

      <AddFromLibraryModal
        open={addFromLibraryTarget !== null}
        libraries={libraries.libraries}
        banks={config.banks}
        targetLabel={addFromLibraryTarget === 'playlist' ? (selectedPlaylist?.name ?? 'Playlist') : (selectedBank?.name ?? 'Bank')}
        onAdd={(tracks) => {
          if (addFromLibraryTarget === 'playlist') addLibraryTracksToPlaylist(tracks)
          else addLibraryTracksToBank(tracks)
        }}
        onClose={() => setAddFromLibraryTarget(null)}
      />

      {confirmRequest && (
        <ConfirmDialog
          title={confirmRequest.title}
          message={confirmRequest.message}
          confirmLabel={confirmRequest.confirmLabel}
          onConfirm={() => { setConfirmRequest(null); confirmRequest.action() }}
          onCancel={() => setConfirmRequest(null)}
        />
      )}
    </>
  )
}
