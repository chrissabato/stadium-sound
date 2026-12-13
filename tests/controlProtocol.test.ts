import assert from 'node:assert/strict'
import test from 'node:test'
import { encodeOsc, isAuthenticatedRequest, isControlCommand, isPlaybackEventPayload, isRemainingTimePayload, oscCommand, parseOsc } from '../src/main/controlProtocol.ts'

test('OSC packets round-trip supported values', () => {
  const packet = encodeOsc('/stadium-sound/test', ['track-1', 4, 0.75])
  const decoded = parseOsc(packet)
  assert.equal(decoded?.address, '/stadium-sound/test')
  assert.deepEqual(decoded?.args.slice(0, 2), ['track-1', 4])
  assert.ok(Math.abs(Number(decoded?.args[2]) - 0.75) < 0.0001)
})

test('OSC command parsing rejects invalid and out-of-range commands', () => {
  assert.deepEqual(oscCommand('/stadium-sound/volume', [0.5]), { type: 'volume', value: 0.5 })
  assert.equal(oscCommand('/stadium-sound/volume', [2]), null)
  assert.equal(oscCommand('/stadium-sound/track/play', ['']), null)
  assert.equal(parseOsc(Buffer.from('/not-padded')), null)
})

test('OSC command parsing covers playlist addresses', () => {
  assert.deepEqual(oscCommand('/stadium-sound/playlist/select', ['warmups']), { type: 'selectPlaylist', playlist: 'warmups' })
  assert.deepEqual(oscCommand('/stadium-sound/playlist/select', [2]), { type: 'selectPlaylist', playlist: 2 })
  assert.equal(oscCommand('/stadium-sound/playlist/select', ['']), null)
  assert.deepEqual(oscCommand('/stadium-sound/playlist/play', []), { type: 'playlistPlay' })
  assert.deepEqual(oscCommand('/stadium-sound/playlist/stop', []), { type: 'playlistStop' })
  assert.deepEqual(oscCommand('/stadium-sound/playlist/skip', []), { type: 'playlistSkip' })
  assert.deepEqual(oscCommand('/stadium-sound/playlist/shuffle', []), { type: 'playlistShuffle' })
})

test('OSC command parsing covers monitor-bus addresses', () => {
  assert.deepEqual(oscCommand('/stadium-sound/monitor/track/play', ['track-1']), { type: 'monitorPlay', trackId: 'track-1' })
  assert.equal(oscCommand('/stadium-sound/monitor/track/play', ['']), null)
  assert.deepEqual(oscCommand('/stadium-sound/monitor/stop', []), { type: 'monitorStop' })
})

test('playback event payload validation accepts only the documented shape', () => {
  assert.equal(isPlaybackEventPayload({ bus: 'main', event: 'ended', trackId: 'track-1' }), true)
  assert.equal(isPlaybackEventPayload({ bus: 'monitor', event: 'stopped', trackId: 'track-1' }), true)
  assert.equal(isPlaybackEventPayload({ bus: 'offstage', event: 'ended', trackId: 'track-1' }), false)
  assert.equal(isPlaybackEventPayload({ bus: 'main', event: 'paused', trackId: 'track-1' }), false)
  assert.equal(isPlaybackEventPayload({ bus: 'main', event: 'ended', trackId: '' }), false)
  assert.equal(isPlaybackEventPayload(undefined), false)
})

test('remaining-time payload validation accepts null or finite numbers only', () => {
  const valid = { remainingSeconds: 4.5, durationSeconds: 6, monitorRemainingSeconds: null, monitorDurationSeconds: null }
  assert.equal(isRemainingTimePayload(valid), true)
  assert.equal(isRemainingTimePayload({ remainingSeconds: null, durationSeconds: null, monitorRemainingSeconds: null, monitorDurationSeconds: null }), true)
  assert.equal(isRemainingTimePayload({ ...valid, remainingSeconds: Number.NaN }), false)
  assert.equal(isRemainingTimePayload({ ...valid, remainingSeconds: Infinity }), false)
  assert.equal(isRemainingTimePayload({ ...valid, remainingSeconds: undefined }), false)
  assert.equal(isRemainingTimePayload({ ...valid, durationSeconds: '6' }), false)
  assert.equal(isRemainingTimePayload(undefined), false)
  assert.equal(isRemainingTimePayload({}), false)
})

test('runtime command validation covers every supported shape', () => {
  assert.equal(isControlCommand({ type: 'stop' }), true)
  assert.equal(isControlCommand({ type: 'play', trackId: 'abc' }), true)
  assert.equal(isControlCommand({ type: 'selectBank', bank: 1 }), true)
  assert.equal(isControlCommand({ type: 'volume', value: Number.NaN }), false)
  assert.equal(isControlCommand(undefined), false)
  assert.equal(isControlCommand({ type: 'selectPlaylist', playlist: 'warmups' }), true)
  assert.equal(isControlCommand({ type: 'selectPlaylist', playlist: 0 }), false)
  assert.equal(isControlCommand({ type: 'selectPlaylist', playlist: '' }), false)
  assert.equal(isControlCommand({ type: 'playlistPlay' }), true)
  assert.equal(isControlCommand({ type: 'playlistStop' }), true)
  assert.equal(isControlCommand({ type: 'playlistSkip' }), true)
  assert.equal(isControlCommand({ type: 'playlistShuffle' }), true)
  assert.equal(isControlCommand({ type: 'monitorPlay', trackId: 'abc' }), true)
  assert.equal(isControlCommand({ type: 'monitorPlay', trackId: '' }), false)
  assert.equal(isControlCommand({ type: 'monitorStop' }), true)
})

test('remote authentication requires both token and same-host WebSocket origin', () => {
  assert.equal(isAuthenticatedRequest('/?token=secret', '10.0.0.2:9001', 'secret'), true)
  assert.equal(isAuthenticatedRequest('/?token=wrong', '10.0.0.2:9001', 'secret'), false)
  assert.equal(isAuthenticatedRequest('/?token=secret', '10.0.0.2:9001', 'secret', 'http://10.0.0.2:9001'), true)
  assert.equal(isAuthenticatedRequest('/?token=secret', '10.0.0.2:9001', 'secret', 'https://evil.example'), false)
})

test('token comparison rejects mismatched lengths and a missing token without throwing', () => {
  assert.equal(isAuthenticatedRequest('/?token=short', '10.0.0.2:9001', 'a-much-longer-secret-token'), false)
  assert.equal(isAuthenticatedRequest('/', '10.0.0.2:9001', 'secret'), false)
})
