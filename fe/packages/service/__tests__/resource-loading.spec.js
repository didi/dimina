import { modDefine, modRequire } from '@dimina/common'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import loader from '../src/core/loader'
import '../src/index'

function load(pagePath, bridgeId = 'bridge') {
	globalThis.DiminaServiceBridge.onMessage({
		type: 'loadResource',
		body: { appId: 'demo', bridgeId, pagePath, root: 'main', resourceLoadId: 'load', runtimeType: 'miniProgram' },
	})
}

describe('service module startup', () => {
	beforeEach(() => {
		globalThis.DiminaServiceBridge.invoke = vi.fn()
	})

	it('registers a page through a helper after loading nested components', () => {
		const page = 'pages/metadata'
		const card = 'cards/metadata'
		const helper = 'helpers/register-page'
		modDefine(card, () => Component({}), { component: true, configuredStyleIsolation: 'shared' })
		modDefine(helper, () => Page({ data: { ready: true } }))
		modDefine(page, (require) => {
			require(card)
			require(helper)
		}, { usingComponents: { card }, pureDataPattern: '^private' })

		load(page)
		expect(loader.getModuleByPath(page)?.usingComponents).toEqual({ card })
		expect(loader.getModuleByPath(page).moduleInfo.options.pureDataPattern).toEqual(/^private/)
		expect(loader.getModuleByPath(helper)).toBeUndefined()
		expect(loader.getModuleByPath(card).getProps().__diminaMeta.styleIsolation).toBe('shared')
	})

	it('keeps registration attached to each page across import and Promise callbacks', async () => {
		const first = 'pages/import-registration'
		const second = 'pages/promise-registration'
		const registered = Promise.withResolvers()
		modDefine('helpers/lazy-register', (require, module) => {
			module.exports.mount = () => Page({ data: { label: 'first' } })
		})
		modDefine(first, (require) => {
			require.import('helpers/lazy-register').then(helper => helper.mount()).catch(registered.reject)
		}, { pureDataPattern: '^first' })
		modDefine(second, () => {
			Promise.resolve().then(() => Page({ data: { label: 'second' } })).then(registered.resolve, registered.reject)
		}, { pureDataPattern: '^second' })
		load(first, 'one')
		load(second, 'two')
		await registered.promise
		expect(loader.getModuleByPath(first).moduleInfo.data.label).toBe('first')
		expect(loader.getModuleByPath(first).moduleInfo.options.pureDataPattern).toEqual(/^first/)
		expect(loader.getModuleByPath(second).moduleInfo.data.label).toBe('second')
		expect(loader.getModuleByPath(second).moduleInfo.options.pureDataPattern).toEqual(/^second/)
	})

	it.each(['resourceLoadFailed', 'pageUnload'])('discards aborted registrations and resumes queued loads after %s', async (type) => {
		const page = 'pages/aborted-' + type
		const dropped = page + '/dropped'
		const next = page + '/next'
		modDefine(page, () => {}, {})
		modDefine(dropped, () => Page({}), {})
		modDefine(next, () => Page({}), {})
		load(page, 'aborted')
		load(dropped, 'dropped')
		load(next, 'next')
		const send = (bridgeId, pagePath, resourceLoadId) => globalThis.DiminaServiceBridge.onMessage({
			type, body: { bridgeId, pagePath, resourceLoadId },
		})
		send('aborted', page, 'stale')
		await Promise.resolve()
		expect(loader.getModuleByPath(next)).toBeUndefined()
		send('dropped', dropped, 'load')
		send('aborted', page, 'load')
		await Promise.resolve()
		expect(() => Page({})).toThrow('outside a module registration')
		expect(loader.getModuleByPath(page)).toBeUndefined()
		expect(loader.getModuleByPath(dropped)).toBeUndefined()
		expect(loader.getModuleByPath(next)).toBeDefined()
	})

	it('registers an asynchronous page again when only its JSON changes', async () => {
		const page = 'pages/async-update'
		let ready
		const factory = () => {
			ready = Promise.resolve().then(() => Page({}))
		}
		for (const pureDataPattern of ['^before', '^after']) {
			modDefine(page, factory, { pureDataPattern })
			load(page)
			await ready
			expect(loader.getModuleByPath(page).moduleInfo.options.pureDataPattern.source).toBe(pureDataPattern)
		}
	})

	it.each([false, true])('keeps an old component in a new page under its own path (delegated: %s)', (delegated) => {
		const page = 'pages/mixed-versions-' + delegated
		const card = 'cards/legacy-' + delegated
		const register = () => Component({ properties: { title: String } })
		modDefine(card + '/register', register)
		modDefine(card, (require) => {
			globalThis.__extraInfo = { path: card, component: true }
			if (delegated) require(card + '/register')
			else register()
		})
		modDefine(page, () => Page({}), { usingComponents: { card } })
		try {
			load(page)
			expect(loader.getModuleByPath(page)?.usingComponents).toEqual({ card })
			expect(loader.getModuleByPath(card)?.isComponent).toBe(true)
			expect(loader.getPropsByPath({ card })[card].title.type).toEqual(['s'])
		}
		finally {
			delete globalThis.__extraInfo
		}
	})

	it('rolls back delegated registration and retries the helper without replaying independent entries', () => {
		const card = 'cards/delegated'
		const child = 'cards/independent'
		const attempts = vi.fn()
		const nested = vi.fn()
		let fail = true
		modDefine(card, () => Component({ data: { version: 1 } }), { component: true })
		modRequire(card)
		const first = loader.getModuleByPath(card)
		modDefine(child, () => {
			nested()
			Component({})
		}, { component: true })
		modDefine('helpers/register-card', () => {
			attempts()
			Component({ data: { version: 2 } })
		})
		modDefine('helpers/load-card', require => require('helpers/register-card'))
		modDefine(card, (require) => {
			require('helpers/load-card')
			if (fail) throw new Error('late card error')
		}, { component: true, usingComponents: { child } })
		expect(() => modRequire(card)).toThrow('late card error')
		expect(loader.getModuleByPath(card)).toBe(first)
		fail = false
		modRequire(card)
		expect(loader.getModuleByPath(card).moduleInfo.data.version).toBe(2)
		expect(attempts).toHaveBeenCalledTimes(2)
		expect(nested).toHaveBeenCalledTimes(1)
	})

	it('rolls back a failed top-level dynamic import of a legacy component', async () => {
		const card = 'cards/dynamic-legacy'
		modDefine(card, () => Component({}), { component: true })
		modRequire(card)
		const first = loader.getModuleByPath(card)
		modDefine(card, () => {
			globalThis.__extraInfo = { path: card, component: true }
			Component({ data: { version: 2 } })
			throw new Error('legacy failure')
		})
		try {
			await expect(modRequire.import(card)).rejects.toThrow('legacy failure')
			expect(loader.getModuleByPath(card)).toBe(first)
		}
		finally {
			delete globalThis.__extraInfo
		}
	})

	it.each(['Page', 'Component'])('isolates cached %s definitions on rollback and JSON removal', (kind) => {
		const id = 'shared/' + kind
		const options = id + '/options'
		const definition = { options: { pureDataPattern: /^original/ } }
		modDefine(options, (require, module) => { module.exports = definition })
		let fail = false
		const factory = (require) => {
			globalThis[kind](require(options))
			if (fail) throw new Error('failed replacement')
		}
		modDefine(id, factory, { pureDataPattern: '^one' })
		modRequire(id)
		const first = loader.getModuleByPath(id)
		expect(first.moduleInfo.options.pureDataPattern).toEqual(/^one/)
		fail = true
		modDefine(id, factory, { pureDataPattern: '^two' })
		expect(() => modRequire(id)).toThrow('failed replacement')
		expect(loader.getModuleByPath(id)).toBe(first)
		expect(first.moduleInfo.options.pureDataPattern).toEqual(/^one/)
		fail = false
		modDefine(id, factory, {})
		modRequire(id)
		expect(loader.getModuleByPath(id).moduleInfo.options.pureDataPattern).toEqual(/^original/)
		expect(definition.options.pureDataPattern).toEqual(/^original/)
	})

	it('refreshes changed nested components on cached pages without replaying pages or failed replacements', () => {
		const page = 'pages/warm'
		const parent = 'cards/warm-parent'
		const child = 'cards/warm-child'
		const childFactory = vi.fn(() => Component({}))
		const pageFactory = vi.fn(() => Page({}))
		modDefine(page, pageFactory, { usingComponents: { parent } })
		modDefine(parent, () => Component({}), { component: true, usingComponents: { child } })
		const define = pureDataPattern => modDefine(child, childFactory, { component: true, pureDataPattern })
		const pattern = () => loader.getPropsByPath({ parent })[child].__diminaMeta.pureDataPattern[0]
		define('^first')
		load(page)
		expect(pattern()).toBe('^first')
		define('^second')
		load(page)
		expect(pattern()).toBe('^second')
		childFactory.mockImplementationOnce(() => {
			Component({})
			throw new Error('invalid child')
		})
		define('^failed')
		load(page)
		expect(globalThis.DiminaServiceBridge.invoke).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'serviceResourceLoadFailed' }))
		load(page)
		expect(pattern()).toBe('^second')
		expect(pageFactory).toHaveBeenCalledTimes(1)
		expect(childFactory).toHaveBeenCalledTimes(3)
	})

	it('refreshes changed registration metadata and rolls back a failed replacement', () => {
		const id = 'pages/redefined'
		let fail = false
		const factory = () => {
			Page({})
			if (fail) throw new Error('failed replacement')
		}
		const define = pattern => modDefine(id, factory, { pureDataPattern: pattern })
		define('^first')
		load(id)
		const first = loader.getModuleByPath(id)
		expect(first?.moduleInfo.options.pureDataPattern).toEqual(/^first/)
		define('^first')
		load(id)
		expect(loader.getModuleByPath(id)).toBe(first)
		fail = true
		define('^next')
		load(id)
		expect(globalThis.DiminaServiceBridge.invoke).toHaveBeenLastCalledWith(expect.objectContaining({
			type: 'serviceResourceLoadFailed',
		}))
		expect(loader.getModuleByPath(id)).toBe(first)
		fail = false
		load(id)
		expect(loader.getModuleByPath(id).moduleInfo.options.pureDataPattern).toEqual(/^next/)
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
