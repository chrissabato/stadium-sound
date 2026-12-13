const assert = require('node:assert/strict')
const test = require('node:test')
const { InstanceBase } = require('@companion-module/base')
const StadiumSoundInstance = require('../src/main.js')

// A minimal stand-in for Companion's real host-side instance context — just
// enough of `isInstanceContext`'s shape (id + _isInstanceContext) and the
// methods init() actually calls, so init() can run and be inspected without
// a real Companion host, a real UDP bind, or a real HTTP poll completing.
function makeContext() {
	const calls = { setVariableDefinitions: [], setActionDefinitions: [], setFeedbackDefinitions: [], setVariableValues: [] }
	return {
		context: {
			id: 'test-instance',
			_isInstanceContext: true,
			label: 'Stadium Sound',
			saveConfig: () => {},
			setActionDefinitions: (v) => calls.setActionDefinitions.push(v),
			setFeedbackDefinitions: (v) => calls.setFeedbackDefinitions.push(v),
			setPresetDefinitions: () => {},
			setVariableDefinitions: (v) => calls.setVariableDefinitions.push(v),
			setVariableValues: (v) => calls.setVariableValues.push(v),
			getVariableValue: () => undefined,
			checkAllFeedbacks: () => {},
			checkFeedbacks: () => {},
			checkFeedbacksById: () => {},
			subscribeActions: () => {},
			unsubscribeActions: () => {},
			unsubscribeFeedbacks: () => {},
			recordAction: () => {},
			oscSend: () => {},
			updateStatus: () => {}
		},
		calls
	}
}

test('init() calls setVariableDefinitions with an object, not an array (the v2 API)', async () => {
	const { context, calls } = makeContext()
	const instance = new StadiumSoundInstance(context)
	await instance.init({ host: '127.0.0.1', port: '9000', remotePort: '9001', token: '' })
	try {
		assert.equal(calls.setVariableDefinitions.length, 1)
		const definitions = calls.setVariableDefinitions[0]
		// This is exactly the v2 contract check @companion-module/base's own
		// setVariableDefinitions() throws on — assert it here too so a
		// regression is caught by `npm run check` instead of only at runtime
		// inside a real Companion host.
		assert.equal(Array.isArray(definitions), false, 'setVariableDefinitions must receive an object keyed by variableId, not an array')
		assert.ok(definitions && typeof definitions === 'object')
		for (const [variableId, definition] of Object.entries(definitions)) {
			assert.equal(typeof variableId, 'string')
			assert.equal(typeof definition.name, 'string', `variable "${variableId}" is missing a name`)
		}
	} finally {
		await instance.destroy()
	}
})

test('init() registers actions and feedbacks as plain objects keyed by id', async () => {
	const { context, calls } = makeContext()
	const instance = new StadiumSoundInstance(context)
	await instance.init({ host: '127.0.0.1', port: '9000', remotePort: '9001', token: '' })
	try {
		assert.equal(Array.isArray(calls.setActionDefinitions[0]), false)
		assert.equal(Array.isArray(calls.setFeedbackDefinitions[0]), false)
	} finally {
		await instance.destroy()
	}
})

test('duration/remaining variables are rounded to a tenth, with a m:ss clock companion', async () => {
	const { context, calls } = makeContext()
	const instance = new StadiumSoundInstance(context)
	await instance.init({ host: '127.0.0.1', port: '9000', remotePort: '9001', token: '' })
	try {
		// A real OSC float32 round-trip produces exactly this kind of long tail.
		instance.state.duration = 408.52899169921875
		instance.state.remaining = 5.994666666666666
		instance.pushVariables()
		const pushed = calls.setVariableValues[calls.setVariableValues.length - 1]
		assert.equal(pushed.duration, 408.5)
		assert.equal(pushed.duration_clock, '6:49')
		assert.equal(pushed.remaining, 6)
		assert.equal(pushed.remaining_clock, '0:06')

		instance.state.duration = null
		instance.state.remaining = null
		instance.pushVariables()
		const idle = calls.setVariableValues[calls.setVariableValues.length - 1]
		assert.equal(idle.duration, null)
		assert.equal(idle.duration_clock, '')
	} finally {
		await instance.destroy()
	}
})

test('instantiating with a non-context object is rejected by InstanceBase itself', () => {
	assert.throws(() => new StadiumSoundInstance({}))
	assert.ok(InstanceBase) // sanity: the real base class is what's enforcing this
})
