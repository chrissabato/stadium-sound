const dgram = require('dgram')
const { InstanceBase, Regex, InstanceStatus } = require('@companion-module/base')
const { encode, decode } = require('./osc')
const updateActions = require('./actions')
const updateFeedbacks = require('./feedbacks')

// -1 is the wire sentinel for "idle/unknown"; a malformed packet with no
// args would otherwise set state to `undefined` (packet.args[0] < 0 is false
// for undefined too), which isn't the same "nothing playing" null the
// remainingBelow/monitorRemainingBelow feedbacks check for.
function positiveNumberOrNull(value) {
	return typeof value === 'number' && value >= 0 ? value : null
}

// Internal state (and feedback thresholds) keep full float precision; only
// the displayed `remaining`/`duration` variables get rounded — a raw OSC
// float32 round-trip otherwise shows as e.g. 408.52899169921875.
function roundTenth(seconds) {
	return typeof seconds === 'number' ? Math.round(seconds * 10) / 10 : null
}

// A clock-style companion to the raw numeric variables, for buttons/text
// that want "6:48" instead of a bare float.
function formatClock(seconds) {
	if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return ''
	const total = Math.round(seconds)
	const h = Math.floor(total / 3600)
	const m = Math.floor((total % 3600) / 60)
	const s = total % 60
	const mm = h > 0 ? String(m).padStart(2, '0') : String(m)
	return (h > 0 ? `${h}:${mm}` : mm) + ':' + String(s).padStart(2, '0')
}

