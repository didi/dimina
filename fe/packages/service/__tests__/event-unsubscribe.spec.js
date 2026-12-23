import { beforeEach, describe, expect, it, vi } from 'vitest'

let wx, bridge, callback
const last = () => bridge.invoke.mock.lastCall[0].body
const deliver = (id, args = {}) => bridge.onMessage({ type: 'triggerCallback', body: { id, args } })
const failNextSend = () => bridge.invoke.mockImplementationOnce(() => { throw new Error('bridge unavailable') })

beforeEach(async () => {
	vi.resetModules()
	bridge = globalThis.DiminaServiceBridge = { invoke: vi.fn(), publish: vi.fn() }
	const api = await import('../src/api/index.js')
	await import('../src/index.js')
	api.registerEnumerableApiNames(['onCustomChanged', 'onStandalone'])
	api.registerEnumerableApiNames(['offCustomChanged'])
	wx = api.default
	callback = (await import('@dimina/common')).callback
})

it('defers menu subscriptions added during dispatch until the next update', () => {
	const listener = vi.fn(() => {
		// Bound the loop even when running against a live Set iterator.
		if (listener.mock.calls.length >= 4) return
		wx.offMenuButtonBoundingClientRectWeightChange(listener)
		wx.onMenuButtonBoundingClientRectWeightChange(listener)
	})
	wx.onMenuButtonBoundingClientRectWeightChange(listener)
	const resize = () => bridge.onMessage({ type: 'hostEnvUpdate', body: { menuRect: { width: 88 } } })
	resize()
	expect(listener).toHaveBeenCalledOnce()
	resize()
	expect(listener).toHaveBeenCalledTimes(2)
})

it('removes login listeners by identity, or all when omitted', () => {
	const first = vi.fn(), second = vi.fn()
	const notify = () => bridge.onMessage({ type: 'notifyLoginStatusChanged', body: { loggedIn: true } })
	wx.onLoginStatusChanged(first)
	wx.onLoginStatusChanged(second)
	notify()
	wx.offLoginStatusChanged(first)
	wx.offLoginStatusChanged(first)
	notify()
	wx.offLoginStatusChanged()
	notify()
	expect(first).toHaveBeenCalledOnce()
	expect(second).toHaveBeenCalledTimes(2)
})

describe('callback subscriptions', () => {
	it('cancels memory warnings by their original host IDs without affecting other listeners', () => {
		const first = vi.fn(), second = vi.fn()
		const before = Object.keys(callback.callbacks)
		wx.offMemoryWarning(first)
		expect(bridge.invoke).not.toHaveBeenCalled()
		wx.onMemoryWarning(first)
		const old = last().params.success
		expect(last().params).toStrictEqual({ success: expect.any(String) })
		wx.onMemoryWarning(second)
		const other = last().params.success
		expect(other).not.toBe(old)
		wx.offMemoryWarning(first)
		expect(last().name).toBe('offMemoryWarning')
		expect(last().params).toStrictEqual({ success: old })
		deliver(old, 1)
		deliver(other, 1)
		wx.offMemoryWarning(second)
		expect(last().params).toStrictEqual({ success: other })
		wx.onMemoryWarning(first)
		const current = last().params.success
		deliver(old, 2)
		deliver(other, 2)
		deliver(current, 3)
		wx.offMemoryWarning()
		expect(last().params).toBeUndefined()
		deliver(current, 4)
		expect(first.mock.calls).toEqual([[3]])
		expect(second.mock.calls).toEqual([[1]])
		expect(Object.keys(callback.callbacks)).toEqual(before)
	})

	it('keeps the custom host wire format, invalidates old deliveries and never allocates on off', () => {
		const listener = vi.fn()
		const on = wx.onCustomChanged, off = wx.offCustomChanged
		const before = Object.keys(callback.callbacks)
		off(listener)
		expect(bridge.invoke).not.toHaveBeenCalled()
		on(listener)
		const old = last().params.success
		expect(last().params).toStrictEqual({ success: expect.any(String) })
		deliver(old, 1)
		off(listener)
		expect(last()).toMatchObject({ name: 'offCustomChanged', params: { success: old } })
		on(listener)
		const current = last().params.success
		deliver(old, 2)
		deliver(current, 3)
		off()
		expect(last().params).toBeUndefined()
		deliver(current, 4)
		expect(listener.mock.calls).toEqual([[1], [3]])
		expect(Object.keys(callback.callbacks)).toEqual(before)
	})
})

