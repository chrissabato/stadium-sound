module.exports = function (self) {
	self.setFeedbackDefinitions({
		playing: { name: 'Track is playing', type: 'boolean', defaultStyle: { bgcolor: 0x15803d, color: 0xffffff }, options: [{ id: 'trackId', type: 'textinput', label: 'Track ID', default: '' }], callback: (e) => self.state.playing === e.options.trackId },
		bank: { name: 'Bank is selected', type: 'boolean', defaultStyle: { bgcolor: 0x1d4ed8, color: 0xffffff }, options: [{ id: 'bankId', type: 'textinput', label: 'Bank ID', default: '' }], callback: (e) => self.state.bank === e.options.bankId },
		monitorPlaying: { name: 'Monitor bus is playing', type: 'boolean', defaultStyle: { bgcolor: 0x7c3aed, color: 0xffffff }, options: [{ id: 'trackId', type: 'textinput', label: 'Track ID', default: '' }], callback: (e) => self.state.monitorPlaying === e.options.trackId },
		// For a flashing warning a few seconds before a track runs out — the
		// underlying countdown is also exposed as the `remaining` variable for
		// Triggers/text that want the raw number instead of a boolean.
		remainingBelow: {
			name: 'Main bus time remaining is below',
			type: 'boolean',
			defaultStyle: { bgcolor: 0xb91c1c, color: 0xffffff },
			options: [{ id: 'seconds', type: 'number', label: 'Seconds', default: 5, min: 0, max: 3600 }],
			callback: (e) => self.state.remaining !== null && self.state.remaining <= Number(e.options.seconds)
		},
		monitorRemainingBelow: {
			name: 'Monitor bus time remaining is below',
			type: 'boolean',
			defaultStyle: { bgcolor: 0xb91c1c, color: 0xffffff },
			options: [{ id: 'seconds', type: 'number', label: 'Seconds', default: 5, min: 0, max: 3600 }],
			callback: (e) => self.state.monitorRemaining !== null && self.state.monitorRemaining <= Number(e.options.seconds)
		}
	})
}
