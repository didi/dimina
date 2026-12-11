import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import loader from '../src/core/loader'
import router from '../src/core/router'
import runtime from '../src/core/runtime'
import { PageModule } from '../src/instance/page/page-module'
import '../src/index'

describe('page startup protocol', () => {
	beforeEach(() => {
		runtime.instances = {}
		runtime.pageStates.clear()
		globalThis.DiminaServiceBridge.publish = vi.fn()
	})

	it('sends firstRender before initial data and waits for render attachment plus a real pageShow signal', () => {
		const calls = []
		const bridgeId = 'bridge-startup-order'
		const resourceLoadId = 'load-startup-order'
		const path = 'pages/startup-order/index'
		loader.staticModules[path] = new PageModule({
			onLoad: () => calls.push('page:onLoad'),
			onShow: () => calls.push('page:onShow'),
		}, {
			path,
			usingComponents: {},
		})

		try {
			globalThis.DiminaServiceBridge.onMessage({
				type: 'resourceLoaded',
				body: {
					bridgeId,
					pagePath: path,
					query: {},
					resourceLoadId,
					scene: 1001,
				},
			})

			const messages = globalThis.DiminaServiceBridge.publish.mock.calls.map(([, message]) => message)
			expect(messages).toHaveLength(2)
			expect(messages[0].type).toBe('firstRender')
			expect(messages[0].body.resourceLoadId).toBe(resourceLoadId)
			expect(messages[1].type).toBe(messages[0].body.pageId)
			expect(calls).toEqual([])

			globalThis.DiminaServiceBridge.onMessage({
				type: 'pageShow',
				body: { bridgeId },
			})
			expect(calls).toEqual([])

			globalThis.DiminaServiceBridge.onMessage({
				type: 'pageAttached',
				body: { bridgeId, moduleId: messages[0].body.pageId },
			})
			expect(calls).toEqual(['page:onLoad', 'page:onShow'])

			globalThis.DiminaServiceBridge.onMessage({
				type: 'pageUnload',
				body: { bridgeId },
			})
		}
		finally {
			delete loader.staticModules[path]
		}
	})
})

describe('tab switch page stack', () => {
	const stackId = 'tab-switch-test'
	const paths = new Map()
	const send = (type, body) => globalThis.DiminaServiceBridge.onMessage({ type, body })
	const currentRoutes = () => globalThis.getCurrentPages().map(page => page.route)

	function loadPage(bridgeId, { deferPageStack, ...lifetimes } = {}) {
		const pagePath = `pages/${bridgeId}/index`
		paths.set(bridgeId, pagePath)
		loader.staticModules[pagePath] = new PageModule(lifetimes, { path: pagePath, usingComponents: {} })
		send('resourceLoaded', { bridgeId, pagePath, query: {}, resourceLoadId: bridgeId, stackId, deferPageStack })
		const page = runtime.getPageInstance(bridgeId)
		send('pageAttached', { bridgeId, moduleId: page.__id__ })
		return page
	}

	beforeEach(() => {
		router.pushStack(stackId)
		vi.spyOn(globalThis.DiminaServiceBridge, 'publish').mockImplementation(() => {})
	})

	afterEach(() => {
		send('appShow', {})
		for (const [bridgeId, pagePath] of paths) {
			send('pageUnload', { bridgeId })
			delete loader.staticModules[pagePath]
		}
		paths.clear()
		router.popStack(stackId)
		vi.restoreAllMocks()
	})

	it('places a cold tab below pages pushed after its selection before the tab onLoad runs', () => {
		const snapshots = []
		loadPage('old-tab')
		send('tabSwitch', { bridgeId: 'cold-tab' })
		const detail = loadPage('new-detail')
		const cold = loadPage('cold-tab', {
			deferPageStack: true,
			onLoad: () => snapshots.push(currentRoutes()),
		})

		expect(snapshots).toEqual([[cold.route, detail.route]])
		send('pageUnload', { bridgeId: detail.bridgeId })
		expect(globalThis.getCurrentPages()).toEqual([cold])
	})

	it('drops the previous stack when an unloaded cold tab bridge is reused by a redirect', () => {
		const onUnload = vi.fn()
		const oldTab = loadPage('previous-tab', { onUnload })
		const bridgeId = 'reused-bridge'
		send('tabSwitch', { bridgeId })
		expect(globalThis.getCurrentPages()).toEqual([oldTab])

		send('pageUnload', { bridgeId })
		const replacement = loadPage(bridgeId)

		expect(globalThis.getCurrentPages()).toEqual([replacement])
		expect(runtime.getPageInstance(oldTab.bridgeId)).toBe(oldTab)
		expect(onUnload).not.toHaveBeenCalled()
	})

	it('cancels a failed cold tab without dropping pages pushed while it loaded', () => {
		vi.spyOn(console, 'error').mockImplementation(() => {})
		const oldTab = loadPage('previous-tab')
		const bridgeId = 'failed-tab'
		send('tabSwitch', { bridgeId })
		const detail = loadPage('new-detail')

		send('resourceLoadFailed', { bridgeId, deferPageStack: true, errors: ['render load failed'] })

		expect(globalThis.getCurrentPages()).toEqual([detail])
		expect(runtime.getPageInstance(oldTab.bridgeId)).toBe(oldTab)
	})

	it('keeps a superseded cold tab outside the stack and can select its cached instance in the background', () => {
		loadPage('initial-tab')
		send('tabSwitch', { bridgeId: 'superseded-tab' })
		send('tabSwitch', { bridgeId: 'selected-tab' })
		const selected = loadPage('selected-tab', { deferPageStack: true })
		const onShow = vi.fn(() => currentRoutes())
		const standby = loadPage('superseded-tab', { deferPageStack: true, onShow })
		expect(globalThis.getCurrentPages()).toEqual([selected])

		send('appHide', {})
		send('tabSwitch', { bridgeId: 'superseded-tab' })
		expect(globalThis.getCurrentPages()).toEqual([standby])
		expect(onShow).not.toHaveBeenCalled()
		send('appShow', {})
		send('pageShow', { bridgeId: 'superseded-tab' })
		expect(onShow).toHaveReturnedWith([standby.route])
	})
})
