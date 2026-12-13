import { timingSafeEqual } from 'crypto'
import { encodeOsc, parseOsc } from '../shared/oscCodec.ts'

export { encodeOsc, parseOsc }

export type ControlCommand =
  | { type: 'play'; trackId: string }
  | { type: 'selectBank'; bank: string | number }
  | { type: 'stop' | 'fade' | 'random' }
  | { type: 'volume'; value: number }
  | { type: 'selectPlaylist'; playlist: string | number }
  | { type: 'playlistPlay' | 'playlistStop' | 'playlistSkip' | 'playlistShuffle' }
  | { type: 'monitorPlay'; trackId: string }
  | { type: 'monitorStop' }

export type PlaybackEventName = 'stopped' | 'ended'

export interface PlaybackEventPayload {
  bus: 'main' | 'monitor'
  event: PlaybackEventName
  trackId: string
}

export function isPlaybackEventPayload(value: unknown): value is PlaybackEventPayload {
  if (!value || typeof value !== 'object') return false
  const payload = value as Record<string, unknown>
  return (payload.bus === 'main' || payload.bus === 'monitor') &&
    (payload.event === 'stopped' || payload.event === 'ended') &&
    typeof payload.trackId === 'string' && payload.trackId.length > 0 && payload.trackId.length <= 256
}

// The per-second countdown push — separate from the full RemoteState (banks,
// playlists, etc.) that only changes on a real transport event, so a track
// playing out doesn't force a full re-broadcast/re-render every second.
export interface RemainingTimePayload {
  remainingSeconds: number | null
  durationSeconds: number | null
  monitorRemainingSeconds: number | null
  monitorDurationSeconds: number | null
}

function isFiniteOrNull(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isFinite(value))
}

export function isRemainingTimePayload(value: unknown): value is RemainingTimePayload {
  if (!value || typeof value !== 'object') return false
  const payload = value as Record<string, unknown>
  return isFiniteOrNull(payload.remainingSeconds) && isFiniteOrNull(payload.durationSeconds) &&
    isFiniteOrNull(payload.monitorRemainingSeconds) && isFiniteOrNull(payload.monitorDurationSeconds)
}

export function isControlCommand(value: unknown): value is ControlCommand {
  if (!value || typeof value !== 'object') return false
  const command = value as Record<string, unknown>
  if (command.type === 'stop' || command.type === 'fade' || command.type === 'random') return true
  if (command.type === 'playlistPlay' || command.type === 'playlistStop' || command.type === 'playlistSkip' || command.type === 'playlistShuffle') return true
  if (command.type === 'monitorStop') return true
  if (command.type === 'play' || command.type === 'monitorPlay') {
    return typeof command.trackId === 'string' && command.trackId.length > 0 && command.trackId.length <= 256
  }
  if (command.type === 'selectBank') {
    return (typeof command.bank === 'string' && command.bank.length > 0 && command.bank.length <= 256) ||
      (typeof command.bank === 'number' && Number.isInteger(command.bank) && command.bank >= 1)
  }
  if (command.type === 'selectPlaylist') {
    return (typeof command.playlist === 'string' && command.playlist.length > 0 && command.playlist.length <= 256) ||
      (typeof command.playlist === 'number' && Number.isInteger(command.playlist) && command.playlist >= 1)
  }
  return command.type === 'volume' && typeof command.value === 'number' && Number.isFinite(command.value) && command.value >= 0 && command.value <= 1
}

// Constant-time comparison: a plain !== leaks how many leading characters
// matched via response latency, letting an attacker on the LAN narrow down
// the pairing token faster than brute force.
function tokensMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

export function isAuthenticatedRequest(requestUrl: string, host: string, token: string, origin?: string): boolean {
  try {
    const url = new URL(requestUrl, `http://${host}`)
    if (!tokensMatch(url.searchParams.get('token') ?? '', token)) return false
    return origin === undefined || new URL(origin).host === host
  } catch { return false }
}

export function oscCommand(address: string, args: Array<string | number>): ControlCommand | null {
  const base = '/stadium-sound'
  let command: unknown = null
  if (address === `${base}/stop`) command = { type: 'stop' }
  else if (address === `${base}/fade`) command = { type: 'fade' }
  else if (address === `${base}/random`) command = { type: 'random' }
  else if (address === `${base}/track/play`) command = { type: 'play', trackId: args[0] }
  else if (address === `${base}/bank/select`) command = { type: 'selectBank', bank: args[0] }
  else if (address === `${base}/volume`) command = { type: 'volume', value: args[0] }
  else if (address === `${base}/playlist/select`) command = { type: 'selectPlaylist', playlist: args[0] }
  else if (address === `${base}/playlist/play`) command = { type: 'playlistPlay' }
  else if (address === `${base}/playlist/stop`) command = { type: 'playlistStop' }
  else if (address === `${base}/playlist/skip`) command = { type: 'playlistSkip' }
  else if (address === `${base}/playlist/shuffle`) command = { type: 'playlistShuffle' }
  else if (address === `${base}/monitor/track/play`) command = { type: 'monitorPlay', trackId: args[0] }
  else if (address === `${base}/monitor/stop`) command = { type: 'monitorStop' }
  return isControlCommand(command) ? command : null
}
