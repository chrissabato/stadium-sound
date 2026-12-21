import { useRef, useCallback, useEffect, useState } from 'react'

interface PlayOptions {
  inPoint: number
  outPoint: number
  filePath: string
  volume?: number
}

export interface FadeSettings {
  fadeIn: number
  fadeOut: number
  crossFade: number
}

// Two independent audio buses, each permanently pinned to its own physical
// output device: 'main' is the venue/PA output, 'monitor' is a private cue
// output (headphones/booth speaker) that can play a second track while the
// main bus keeps going. They never share a destination or an AudioContext.
export type AudioBus = 'main' | 'monitor'

// Decoded PCM is huge (~22 MB per stereo minute at 48kHz), so full songs are
// never pre-decoded — they stream from disk via the media:// protocol, which
// keeps memory constant regardless of bank size. Decoding is reserved for
// short clips (SFX, stingers, walk-up cuts) where retrigger feel and tight
// in/out points benefit from the sample-accurate buffer path.
export const CLIP_DECODE_MAX_SECONDS = 30

// The decoded-buffer cache is LRU-capped: past this many bytes the
// least-recently-played buffers are dropped. An evicted (or never-decoded)
// track still plays instantly via the streaming path — it just isn't
// sample-accurate until it's re-decoded.
const MAX_CACHE_BYTES = 512 * 1024 * 1024 // 512 MiB ≈ 23 min of stereo 48kHz PCM

// A playing "thing" — either an AudioBufferSourceNode or a streaming <audio>
// element. Everything downstream (fades, cross-fades, stop) only needs to be
// able to stop it; the gain envelope lives on a per-track GainNode either way.
// pause()/resume() exist because an AudioBufferSourceNode can't natively
// pause (start-once/terminal) — the buffer path's implementation stops the
// node and remembers an elapsed offset, replaying a fresh node on resume;
// the <audio>-element path just forwards to its native pause()/play().
interface PlaybackHandle {
  stop(): void
  pause(): void
  resume(): void
}

// Per-bus playback state. Each bus gets its own AudioContext/destination
// (so it can be pinned to its own physical device) and its own single active
// voice — this is a soundboard, not a mixer, so within a bus a new play
// always retires the previous one (fade/cross-fade aside). Buffers, the
// decode cache, and fade settings are shared across both buses.
interface BusState {
  ctx: AudioContext | null
  masterGain: GainNode | null
  // Separate from masterGain (the user's master-volume slider) so Talk can
  // duck the output without ever touching that value — releasing Talk just
  // ramps this back to 1, restoring exactly whatever masterGain is set to
  // at that moment, even if the slider moved while ducked.
  duckGain: GainNode | null
  analyserL: AnalyserNode | null
  analyserR: AnalyserNode | null
  loudnessL: AnalyserNode | null
  loudnessR: AnalyserNode | null
  activeHandle: PlaybackHandle | null
  activeTrackGain: GainNode | null
  fadingHandle: PlaybackHandle | null
  fadingTrackGain: GainNode | null
  fadeOutTimer: ReturnType<typeof setTimeout> | null
  playingId: string | null
  playingFilePath: string | null
}

function newBusState(): BusState {
  return {
    ctx: null,
    masterGain: null,
    duckGain: null,
    analyserL: null,
    analyserR: null,
    loudnessL: null,
    loudnessR: null,
    activeHandle: null,
    activeTrackGain: null,
    fadingHandle: null,
    fadingTrackGain: null,
    fadeOutTimer: null,
    playingId: null,
    playingFilePath: null
  }
}

export interface BusAnalysers {
  left: AnalyserNode
  right: AnalyserNode
  // K-weighted (ITU-R BS.1770) taps for the LUFS readout
  loudnessLeft: AnalyserNode
  loudnessRight: AnalyserNode
}

// ITU-R BS.1770 K-weighting: a high-shelf "head" pre-filter followed by the
// RLB high-pass, the spec's exact biquad coefficients. Shared by the live
// analyser tap below and by measureIntegratedLufs's offline render, so both
// paths agree on what "LUFS" means. Only valid at 48kHz — every caller must
// create its (Offline)AudioContext with sampleRate: 48000.
const K_WEIGHT_SHELF_COEFFS: [number[], number[]] = [
  [1.53512485958697, -2.69169618940638, 1.19839281085285],
  [1, -1.69065929318241, 0.73248077421585]
]
const K_WEIGHT_HIGHPASS_COEFFS: [number[], number[]] = [
  [1.0, -2.0, 1.0],
  [1, -1.99004745483398, 0.99007225036621]
]

