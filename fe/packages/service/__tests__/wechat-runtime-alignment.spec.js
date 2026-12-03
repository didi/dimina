import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { canIUse } from '../src/api/core/base'
import { offThemeChange, onThemeChange, getSystemInfo } from '../src/api/core/base/system'
import { resetAppEvents } from '../src/core/app-events'
import hostEnv from '../src/core/host-env'
import runtime from '../src/core/runtime'
import { resetUpdateQueues } from '../src/core/update-queue'
import { filterData } from '../src/core/utils'
import { App } from '../src/instance/app/app'
import { Component } from '../src/instance/component/component'
import { ComponentModule } from '../src/instance/component/component-module'
import { Page } from '../src/instance/page/page'
import { PageModule } from '../src/instance/page/page-module'

describe('WeChat Page / Component / App runtime alignment', () => {
	const bridgeId = 'bridge-alignment'
	let sentMessages

	beforeEach(() => {
		sentMessages = []
		resetUpdateQueues()
		resetAppEvents()
		hostEnv.reset()
		runtime.instances = {}
		globalThis.DiminaServiceBridge.publish = vi.fn((_id, msg) => {
			sentMessages.push(msg)
			return Promise.resolve()
		})
		globalThis.DiminaServiceBridge.invoke = vi.fn()
	})

	afterEach(() => {
		delete runtime.instances[bridgeId]
		offThemeChange()
		vi.restoreAllMocks()
	})

	it('sets this.options on Page and Component-constructed pages without colliding with Page options metadata', () => {
		const pageModule = new PageModule({
			options: { pureDataPattern: /^_/ },
			data: { _secret: 1, title: 'hi' },
		}, { path: 'pages/detail/index', usingComponents: {} })
		const page = new Page(pageModule, {
			bridgeId,
			moduleId: 'page-1',
			path: 'pages/detail/index',
			query: { id: '42', tab: 'info' },
		})
		page.init()
		expect(page.options).toEqual({ id: '42', tab: 'info' })

		const compPageModule = new ComponentModule({
			data: { ok: true },
		}, { component: false, usingComponents: {} })
		const compPage = new Component(compPageModule, {
			bridgeId,
			moduleId: 'comp-page-1',
			path: 'pages/comp/index',
			query: { mode: 'edit' },
		})
		compPage.init()
		expect(compPage.options).toEqual({ mode: 'edit' })
	})

	it('populates Component-constructed page properties from URL-decoded route query and fires observers before onLoad', () => {
		const trace = []
		const compPageModule = new ComponentModule({
			properties: {
				id: {
					type: Number,
					value: 0,
					observer(val, oldVal) {
						trace.push(['propObserver:id', val, oldVal])
					},
				},
				title: {
					type: String,
					value: 'default',
				},
			},
			observers: {
				'id, title'(id, title) {
					trace.push(['observer', id, title])
				},
			},
			lifetimes: {
				created() {
					trace.push(['created', this.data.id, this.data.title])
				},
				attached() {
					trace.push(['attached', this.data.id, this.data.title])
				},
			},
			methods: {
				onLoad(query) {
					trace.push(['onLoad', query, this.data.id, this.data.title])
				},
			},
		}, { component: false, usingComponents: {} })

		const compPage = new Component(compPageModule, {
			bridgeId,
			moduleId: 'comp-page-query',
			path: 'pages/comp/index',
			query: { id: '99', title: 'hello%20world' },
		})
		compPage.init()

		expect(compPage.data.id).toBe(99)
		expect(compPage.data.title).toBe('hello world')
		expect(trace).toEqual([
			['created', 0, 'default'],
			['observer', 99, 'hello world'],
			['propObserver:id', 99, 0],
			['attached', 99, 'hello world'],
			['onLoad', { id: '99', title: 'hello%20world' }, 99, 'hello world'],
		])
	})

	it('aligns getPageId(), getTabBar(cb), and empty default component id', () => {
		const page = new Page(new PageModule({}, { path: 'pages/home/index', usingComponents: {} }), {
			bridgeId,
			moduleId: 'page-root-id',
			path: 'pages/home/index',
			query: {},
		})
		const childModule = new ComponentModule({}, { component: true, usingComponents: {} })
		const child = new Component(childModule, {
			bridgeId,
			moduleId: 'child-comp-id',
			pageId: 'page-root-id',
			parentId: 'page-root-id',
			path: '/components/card',
			properties: {},
		})
		const tabBar = {
			__id__: 'tab-bar-id',
			__parentId__: 'page-root-id',
			__isComponent__: true,
			__isCustomTabBar__: true,
		}
		runtime.instances[bridgeId] = {
			'page-root-id': page,
			'child-comp-id': child,
			'tab-bar-id': tabBar,
		}

		expect(page.getPageId()).toBe('page-root-id')
		expect(child.getPageId()).toBe('page-root-id')
		expect(child.id).toBe('')

		const pageCb = vi.fn()
		const childCb = vi.fn()
		expect(page.getTabBar(pageCb)).toBe(tabBar)
		expect(pageCb).toHaveBeenCalledWith(tabBar)
		expect(child.getTabBar(childCb)).toBe(tabBar)
		expect(childCb).toHaveBeenCalledWith(tabBar)
	})

	it('provides standard instance methods on Page and isolates custom non-function members per instance', () => {
		const sharedBehavior = { data: { fromBehavior: true } }
		const pageModule = new PageModule({
			behaviors: [sharedBehavior],
			state: { items: ['a'] },
			data: { count: 0, nested: { label: 'init' } },
		}, { path: 'pages/standard/index', usingComponents: {} })

		const first = new Page(pageModule, { bridgeId, moduleId: 'p1', path: 'pages/standard/index', query: {} })
		const second = new Page(pageModule, { bridgeId, moduleId: 'p2', path: 'pages/standard/index', query: {} })
		runtime.instances[bridgeId] = { p1: first, p2: second }
		first.init()
		second.init()

		first.state.items.push('b')
		expect(second.state.items).toEqual(['a'])

		expect(first.hasBehavior(sharedBehavior)).toBe(true)
		expect(typeof first.groupSetData).toBe('function')
		expect(typeof first.animate).toBe('function')
		expect(typeof first.clearAnimation).toBe('function')
		expect(typeof first.createIntersectionObserver).toBe('function')
		expect(typeof first.createMediaQueryObserver).toBe('function')

		first.replaceDataOnPath(['nested', 'label'], 'updated')
		first.applyDataUpdates()
		expect(first.data.nested.label).toBe('updated')
	})

	it('invokes properties.observer for pureDataPattern fields, preserves arrays on dotted numeric paths, guards observer cycles, and retains $ fields', () => {
		const propObserver = vi.fn()
		const compModule = new ComponentModule({
			options: { pureDataPattern: /^_/ },
			properties: {
				_token: {
					type: String,
					value: 'init',
					observer: propObserver,
				},
			},
			data: {
				$price: 99,
				list: [{ a: 1 }],
				loopCount: 0,
			},
			observers: {
				loopCount(val) {
					this.setData({ loopCount: val + 1 })
				},
			},
		}, { component: true, usingComponents: {} })
		const comp = new Component(compModule, {
			bridgeId,
			moduleId: 'c-pure',
			pageId: 'p-1',
			parentId: 'p-1',
			path: '/components/pure',
			properties: {},
		})
		runtime.instances[bridgeId] = { 'c-pure': comp }
		comp.init()

		expect(filterData({ $price: 10, nested: { $tag: 'vip' } })).toEqual({ $price: 10, nested: { $tag: 'vip' } })
		expect(comp.data.$price).toBe(99)

		comp.setData({ _token: 'next' })
		expect(propObserver).toHaveBeenCalledWith('next', 'init', ['_token'])

		comp.setData({ 'list.0.a': 42 })
		expect(Array.isArray(comp.data.list)).toBe(true)
		expect(comp.data.list[0].a).toBe(42)

		const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
		comp.setData({ loopCount: 1 })
		expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('Maximum observer recursion depth'))
		expect(comp.data.loopCount).toBeGreaterThan(1)
		expect(comp.data.loopCount).toBeLessThanOrEqual(200)
	})

	it('wires App.onThemeChange, App.onUnhandledRejection, and App.onPageNotFound alongside wx APIs', async () => {
		const appEvents = await import('../src/core/app-events')
		const appEventApi = await import('../src/api/core/base/app-event')

		const calls = []
		const app = new App({
			moduleInfo: {
				globalData: {},
				onThemeChange(res) { calls.push(['app:theme', res]) },
				onUnhandledRejection(res) { calls.push(['app:rejection', res.reason]) },
				onPageNotFound(res) { calls.push(['app:notFound', res]) },
			},
		}, { scene: 1001, path: 'pages/home/index', query: {} })

		onThemeChange(res => calls.push(['wx:theme', res]))
		appEventApi.onUnhandledRejection(res => calls.push(['wx:rejection', res.reason]))
		appEventApi.onPageNotFound(res => calls.push(['wx:notFound', res]))

		hostEnv.update({ systemInfo: { theme: 'dark' } })
		appEvents.emitUnhandledRejection({ reason: 'boom', promise: Promise.resolve() })
		appEvents.emitPageNotFound({ path: 'pages/missing/index', query: {}, isEntryPage: false })

		expect(calls).toEqual([
			['app:theme', { theme: 'dark' }],
			['wx:theme', { theme: 'dark' }],
			['app:rejection', 'boom'],
			['wx:rejection', 'boom'],
			['app:notFound', { path: 'pages/missing/index', query: {}, isEntryPage: false }],
			['wx:notFound', { path: 'pages/missing/index', query: {}, isEntryPage: false }],
		])

		expect(canIUse('onUnhandledRejection')).toBe(true)
		expect(canIUse('offUnhandledRejection')).toBe(true)
		expect(canIUse('onPageNotFound')).toBe(true)
		expect(canIUse('offPageNotFound')).toBe(true)
		expect(getSystemInfo({ success: undefined })).toBeInstanceOf(Promise)
		expect(app).toBeDefined()
	})
})
