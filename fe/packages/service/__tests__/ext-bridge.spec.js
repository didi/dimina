import { beforeEach, describe, expect, it, vi } from 'vitest'
import { callback } from '@dimina/common'
import wx from '../src/api/index.js'
import '../src/index.js'

const status = { module: 'UserModule', event: 'onStatusChange' }
const eventName = 'UserModule_onStatusChange'
const invoke = vi.fn()

function lastRequest() {
	return invoke.mock.calls.at(-1)[0].body
}

function deliver(id, args) {
	globalThis.DiminaServiceBridge.onMessage({ type: 'triggerCallback', body: { id, args } })
}

describe('extension event subscriptions', () => {
	beforeEach(() => {
		invoke.mockReset()
		globalThis.DiminaServiceBridge.invoke = invoke
	})

	it('sends only the event id on cancellation and drops queued callbacks', () => {
		const listener = vi.fn()
		const before = Object.keys(callback.callbacks)
		wx.extOnBridge({ ...status, callBack: listener })
		const { name, params } = lastRequest()
		expect(name).toBe(eventName)
		expect(params).toMatchObject({ evtId: eventName, success: expect.any(String) })
		deliver(params.success, 1)
		deliver(params.success, 2)
		expect(listener.mock.calls).toEqual([[1], [2]])

		expect(wx.extOffBridge(status)).toBeUndefined()
		expect(lastRequest().name).toBe(eventName)
		expect(lastRequest().extBridge).toBeUndefined()
		expect(lastRequest().params).toStrictEqual({ evtId: eventName })
		expect(Object.keys(callback.callbacks)).toEqual(before)
		deliver(params.success, 3)
		expect(listener).toHaveBeenCalledTimes(2)
	})

	it('isolates subscriptions that share a function and never treats off as a new listener', () => {
		const listener = vi.fn()
		const other = { ...status, module: 'OtherModule' }
		wx.extOnBridge({ ...status, callBack: listener })
		const first = lastRequest().params.success
		wx.extOnBridge({ ...other, callBack: listener })
		const second = lastRequest().params.success
		wx.extOffBridge({ ...status, callBack: listener })
		expect(lastRequest().params).toStrictEqual({ evtId: eventName })
		wx.extOffBridge(status)
		deliver(first, 'late')
		deliver(second, 'active')
		expect(listener.mock.calls).toEqual([['active']])
		wx.extOffBridge(other)
	})

	it('ignores stale deliveries after replacement and immediate re-subscription', () => {
		const listener = vi.fn()
		const subscribe = () => {
			wx.extOnBridge({ ...status, callBack: listener })
			return lastRequest().params.success
		}
		const replaced = subscribe()
		const cancelled = subscribe()
		wx.extOffBridge(status)
		const current = subscribe()
		deliver(replaced, 1)
		deliver(cancelled, 2)
		deliver(current, 3)
		expect(listener.mock.calls).toEqual([[3]])
		wx.extOffBridge(status)
	})

	it('stops a one-shot subscription without cancelling a new listener registered inside the callback', () => {
		const next = vi.fn()
		const listener = vi.fn(() => wx.extOnBridge({ ...status, callBack: next }))
		wx.extOnBridge({ ...status, callBack: listener, isSustain: false })
		const first = lastRequest().params.success
		deliver(first, 'first')
		expect(invoke.mock.calls[1][0].body.params).toStrictEqual({ evtId: eventName })
		const current = lastRequest().params.success
		deliver(first, 'late')
		deliver(current, 'next')
		expect(listener).toHaveBeenCalledOnce()
		expect(next.mock.calls).toEqual([['next']])
		wx.extOffBridge(status)
	})

	it('preserves the active listener if sending a replacement throws', () => {
		const listener = vi.fn()
		wx.extOnBridge({ ...status, callBack: listener })
		const first = lastRequest().params.success
		const before = Object.keys(callback.callbacks)
		invoke.mockImplementationOnce(() => { throw new Error('bridge down') })
		expect(() => wx.extOnBridge({ ...status, callBack: vi.fn() })).toThrow('bridge down')
		expect(Object.keys(callback.callbacks)).toEqual(before)
		deliver(first, 'active')
		expect(listener.mock.calls).toEqual([['active']])
		wx.extOffBridge(status)
	})
})