// Builds the parallel analysis tap used by the level meters + LUFS readout,
// hanging off `source`: a splitter feeding per-channel RMS analysers, plus a
// K-weighting chain into loudness analysers. Analysis-only — nothing here
// connects toward the destination, so it can never alter the audible output.
export function createAnalyserChain(ctx: AudioContext, source: AudioNode): BusAnalysers {
  const splitter = ctx.createChannelSplitter(2)
  source.connect(splitter)
  const left = ctx.createAnalyser()
  left.fftSize = 256
  left.smoothingTimeConstant = 0.4
  const right = ctx.createAnalyser()
  right.fftSize = 256
  right.smoothingTimeConstant = 0.4
  splitter.connect(left, 0)
  splitter.connect(right, 1)

  const kShelf = ctx.createIIRFilter(...K_WEIGHT_SHELF_COEFFS)
  const kHighpass = ctx.createIIRFilter(...K_WEIGHT_HIGHPASS_COEFFS)
  source.connect(kShelf)
  kShelf.connect(kHighpass)
  const kSplitter = ctx.createChannelSplitter(2)
  kHighpass.connect(kSplitter)
  // Large fftSize (85ms at 48kHz) so heavily overlapping per-frame reads
  // approximate a continuous mean-square for the 400ms momentary window.
  const loudnessLeft = ctx.createAnalyser()
  loudnessLeft.fftSize = 4096
  const loudnessRight = ctx.createAnalyser()
  loudnessRight.fftSize = 4096
  kSplitter.connect(loudnessLeft, 0)
  kSplitter.connect(loudnessRight, 1)

  return { left, right, loudnessLeft, loudnessRight }
}

// Fallback target for normalizeTrackGain when the user hasn't set one —
// roughly matches streaming-service integrated loudness targets, and sits
// comfortably under 0dBFS for typical show content. The actual target is a
// machine-level setting (settingsStore's normalizeTargetLufs); this is only
// the value used before that setting has loaded and the seed for its default.
export const DEFAULT_NORMALIZE_TARGET_LUFS = -16

// Integrated (whole-selection, ungated) loudness of an already-decoded buffer,
// in LUFS, per ITU-R BS.1770's K-weighting + mean-square formula — same math
// as the live LUFS readout, but computed once over the full in/out range via
// an offline render instead of sampled from a running analyser. Used by the
// per-track Normalize button, and reusable as-is for a future bank-wide pass:
// call once per (already-decoded) track buffer, no playback required.
export async function measureIntegratedLufs(
  buffer: AudioBuffer,
  inPoint = 0,
  outPoint = buffer.duration
): Promise<number> {
  const start = Math.max(0, Math.min(inPoint, buffer.duration))
  const end = Math.max(start, Math.min(outPoint, buffer.duration))
  const duration = end - start
  if (duration <= 0) return -Infinity

  const sampleRate = 48000
  const length = Math.max(1, Math.round(duration * sampleRate))
  const offlineCtx = new OfflineAudioContext(buffer.numberOfChannels, length, sampleRate)
  const source = offlineCtx.createBufferSource()
  source.buffer = buffer
  const kShelf = offlineCtx.createIIRFilter(...K_WEIGHT_SHELF_COEFFS)
  const kHighpass = offlineCtx.createIIRFilter(...K_WEIGHT_HIGHPASS_COEFFS)
  source.connect(kShelf)
  kShelf.connect(kHighpass)
  kHighpass.connect(offlineCtx.destination)
  source.start(0, start, duration)

  const rendered = await offlineCtx.startRendering()

  // G = 1 per channel (L/R only — this app never has surround content).
  let sumSquares = 0
  for (let ch = 0; ch < rendered.numberOfChannels; ch++) {
    const data = rendered.getChannelData(ch)
    let channelSum = 0
    for (let i = 0; i < data.length; i++) channelSum += data[i] * data[i]
    sumSquares += channelSum / data.length
  }
  if (sumSquares <= 0) return -Infinity
  return -0.691 + 10 * Math.log10(sumSquares)
}

// Linear gain to move a track measured at `measuredLufs` to `targetLufs`,
// clamped to the Audio Level slider's 0–200% range (types.ts's Track.volume).
// Silence (measuredLufs = -Infinity) is left untouched rather than blown up
// to the clamp ceiling.
export function normalizeTrackGain(
  measuredLufs: number,
  targetLufs: number = DEFAULT_NORMALIZE_TARGET_LUFS
): number {
  if (!Number.isFinite(measuredLufs)) return 1
  const gain = Math.pow(10, (targetLufs - measuredLufs) / 20)
  return Math.max(0, Math.min(2, gain))
}

interface PlaybackSnapshot {
  id: string | null
  ctxTime: number | null
  wallTime: number | null
  paused: boolean
  // Anchors for shifting ctxTime/wallTime forward by the paused duration on
  // resume, so `now - ctxTime`/`now - wallTime` (what the progress bars
  // already compute) stays correct across the gap instead of needing its
  // own separate "time spent paused" bookkeeping downstream.
  pauseWallTime: number | null
  pauseCtxTime: number | null
  // The played range's length (outPoint - inPoint) as resolved when this
  // play started — exposed so a remaining-time readout can be derived
  // without re-resolving the track (which may have since changed or been
  // removed) from an id.
  durationSeconds: number | null
}

const EMPTY_PLAYBACK: PlaybackSnapshot = {
  id: null, ctxTime: null, wallTime: null, paused: false, pauseWallTime: null, pauseCtxTime: null, durationSeconds: null
}

