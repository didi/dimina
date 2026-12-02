import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { canIUse } from '../src/api/core/base'
import { onError } from '../src/api/core/base/app-event'
import { nextTick } from '../src/api/core/ui/custom-component'
import { resetAppEvents } from '../src/core/app-events'

describe('canIUse', () => {
	beforeEach(() => {
		vi.stubGlobal('DiminaServiceBridge', { ...globalThis.DiminaServiceBridge, invoke: vi.fn() })
	})

	afterEach(() => vi.unstubAllGlobals())

	it('returns false for an omitted or empty schema and rejects other non-strings before passing them to the host', () => {
		expect(canIUse()).toBe(false)
		expect(canIUse('')).toBe(false)
		for (const schema of [null, 42, {}, ['nextTick']]) {
			expect(() => canIUse(schema)).toThrow('canIUse: schema should be a string')
		}
		expect(globalThis.DiminaServiceBridge.invoke).not.toHaveBeenCalled()
	})

	it('advertises the shared capability check and leaves host schemas to the bridge', () => {
		expect(canIUse('canIUse')).toBe(true)
		expect(canIUse('nextTick')).toBe(true)
		expect(globalThis.DiminaServiceBridge.invoke).not.toHaveBeenCalled()

		globalThis.DiminaServiceBridge.invoke.mockReturnValue(false)
		expect(canIUse('missing.object.argument')).toBe(false)
		expect(globalThis.DiminaServiceBridge.invoke).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
			body: expect.objectContaining({ name: 'canIUse', params: 'missing.object.argument' }),
		}))
	})
})

describe('wx.nextTick', () => {
	beforeEach(() => {
		resetAppEvents()
		vi.useFakeTimers()
	})

	afterEach(() => {
		vi.useRealTimers()
		vi.restoreAllMocks()
		resetAppEvents()
	})

	it('reports a callback error while draining the batch and defers callbacks queued from within it', () => {
		vi.spyOn(console, 'error').mockImplementation(() => {})
		const calls = []
		onError(message => calls.push(message))
		function first(...args) {
			calls.push(this === first, args.length)
			nextTick(() => calls.push('nested'))
			throw new Error('callback failed')
		}
		expect(nextTick(first)).toBeUndefined()
		nextTick(() => calls.push('second'))
		nextTick(null)
		calls.push('synchronous')

		vi.advanceTimersToNextTimer()
		expect(calls).toEqual(['synchronous', true, 0, expect.stringContaining('callback failed'), 'second'])
		vi.advanceTimersToNextTimer()
		expect(calls.at(-1)).toBe('nested')
	})
})