it('isolates callbacks shared between events and preserves ordinary custom API calls', () => {
	const listener = vi.fn()
	wx.onMemoryWarning(listener)
	const id = last().params.success
	wx.onCustomChanged(listener)
	const other = last().params.success
	wx.offMemoryWarning()
	deliver(id, 1)
	deliver(other, 2)
	expect(listener.mock.calls).toEqual([[2]])
	wx.offCustomChanged(listener)
	wx.onCustomChanged({ topic: 'business', success: listener })
	expect(last().params).toMatchObject({ topic: 'business', success: expect.any(String) })
	deliver(last().params.success, 3)
	wx.onStandalone(listener)
	deliver(last().params.success, 4)
	expect(listener.mock.calls).toEqual([[2], [3], [4]])
})

it.each(['NetworkStatusChange', 'MemoryWarning', 'LocationChange', 'WindowResize', 'LocalServiceFound',
	'BluetoothDeviceFound', 'BLEMTUChange', 'UserCaptureScreen', 'CustomChanged'])(
	'retries a failed %s cancellation without reviving the local callback', (event) => {
		const on = wx[`on${event}`], off = wx[`off${event}`]
		const fn = vi.fn()
		on(fn)
		const id = last().params.success
		failNextSend()
		expect(() => off(fn)).toThrow('bridge unavailable')
		const unsent = last()
		deliver(id)
		off(fn)
		expect(bridge.invoke).toHaveBeenCalledTimes(3)
		expect(last()).toEqual(unsent)
		on(fn)
		const current = last().params.success
		deliver(id)
		deliver(current)
		expect(fn).toHaveBeenCalledOnce()
		off(fn)
	})

it.each(['NetworkStatusChange', 'BluetoothDeviceFound', 'UserCaptureScreen', 'CustomChanged'])(
	'rolls back a failed %s registration, allowing the original function to retry', (event) => {
		const on = wx[`on${event}`], off = wx[`off${event}`]
		const fn = vi.fn()
		const before = Object.keys(callback.callbacks)
		failNextSend()
		expect(() => on(fn)).toThrow('bridge unavailable')
		expect(Object.keys(callback.callbacks)).toEqual(before)
		on(fn)
		expect(bridge.invoke).toHaveBeenCalledTimes(2)
		deliver(last().params.success)
		expect(fn).toHaveBeenCalledOnce()
		off(fn)
	})

it.each(['NetworkStatusChange', 'WindowResize'])(
	'does not attach listeners from a rejected %s registration to the next subscription', (event) => {
		const old = vi.fn(), current = vi.fn()
		const on = wx[`on${event}`]
		on(old)
		deliver(last().params.fail, { errMsg: 'subscribe failed' })
		on(current)
		deliver(last().params.success)
		expect(old).not.toHaveBeenCalled()
		expect(current).toHaveBeenCalledOnce()
	})

it('retries an unsent Bluetooth clear before new listeners can be registered', () => {
	const listener = vi.fn()
	wx.onBluetoothDeviceFound(listener)
	const first = last().params.success
	failNextSend()
	expect(() => wx.offBluetoothDeviceFound()).toThrow('bridge unavailable')
	wx.onBluetoothDeviceFound(listener)
	const current = last().params.success
	expect(bridge.invoke.mock.calls[2][0].body).toMatchObject({ name: 'offBluetoothDeviceFound', params: undefined })
	deliver(first)
	deliver(current)
	expect(listener).toHaveBeenCalledOnce()
})

it('finishes a failed socket unsubscribe before registering the same event again', () => {
	const socket = wx.createTCPSocket()
	const listener = vi.fn()
	socket.onMessage(listener)
	const id = last().params.success
	failNextSend()
	expect(() => socket.offMessage()).toThrow('bridge unavailable')
	socket.onMessage(listener)
	expect(bridge.invoke.mock.calls.map(([msg]) => msg.body.name)).toEqual([
		'TCPSocket.onMessage', 'TCPSocket.offMessage', 'TCPSocket.offMessage', 'TCPSocket.onMessage',
	])
	expect(bridge.invoke.mock.calls[2][0].body.params).toEqual({ socketId: socket.socketId, callbackId: id })
	deliver(id)
	deliver(last().params.success)
	expect(listener).toHaveBeenCalledOnce()
})