interface AudioEngine {
  loadBuffer: (id: string, filePath: string) => Promise<AudioBuffer>
  decodeTransient: (filePath: string) => Promise<AudioBuffer>
  getBuffer: (filePath: string) => AudioBuffer | undefined
  loadingIds: Set<string>
  playTrack: (id: string, opts: PlayOptions, playOpts?: { force?: boolean; bus?: AudioBus }) => void
  stopAll: () => void
  stopImmediate: () => void
  stopMonitor: () => void
  stopMonitorImmediate: () => void
  pause: () => void
  resume: () => void
  isPaused: boolean
  pauseMonitor: () => void
  resumeMonitor: () => void
  isMonitorPaused: boolean
  setTalk: (enabled: boolean) => void
  isTalking: boolean
  setTalkDuckLevel: (level: number) => void
  setMasterVolume: (vol: number) => void
  setFadeSettings: (s: FadeSettings) => void
  setOutputDevices: (outputDeviceId: string, monitorDeviceId: string) => void
  setMonitorMode: (enabled: boolean) => void
  isMonitorMode: boolean
  getBusAnalysers: (bus: AudioBus) => BusAnalysers | null
  playingTrackId: string | null
  audioCtx: AudioContext | null
  playStartCtxTime: number | null
  playStartWallTime: number | null
  // The ctxTime the bus was paused at — exact, unlike re-deriving "elapsed at
  // pause" from a periodic tick, which can lag the real pause moment by up
  // to a full tick interval.
  pauseCtxTime: number | null
  durationSeconds: number | null
  monitorPlayingTrackId: string | null
  monitorAudioCtx: AudioContext | null
  monitorPlayStartCtxTime: number | null
  monitorPlayStartWallTime: number | null
  monitorPauseCtxTime: number | null
  monitorDurationSeconds: number | null
}

function toMediaUrl(filePath: string): string {
  return 'media:///' + filePath.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/')
}

function bufferBytes(buffer: AudioBuffer): number {
  return buffer.length * buffer.numberOfChannels * 4
}

// Exported so other contexts created outside this hook (e.g. the Track
// Editor's standalone preview AudioContext) can target the same device a
// bus would, instead of silently falling back to the system default.
export function applySinkId(ctx: AudioContext, deviceId: string) {
  // Chromium enumerates synthetic 'default'/'communications' devices that alias a real
  // sink, but setSinkId() rejects those ids as "not found". Configs saved before the
  // picker filtered them out may still have one persisted — fall back to the empty
  // string (the id setSinkId actually accepts for the system default) in that case.
  const target = deviceId === 'default' || deviceId === 'communications' ? '' : deviceId
  // setSinkId is not yet in TypeScript's lib types
  ;(ctx as unknown as { setSinkId(id: string): Promise<void> })
    .setSinkId(target)
    .catch(() => {})
}