class StadiumSoundInstance extends InstanceBase {
	async init(config) {
		this.config = config
		this.state = {
			playing: '', bank: '', volume: 1, remaining: null, duration: null,
			monitorPlaying: '', monitorRemaining: null, monitorDuration: null,
			lastEventBus: '', lastEventType: '', lastEventTrackId: '', lastEventSeq: 0
		}
		this.catalog = { banks: [] }
		this.setVariableDefinitions({
			remaining: { name: 'Main bus: seconds remaining' },
			remaining_clock: { name: 'Main bus: time remaining (m:ss)' },
			duration: { name: 'Main bus: current track duration (seconds)' },
			duration_clock: { name: 'Main bus: current track duration (m:ss)' },
			monitor_playing: { name: 'Monitor bus: playing track id' },
			monitor_remaining: { name: 'Monitor bus: seconds remaining' },
			monitor_remaining_clock: { name: 'Monitor bus: time remaining (m:ss)' },
			monitor_duration: { name: 'Monitor bus: current track duration (seconds)' },
			monitor_duration_clock: { name: 'Monitor bus: current track duration (m:ss)' },
			// last_event_seq increments on every stop/end notification (even a
			// repeat of the same track/bus/type) — the one to point a
			// Companion Trigger's "variable changed" condition at, since the
			// other three can repeat the same value across two different events.
			last_event_bus: { name: 'Last stop/end event: bus' },
			last_event_type: { name: 'Last stop/end event: stopped or ended' },
			last_event_track_id: { name: 'Last stop/end event: track id' },
			last_event_seq: { name: 'Last stop/end event: change counter' }
		})
		this.pushVariables()
		this.openSocket()
		updateActions(this)
		updateFeedbacks(this)
	}
	pushVariables() {
		this.setVariableValues({
			remaining: roundTenth(this.state.remaining), remaining_clock: formatClock(this.state.remaining),
			duration: roundTenth(this.state.duration), duration_clock: formatClock(this.state.duration),
			monitor_playing: this.state.monitorPlaying,
			monitor_remaining: roundTenth(this.state.monitorRemaining), monitor_remaining_clock: formatClock(this.state.monitorRemaining),
			monitor_duration: roundTenth(this.state.monitorDuration), monitor_duration_clock: formatClock(this.state.monitorDuration),
			last_event_bus: this.state.lastEventBus, last_event_type: this.state.lastEventType,
			last_event_track_id: this.state.lastEventTrackId, last_event_seq: this.state.lastEventSeq
		})
	}
	recordEvent(bus, type, trackId) {
		this.state.lastEventBus = bus
		this.state.lastEventType = type
		this.state.lastEventTrackId = trackId || ''
		this.state.lastEventSeq += 1
	}
	async destroy() { clearInterval(this.pollTimer); this.socket?.close(); this.socket = null }
	async configUpdated(config) { this.config = config; clearInterval(this.pollTimer); this.socket?.close(); this.openSocket() }
	getConfigFields() { return [
		{ type: 'textinput', id: 'host', label: 'Stadium Sound computer IP', width: 8, default: '127.0.0.1', regex: Regex.IP },
		{ type: 'textinput', id: 'port', label: 'OSC UDP port', width: 4, default: '9000', regex: Regex.PORT },
		{ type: 'textinput', id: 'remotePort', label: 'Remote web port', width: 4, default: '9001', regex: Regex.PORT },
		{ type: 'textinput', id: 'token', label: 'Pairing token (from the remote URL)', width: 12, default: '' }
	] }
	openSocket() {
		this.updateStatus(InstanceStatus.Connecting)
		this.socket = dgram.createSocket('udp4')
		this.socket.on('error', (error) => { this.log('error', error.message); this.updateStatus(InstanceStatus.ConnectionFailure, error.message) })
		this.socket.on('message', (message) => {
			const packet = decode(message); if (!packet) return
			if (packet.address === '/stadium-sound/state/playing') this.state.playing = packet.args[0] || ''
			else if (packet.address === '/stadium-sound/state/bank') this.state.bank = packet.args[0] || ''
			else if (packet.address === '/stadium-sound/state/volume') this.state.volume = packet.args[0]
			else if (packet.address === '/stadium-sound/state/remaining') this.state.remaining = positiveNumberOrNull(packet.args[0])
			else if (packet.address === '/stadium-sound/state/duration') this.state.duration = positiveNumberOrNull(packet.args[0])
			else if (packet.address === '/stadium-sound/monitor/state/playing') this.state.monitorPlaying = packet.args[0] || ''
			else if (packet.address === '/stadium-sound/monitor/state/remaining') this.state.monitorRemaining = positiveNumberOrNull(packet.args[0])
			else if (packet.address === '/stadium-sound/monitor/state/duration') this.state.monitorDuration = positiveNumberOrNull(packet.args[0])
			else if (packet.address === '/stadium-sound/state/stopped') this.recordEvent('main', 'stopped', packet.args[0])
			else if (packet.address === '/stadium-sound/state/ended') this.recordEvent('main', 'ended', packet.args[0])
			else if (packet.address === '/stadium-sound/monitor/state/stopped') this.recordEvent('monitor', 'stopped', packet.args[0])
			else if (packet.address === '/stadium-sound/monitor/state/ended') this.recordEvent('monitor', 'ended', packet.args[0])
			else return
			this.pushVariables()
			this.checkAllFeedbacks()
		})
		this.socket.bind(0, () => {
			this.refreshState()
			this.pollTimer = setInterval(() => this.refreshState(), 3000)
		})
	}
	sendOsc(address, args = []) { this.socket?.send(encode(address, args), Number(this.config.port || 9000), this.config.host || '127.0.0.1') }
	async refreshState() {
		this.sendOsc('/stadium-sound/state/subscribe')
		try {
			const url = `http://${this.config.host || '127.0.0.1'}:${Number(this.config.remotePort || 9001)}/api/state?token=${encodeURIComponent(this.config.token || '')}`
			const response = await fetch(url, { signal: AbortSignal.timeout(2000) })
			if (!response.ok) throw new Error(`HTTP ${response.status}`)
			const state = await response.json()
			this.state.playing = state.playingTrackId || ''
			this.state.bank = state.selectedBankId || ''
			this.state.volume = state.masterVolume
			this.state.remaining = state.remainingSeconds ?? null
			this.state.duration = state.durationSeconds ?? null
			this.state.monitorPlaying = state.monitorPlayingTrackId || ''
			this.state.monitorRemaining = state.monitorRemainingSeconds ?? null
			this.state.monitorDuration = state.monitorDurationSeconds ?? null
			const signature = JSON.stringify(state.banks || [])
			if (signature !== this.catalogSignature) { this.catalogSignature = signature; this.catalog = { banks: state.banks || [] }; updateActions(this) }
			this.pushVariables()
			this.checkAllFeedbacks()
			this.updateStatus(InstanceStatus.Ok)
		} catch (error) {
			this.updateStatus(InstanceStatus.ConnectionFailure, `No authenticated response: ${error.message}`)
		}
	}
}

// @companion-module/base v2 dropped runEntrypoint() — the host process now
// imports this file and instantiates the default export itself.
module.exports = StadiumSoundInstance
