import { modDefine } from '@dimina/common'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import loader from '../src/core/loader'
import '../src/index'

function load(pagePath) {
	globalThis.DiminaServiceBridge.onMessage({
		type: 'loadResource',
		body: { appId: 'demo', bridgeId: 'bridge', pagePath, root: 'main', resourceLoadId: 'load', runtimeType: 'miniProgram' },
	})
}

describe('service module startup', () => {
	beforeEach(() => {
		globalThis.DiminaServiceBridge.invoke = vi.fn()
	})

	it('allows top-level worklet destructuring without advertising worklet support', () => {
		const { shared } = wx.worklet
		expect(shared).toBeUndefined()
		expect(wx.worklet).toBe(wx.worklet)
		expect(Object.keys(wx)).not.toContain('worklet')
		expect(wx.canIUse('worklet')).toBe(false)
		expect(wx.canIUse('worklet.shared')).toBe(false)
		expect(wx.unknownNamespace).toBeUndefined()
	})

	it('allows a partial worklet polyfill without advertising a native implementation', () => {
		try {
			wx.worklet ??= {}
			wx.worklet.shared ??= value => ({ value })
			expect(wx.worklet.shared(42)).toEqual({ value: 42 })
			expect(wx.canIUse('worklet.shared')).toBe(false)
			expect(Object.keys(wx)).not.toContain('worklet')
		}
		finally {
			delete wx.worklet.shared
		}
	})

	it('only sends a short public description of a thrown object to the host', () => {
		const error = { errMsg: 'bad option', token: 'private', stack: 'private stack' }
		const onError = vi.fn()
		wx.onError(onError)
		try {
			modDefine('pages/private', () => { throw error })
			load('pages/private')
			expect(globalThis.DiminaServiceBridge.invoke.mock.calls[0][0].body.errors).toEqual(['Failed to load pages/private: bad option'])
			expect(onError).toHaveBeenCalledExactlyOnceWith('private stack')
		}
		finally {
			wx.offError(onError)
		}
	})

	it('never serializes arbitrary objects or forwards unbounded strings to the host', () => {
		const error = { data: 'private', message: { value: 'private' } }
		modDefine('pages/opaque', () => { throw error })
		modDefine('pages/verbose', () => { throw new Error('x'.repeat(4000)) })
		load('pages/opaque')
		load('pages/verbose')
		const calls = globalThis.DiminaServiceBridge.invoke.mock.calls
		expect(calls[0][0].body.errors).toEqual(['Failed to load pages/opaque: Unknown module error'])
		const text = calls[1][0].body.errors[0]
		expect(text).toContain('Error: xxx')
		expect(text.length).toBeLessThan(1100)
	})

	it.each(['invalid input', Object.freeze(new TypeError('invalid input'))])('tracks siblings throwing the same value (%#)', (error) => {
		const page = 'pages/repeat-' + typeof error
		modDefine(page + '/optional', () => { throw error })
		modDefine(page + '/required', () => { throw error })
		modDefine(page, (require) => {
			try { require(page + '/optional') }
			catch {}
			require(page + '/required')
		})
		load(page)
		expect(globalThis.DiminaServiceBridge.invoke.mock.calls[0][0].body.errors[0]).toContain(`${page} (${page}/required)`)
	})

	it('rolls back only failed page and component registrations, even for caught failures', () => {
		const page = 'pages/retry'
		let attempt = 0
		let kept = 0
		modDefine('cards/kept', () => {
			globalThis.__extraInfo = { path: 'cards/kept', usingComponents: {} }
			Component({ data: { count: ++kept } })
		})
		modDefine('cards/retry', () => {
			globalThis.__extraInfo = { path: 'cards/retry', usingComponents: {} }
			Component({ data: { attempt } })
			if (attempt === 1) throw new Error('late component error')
		})
		modDefine(page, (require) => {
			attempt++
			try { require('cards/retry') }
			catch {}
			globalThis.__extraInfo = { path: page, usingComponents: { kept: 'cards/kept' } }
			Page({ data: { attempt } })
			if (attempt === 1) throw new Error('late page error')
		})
		load(page)
		expect(loader.getModuleByPath(page)).toBeUndefined()
		expect(loader.getModuleByPath('cards/retry')).toBeUndefined()
		load(page)
		expect(loader.getModuleByPath(page).moduleInfo.data.attempt).toBe(2)
		expect(loader.getModuleByPath('cards/retry').moduleInfo.data.attempt).toBe(2)
		expect(loader.getModuleByPath('cards/kept').moduleInfo.data.count).toBe(1)
		expect(kept).toBe(1)
	})

	it('reports the failing component, preserves onError, and allows retry', () => {
		const pagePath = 'pages/start'
		const component = 'cards/item'
		const error = Object.freeze(new TypeError('bad option'))
		const onError = vi.fn()
		wx.onError(onError)
		let first = true
		modDefine(component, () => {
			if (first) throw error
			globalThis.__extraInfo = { path: component, usingComponents: {} }
			Component({})
		})
		modDefine(pagePath, () => {
			globalThis.__extraInfo = { path: pagePath, usingComponents: { item: component } }
			Page({})
		})
		try {
			load(pagePath)
			expect(globalThis.DiminaServiceBridge.invoke).toHaveBeenCalledExactlyOnceWith({
				type: 'serviceResourceLoadFailed', target: 'service',
				body: { bridgeId: 'bridge', resourceLoadId: 'load', pagePath, errors: [expect.stringMatching(/pages\/start.*cards\/item.*TypeError: bad option/)] },
			})
			expect(onError).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('bad option'))
			first = false
			load(pagePath)
			expect(globalThis.DiminaServiceBridge.invoke).toHaveBeenLastCalledWith({
				type: 'serviceResourceLoaded', target: 'service', body: { bridgeId: 'bridge', resourceLoadId: 'load' },
			})
		}
		finally {
			wx.offError(onError)
		}
	})

	it('reports only the uncaught dependency when a previous require was handled', () => {
		modDefine('helpers/optional', () => { throw new Error('optional') })
		// eslint-disable-next-line no-throw-literal -- A third-party module may throw a primitive.
		modDefine('helpers/required', () => { throw 'invalid input' })
		modDefine('pages/nested', (require) => {
			try { require('helpers/optional') }
			catch {}
			require('helpers/required')
		})
		load('pages/nested')
		expect(globalThis.DiminaServiceBridge.invoke).toHaveBeenCalledWith(expect.objectContaining({
			type: 'serviceResourceLoadFailed',
			body: expect.objectContaining({ errors: [expect.stringMatching(/pages\/nested.*helpers\/required.*invalid input/)] }),
		}))
	})
})