// onPlaybackEnd fires exactly once per bus each time it actually goes idle,
// tagged with *why* (a manual/programmatic stop, including a fade reaching
// zero, vs. the track reaching its own natural end) — distinct from the
// playingTrackId-became-null transition callers already watch, which can't
// tell those apart. Read via a ref kept current every render (not an effect
// dependency) so callers can pass a fresh inline closure each render.
export function useAudioEngine(onPlaybackEnd?: (bus: AudioBus, event: 'stopped' | 'ended', trackId: string) => void): AudioEngine {
  const onPlaybackEndRef = useRef(onPlaybackEnd)
  onPlaybackEndRef.current = onPlaybackEnd

  const mainRef = useRef<BusState>(newBusState())
  const monitorRef = useRef<BusState>(newBusState())
  function busState(bus: AudioBus): BusState {
    return bus === 'main' ? mainRef.current : monitorRef.current
  }

  // Must be called before setPlayingState(bus, null, ...) clears playingId —
  // it reads the track that's about to stop off the bus state.
  function signalPlaybackEnd(bus: AudioBus, event: 'stopped' | 'ended') {
    const trackId = busState(bus).playingId
    if (trackId) onPlaybackEndRef.current?.(bus, event, trackId)
  }

  // Decoded buffers are keyed by file path (not track id) so the same file
  // referenced from several banks/playlists — or from both buses — is
  // decoded and counted once. AudioBuffers aren't tied to a specific
  // AudioContext, so both buses' BufferSourceNodes can share one cache.
  const bufferCache = useRef<Map<string, AudioBuffer>>(new Map())
  const cacheBytesRef = useRef(0)
  const pendingLoads = useRef<Map<string, Promise<AudioBuffer>>>(new Map())
  const [loadingIds, setLoadingIds] = useState<Set<string>>(new Set())

  const fadeSettingsRef = useRef<FadeSettings>({ fadeIn: 0, fadeOut: 0, crossFade: 0 })
  const outputDeviceIdRef = useRef<string>('')
  const monitorDeviceIdRef = useRef<string>('')
  const isMonitorModeRef = useRef<boolean>(false)
  const [isMonitorMode, setIsMonitorMode] = useState(false)
  // Tracks the last value passed to setMasterVolume so a bus's GainNode,
  // if created lazily well after the user has already moved the volume
  // slider, starts at the current volume instead of defaulting to 1.
  const masterVolumeRef = useRef<number>(1)
  // Configured Talk duck level (0-1), kept in a ref so setTalk can read the
  // latest Settings value without re-creating its callback.
  const talkDuckLevelRef = useRef<number>(0.2)
  const isTalkingRef = useRef(false)
  const [isTalking, setIsTalking] = useState(false)

  const [mainPlayback, setMainPlayback] = useState<PlaybackSnapshot>(EMPTY_PLAYBACK)
  const [monitorPlayback, setMonitorPlayback] = useState<PlaybackSnapshot>(EMPTY_PLAYBACK)

  function setPlayingState(bus: AudioBus, id: string | null, filePath: string | null = null, ctx?: AudioContext, durationSeconds: number | null = null) {
    const state = busState(bus)
    state.playingId = id
    state.playingFilePath = filePath
    const setter = bus === 'main' ? setMainPlayback : setMonitorPlayback
    setter(id === null ? EMPTY_PLAYBACK : {
      id, ctxTime: ctx!.currentTime, wallTime: Date.now(),
      paused: false, pauseWallTime: null, pauseCtxTime: null, durationSeconds
    })
  }

  // pauseBus/resumeBus below shift ctxTime/wallTime forward by the paused
  // gap on resume (see PlaybackSnapshot's comment) rather than going
  // through this function, which always treats a non-null id as a fresh
  // start.

  function markLoading(id: string) {
    setLoadingIds((prev) => (prev.has(id) ? prev : new Set(prev).add(id)))
  }

  function unmarkLoading(id: string) {
    setLoadingIds((prev) => {
      if (!prev.has(id)) return prev
      const next = new Set(prev)
      next.delete(id)
      return next
    })
  }

  // Lazily creates the given bus's AudioContext, pinned permanently to that
  // bus's configured device — main always targets outputDeviceId, monitor
  // always targets monitorDeviceId. Unlike the old single-context design,
  // a bus's sink is never swapped after creation; the two buses simply exist
  // side by side.
  function getCtx(bus: AudioBus): AudioContext {
    const state = busState(bus)
    if (!state.ctx) {
      state.ctx = new AudioContext({ latencyHint: 'interactive', sampleRate: 48000 })
      state.masterGain = state.ctx.createGain()
      state.masterGain.gain.value = masterVolumeRef.current
      // Talk's duck sits after masterGain, not folded into it — see the
      // BusState.duckGain comment. Starts at 1 (not ducked); only the
      // main bus's is ever driven away from that (see setTalk).
      state.duckGain = state.ctx.createGain()
      state.duckGain.gain.value = 1
      state.masterGain.connect(state.duckGain)
      state.duckGain.connect(state.ctx.destination)

      // Meter/LUFS tap off the post-duck signal — valid because the bus
      // context above is created at 48kHz. Taps are a parallel analysis
      // chain that never feeds back into the audible path either way, but
      // reading post-duck means the meters show what's actually reaching
      // the PA while Talk is engaged.
      const analysers = createAnalyserChain(state.ctx, state.duckGain)
      state.analyserL = analysers.left
      state.analyserR = analysers.right
      state.loudnessL = analysers.loudnessLeft
      state.loudnessR = analysers.loudnessRight

      const deviceId = bus === 'main' ? outputDeviceIdRef.current : monitorDeviceIdRef.current
      if (deviceId) applySinkId(state.ctx, deviceId)

      // The only other resume() call site is a one-shot check in playTrack, at
      // the moment a new track starts — it can't recover a context that drops
      // to 'suspended'/'interrupted' mid-playback (e.g. a device hiccup) with
      // no further plays on this bus. Without this, currentTime freezes and
      // the analysers keep returning stale data — no exception, so the
      // status indicators just silently stop advancing forever.
      state.ctx.addEventListener('statechange', () => {
        if (state.ctx && state.ctx.state !== 'closed' && state.ctx.state !== 'running') {
          console.warn(`[audio] ${bus} ctx left running (${state.ctx.state}), auto-resuming`)
          state.ctx.resume().catch((err) => console.error(`[audio] ${bus} ctx resume() failed`, err))
        }
      })
    }
    return state.ctx
  }

  function cancelFadeTimer(bus: AudioBus) {
    const state = busState(bus)
    if (state.fadeOutTimer) {
      clearTimeout(state.fadeOutTimer)
      state.fadeOutTimer = null
    }
    state.fadingHandle?.stop()
    state.fadingHandle = null
    // Every fade/cross-fade retires its old track's GainNode here — without
    // this it stays connected to masterGain forever, so a long show with
    // many fades slowly accumulates dead nodes in the live graph.
    try { state.fadingTrackGain?.disconnect() } catch { /* already disconnected */ }
    state.fadingTrackGain = null
  }

  // Re-inserting on use keeps the Map in LRU order (oldest entry first).
  function touchBuffer(filePath: string, buffer: AudioBuffer) {
    bufferCache.current.delete(filePath)
    bufferCache.current.set(filePath, buffer)
  }

  function evictOverCap() {
    for (const [filePath, buffer] of bufferCache.current) {
      if (cacheBytesRef.current <= MAX_CACHE_BYTES) break
      if (filePath === mainRef.current.playingFilePath || filePath === monitorRef.current.playingFilePath) continue
      bufferCache.current.delete(filePath)
      cacheBytesRef.current -= bufferBytes(buffer)
    }
  }

  const loadBuffer = useCallback((id: string, filePath: string): Promise<AudioBuffer> => {
    const cached = bufferCache.current.get(filePath)
    if (cached) {
      touchBuffer(filePath, cached)
      return Promise.resolve(cached)
    }

    // A background pre-load may already be decoding this exact file — share
    // that in-flight promise instead of kicking off a second, redundant
    // read+decode of the same file (this used to double the wait whenever a
    // user clicked a track before its pre-load had finished). The pending
    // decode may have been started under a *different* track id (same file in
    // two banks/playlists), so this caller's spinner still needs registering.
    const pending = pendingLoads.current.get(filePath)
    if (pending) {
      markLoading(id)
      return pending.then((audioBuffer) => {
        if (!bufferCache.current.has(filePath)) {
          bufferCache.current.set(filePath, audioBuffer)
          cacheBytesRef.current += bufferBytes(audioBuffer)
          evictOverCap()
        }
        return audioBuffer
      }).finally(() => unmarkLoading(id))
    }

    // Decoding always happens via the main bus's context — AudioBuffers
    // aren't tied to a context, so it doesn't matter which bus eventually
    // plays the result; this just preserves the existing lazy-init timing.
    const ctx = getCtx('main')
    markLoading(id)

    // Cleanup lives inside this same promise chain (not a separate .finally()
    // hung off it) so its own rejection can't become an unhandled one — the
    // caller's handling of the returned promise covers this too.
    const promise = (async () => {
      try {
        const arrayBuffer = await window.electronAPI.readAudioFile(filePath)
        const audioBuffer = await ctx.decodeAudioData(arrayBuffer)
        bufferCache.current.set(filePath, audioBuffer)
        cacheBytesRef.current += bufferBytes(audioBuffer)
        evictOverCap()
        return audioBuffer
      } finally {
        pendingLoads.current.delete(filePath)
        unmarkLoading(id)
      }
    })()

    pendingLoads.current.set(filePath, promise)
    return promise
  }, [])

  // Decode WITHOUT inserting into the LRU playback cache. For transient uses
  // (waveform editing) of files too long to be worth caching — a full song's
  // PCM parked in the cache would evict the warmed short-clip buffers the
  // cache exists to keep hot. Reuses a cached/in-flight decode when one
  // happens to exist.
  const decodeTransient = useCallback(async (filePath: string): Promise<AudioBuffer> => {
    const cached = bufferCache.current.get(filePath)
    if (cached) return cached
    const pending = pendingLoads.current.get(filePath)
    if (pending) return pending
    const promise = (async () => {
      try {
        const arrayBuffer = await window.electronAPI.readAudioFile(filePath)
        return await getCtx('main').decodeAudioData(arrayBuffer)
      } finally {
        pendingLoads.current.delete(filePath)
      }
    })()
    pendingLoads.current.set(filePath, promise)
    return promise
  }, [])

  const getBuffer = useCallback((filePath: string) => bufferCache.current.get(filePath), [])

  function stopBus(bus: AudioBus, immediate: boolean) {
    const state = busState(bus)
    cancelFadeTimer(bus)

    const { fadeOut } = fadeSettingsRef.current

    if (!immediate && state.activeHandle && state.activeTrackGain && fadeOut > 0) {
      // Fade out: keep UI state until fade completes
      const ctx = getCtx(bus)
      const handle = state.activeHandle
      const gain = state.activeTrackGain
      gain.gain.cancelScheduledValues(ctx.currentTime)
      gain.gain.setValueAtTime(gain.gain.value, ctx.currentTime)
      gain.gain.linearRampToValueAtTime(0, ctx.currentTime + fadeOut)
      state.fadingHandle = handle
      state.fadingTrackGain = gain
      state.activeHandle = null
      state.activeTrackGain = null
      state.fadeOutTimer = setTimeout(() => {
        state.fadingHandle?.stop()
        state.fadingHandle = null
        try { state.fadingTrackGain?.disconnect() } catch { /* already disconnected */ }
        state.fadingTrackGain = null
        state.fadeOutTimer = null
        signalPlaybackEnd(bus, 'stopped')
        setPlayingState(bus, null)
      }, fadeOut * 1000 + 50)
      // playingId stays set — UI reflects "still stopping"
    } else {
      state.activeHandle?.stop()
      try { state.activeTrackGain?.disconnect() } catch { /* already disconnected */ }
      state.activeHandle = null
      state.activeTrackGain = null
      signalPlaybackEnd(bus, 'stopped')
      setPlayingState(bus, null)
    }
  }

  const stopAll = useCallback(() => stopBus('main', false), [])
  const stopImmediate = useCallback(() => stopBus('main', true), [])
  const stopMonitor = useCallback(() => stopBus('monitor', false), [])
  const stopMonitorImmediate = useCallback(() => stopBus('monitor', true), [])

  function pauseBus(bus: AudioBus) {
    const state = busState(bus)
    if (!state.activeHandle || !state.playingId) return
    state.activeHandle.pause()
    const setter = bus === 'main' ? setMainPlayback : setMonitorPlayback
    setter((prev) => prev.paused ? prev : {
      ...prev, paused: true, pauseWallTime: Date.now(), pauseCtxTime: state.ctx?.currentTime ?? null
    })
  }

  function resumeBus(bus: AudioBus) {
    const state = busState(bus)
    if (!state.activeHandle || !state.playingId) return
    state.activeHandle.resume()
    const setter = bus === 'main' ? setMainPlayback : setMonitorPlayback
    setter((prev) => {
      if (!prev.paused || prev.ctxTime === null || prev.wallTime === null) return prev
      const wallGap = prev.pauseWallTime === null ? 0 : Date.now() - prev.pauseWallTime
      const ctxGap = prev.pauseCtxTime === null || !state.ctx ? 0 : state.ctx.currentTime - prev.pauseCtxTime
      return {
        ...prev, ctxTime: prev.ctxTime + ctxGap, wallTime: prev.wallTime + wallGap,
        paused: false, pauseWallTime: null, pauseCtxTime: null
      }
    })
  }

  const pause = useCallback(() => pauseBus('main'), [])
  const resume = useCallback(() => resumeBus('main'), [])
  const pauseMonitor = useCallback(() => pauseBus('monitor'), [])
  const resumeMonitor = useCallback(() => resumeBus('monitor'), [])

  const playTrack = useCallback((
    id: string,
    { inPoint, outPoint, filePath, volume }: PlayOptions,
    playOpts?: { force?: boolean; bus?: AudioBus }
  ) => {
    const bus: AudioBus = playOpts?.bus ?? (isMonitorModeRef.current ? 'monitor' : 'main')
    const state = busState(bus)

    if (!playOpts?.force && state.playingId === id) {
      // Toggle off: if already fading, cancel and stop immediately
      if (state.fadingHandle) {
        cancelFadeTimer(bus)
        signalPlaybackEnd(bus, 'stopped')
        setPlayingState(bus, null)
        return
      }
      stopBus(bus, false)
      return
    }

    const ctx = getCtx(bus)
    const buffer = bufferCache.current.get(filePath)
    // The type requires filePath, but runtime data can still carry an empty
    // one (old/hand-edited event sets load unvalidated) — bail before touching
    // current playback so a broken button can't silence live audio.
    if (!buffer && !filePath) return

    // Resolved per branch below, since an unprobed/zero track duration (fresh
    // imports: see App.tsx's reprobeTrackDuration) makes outPoint fall back to
    // 0 — that must read as "unknown," not "0 seconds," or a 0s duration
    // broadcasts a remaining-time of 0 immediately and falsely trips a
    // Companion "time remaining below N" feedback the instant playback starts.
    let durationSeconds: number | null = null
    const { fadeIn, crossFade } = fadeSettingsRef.current

    // Any in-progress fade-out is superseded by the new track
    cancelFadeTimer(bus)

    const trackGain = ctx.createGain()
    trackGain.connect(state.masterGain!)

    // Per-track level is the fade envelope's ceiling: fades ramp to it
    // instead of to 1, so a track set to 60% fades in/cross-fades up to 60%.
    const level = volume ?? 1

    // Gain envelope + retiring the previous track works the same way for both
    // playback paths since fades live on the per-track gain nodes.
    if (crossFade > 0 && state.activeHandle && state.activeTrackGain) {
      // Cross fade: old track fades out, new track fades in simultaneously
      const oldHandle = state.activeHandle
      const oldGain = state.activeTrackGain
      oldGain.gain.cancelScheduledValues(ctx.currentTime)
      oldGain.gain.setValueAtTime(oldGain.gain.value, ctx.currentTime)
      oldGain.gain.linearRampToValueAtTime(0, ctx.currentTime + crossFade)
      state.fadingHandle = oldHandle
      state.fadingTrackGain = oldGain
      state.fadeOutTimer = setTimeout(() => {
        state.fadingHandle?.stop()
        state.fadingHandle = null
        try { state.fadingTrackGain?.disconnect() } catch { /* already disconnected */ }
        state.fadingTrackGain = null
        state.fadeOutTimer = null
      }, crossFade * 1000 + 50)

      trackGain.gain.setValueAtTime(0, ctx.currentTime)
      trackGain.gain.linearRampToValueAtTime(level, ctx.currentTime + crossFade)
    } else {
      state.activeHandle?.stop()
      try { state.activeTrackGain?.disconnect() } catch { /* already disconnected */ }

      if (fadeIn > 0) {
        trackGain.gain.setValueAtTime(0, ctx.currentTime)
        trackGain.gain.linearRampToValueAtTime(level, ctx.currentTime + fadeIn)
      } else {
        trackGain.gain.setValueAtTime(level, ctx.currentTime)
      }
    }

    // Resume context if suspended (created before first user gesture). The
    // streaming path needs this too — a media element routed through a
    // suspended context is silent.
    if (ctx.state === 'suspended') ctx.resume()

    let handle: PlaybackHandle
    // Default reason is 'ended': every call site below reaches finish()
    // because playback actually ran out (onended, or the streaming
    // watchdog hitting the out point) except the media error handler,
    // which passes 'stopped' explicitly. The `state.activeHandle === handle`
    // guard is what keeps this from firing for a track that was superseded
    // or manually stopped elsewhere — those paths null activeHandle (or
    // reassign it to a new track) before this fires, so the check fails.
    const finish = (reason: 'ended' | 'stopped' = 'ended') => {
      if (state.activeHandle === handle) {
        state.activeHandle = null
        state.activeTrackGain = null
        signalPlaybackEnd(bus, reason)
        setPlayingState(bus, null)
      }
    }

    if (buffer) {
      touchBuffer(filePath, buffer)

      // An AudioBufferSourceNode can only be started once — stop() is
      // terminal. "Pause" stops it and remembers how much of the clip has
      // played (elapsed); "resume" starts a brand-new node at that offset.
      const clipStart = Math.max(0, Math.min(inPoint, buffer.duration))
      const clipDur = Math.max(0, Math.min(outPoint, buffer.duration) - clipStart)
      const resolvedDuration = clipDur > 0 ? clipDur : Math.max(0, buffer.duration - clipStart)
      durationSeconds = resolvedDuration > 0 ? resolvedDuration : null

      let source: AudioBufferSourceNode
      let elapsed = 0
      let segmentStartCtxTime = ctx.currentTime

      const startSegment = (fromOffset: number) => {
        source = ctx.createBufferSource()
        source.buffer = buffer
        source.connect(trackGain)
        const remaining = clipDur > 0 ? Math.max(0, clipDur - fromOffset) : undefined
        source.start(0, clipStart + fromOffset, remaining)
        segmentStartCtxTime = ctx.currentTime
        source.onended = () => finish()
      }

      startSegment(0)

      handle = {
        stop: () => { try { source.stop() } catch { /* already stopped */ } },
        pause: () => {
          elapsed += ctx.currentTime - segmentStartCtxTime
          // Clear onended first — stop() fires it too, and finish() would
          // otherwise wipe the "now playing" state this is meant to hold.
          source.onended = null
          try { source.stop() } catch { /* already stopped */ }
        },
        resume: () => startSegment(elapsed)
      }
    } else {
      // No decoded buffer — stream the file through a media element. This is
      // the normal path for full songs (which are never pre-decoded); for
      // short clips the caller kicks off a background decode so the *next*
      // play uses the sample-accurate buffer path.
      durationSeconds = outPoint > inPoint ? outPoint - inPoint : null

      const el = new Audio()
      // Must be CORS-mode (see media:// registration in main/index.ts), or Web
      // Audio sees a tainted cross-origin source and outputs silence.
      el.crossOrigin = 'anonymous'
      el.preload = 'auto'
      el.src = toMediaUrl(filePath)
      const srcNode = ctx.createMediaElementSource(el)
      srcNode.connect(trackGain)
      if (inPoint > 0) el.currentTime = inPoint

      // Media elements have no built-in out-point; poll for it. ~50ms accuracy
      // is acceptable for the single cold play this path covers.
      const stopAt = outPoint > 0 ? outPoint : Infinity
      let watchdog: ReturnType<typeof setInterval> | null = Number.isFinite(stopAt)
        ? setInterval(() => {
            if (el.currentTime >= stopAt) { handle.stop(); finish() }
          }, 50)
        : null

      handle = {
        stop: () => {
          if (watchdog) { clearInterval(watchdog); watchdog = null }
          el.onended = null
          el.onerror = null
          el.pause()
          el.removeAttribute('src')
          el.load()
          try { srcNode.disconnect() } catch { /* already disconnected */ }
        },
        // Unlike the buffer path, <audio> supports native pause/resume —
        // position is kept by the element itself, nothing to track here.
        pause: () => { el.pause() },
        resume: () => {
          el.play().catch((err) => console.error('[audio] el.play() rejected on resume', { filePath, bus, err }))
        }
      }
      el.onended = () => { handle.stop(); finish() }
      el.onerror = () => {
        // Previously swallowed silently — a mid-playback media error left
        // status displays with nothing to explain why. Now surfaced so a
        // freeze report can be matched to an actual decode/network failure.
        console.error('[audio] media element error', {
          filePath, bus, code: el.error?.code, message: el.error?.message,
          networkState: el.networkState, readyState: el.readyState
        })
        handle.stop()
        finish('stopped')
      }
      el.play().catch((err) => console.error('[audio] el.play() rejected', { filePath, bus, err }))
    }

    state.activeHandle = handle
    state.activeTrackGain = trackGain
    setPlayingState(bus, id, filePath, ctx, durationSeconds)
  }, [])

  const setMasterVolume = useCallback((vol: number) => {
    masterVolumeRef.current = vol
    if (mainRef.current.masterGain) mainRef.current.masterGain.gain.value = vol
    if (monitorRef.current.masterGain) monitorRef.current.masterGain.gain.value = vol
  }, [])

  // Short enough to feel immediate, long enough to avoid an audible click.
  const TALK_RAMP_SECONDS = 0.15

  const setTalk = useCallback((enabled: boolean) => {
    const ctx = getCtx('main')
    const state = mainRef.current
    const gain = state.duckGain!.gain
    const target = enabled ? talkDuckLevelRef.current : 1
    gain.cancelScheduledValues(ctx.currentTime)
    gain.setValueAtTime(gain.value, ctx.currentTime)
    gain.linearRampToValueAtTime(target, ctx.currentTime + TALK_RAMP_SECONDS)
    isTalkingRef.current = enabled
    setIsTalking(enabled)
  }, [])

  // Lets the Settings value take effect immediately while Talk is already
  // engaged, instead of only on the next toggle.
  const setTalkDuckLevel = useCallback((level: number) => {
    talkDuckLevelRef.current = level
    const state = mainRef.current
    if (isTalkingRef.current && state.ctx && state.duckGain) {
      const gain = state.duckGain.gain
      gain.cancelScheduledValues(state.ctx.currentTime)
      gain.setValueAtTime(gain.value, state.ctx.currentTime)
      gain.linearRampToValueAtTime(level, state.ctx.currentTime + TALK_RAMP_SECONDS)
    }
  }, [])

  const setFadeSettings = useCallback((s: FadeSettings) => {
    fadeSettingsRef.current = s
  }, [])

  const setOutputDevices = useCallback((outputDeviceId: string, monitorDeviceId: string) => {
    outputDeviceIdRef.current = outputDeviceId
    monitorDeviceIdRef.current = monitorDeviceId
    if (mainRef.current.ctx) applySinkId(mainRef.current.ctx, outputDeviceId)
    if (monitorRef.current.ctx) applySinkId(monitorRef.current.ctx, monitorDeviceId)
  }, [])

  const setMonitorMode = useCallback((enabled: boolean) => {
    // Pure "arm" flag — routes the next manually-triggered playTrack() call
    // to the monitor bus. No sink-swap side effect: each bus is already
    // permanently pinned to its own device, so arming/disarming never
    // touches whatever is currently playing on either bus.
    isMonitorModeRef.current = enabled
    setIsMonitorMode(enabled)
  }, [])

  const getBusAnalysers = useCallback((bus: AudioBus): BusAnalysers | null => {
    const state = busState(bus)
    return state.analyserL && state.analyserR && state.loudnessL && state.loudnessR
      ? { left: state.analyserL, right: state.analyserR, loudnessLeft: state.loudnessL, loudnessRight: state.loudnessR }
      : null
  }, [])

  useEffect(() => {
    return () => {
      cancelFadeTimer('main')
      cancelFadeTimer('monitor')
      mainRef.current.activeHandle?.stop()
      mainRef.current.activeHandle = null
      monitorRef.current.activeHandle?.stop()
      monitorRef.current.activeHandle = null
      mainRef.current.ctx?.close()
      monitorRef.current.ctx?.close()
      // Reset the whole bus, not just ctx — otherwise masterGain/analyserL/R
      // keep pointing at nodes belonging to the now-closed context, and
      // getBusAnalysers() would keep handing out "live-looking" analysers
      // that silently never produce new data again.
      mainRef.current = newBusState()
      monitorRef.current = newBusState()
    }
  }, [])

  return {
    loadBuffer, decodeTransient, getBuffer, loadingIds, playTrack,
    stopAll, stopImmediate, stopMonitor, stopMonitorImmediate,
    pause, resume, pauseMonitor, resumeMonitor,
    isPaused: mainPlayback.paused,
    isMonitorPaused: monitorPlayback.paused,
    setTalk, isTalking, setTalkDuckLevel,
    setMasterVolume, setFadeSettings, setOutputDevices, setMonitorMode,
    isMonitorMode,
    getBusAnalysers,
    playingTrackId: mainPlayback.id,
    audioCtx: mainRef.current.ctx,
    playStartCtxTime: mainPlayback.ctxTime,
    playStartWallTime: mainPlayback.wallTime,
    pauseCtxTime: mainPlayback.pauseCtxTime,
    durationSeconds: mainPlayback.durationSeconds,
    monitorPlayingTrackId: monitorPlayback.id,
    monitorAudioCtx: monitorRef.current.ctx,
    monitorPlayStartCtxTime: monitorPlayback.ctxTime,
    monitorPlayStartWallTime: monitorPlayback.wallTime,
    monitorPauseCtxTime: monitorPlayback.pauseCtxTime,
    monitorDurationSeconds: monitorPlayback.durationSeconds
  }
}
