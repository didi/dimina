import type { Bridge } from '../src/core/bridge.js'
import { describe, expect, it, vi } from 'vitest'
import { MiniApp } from '../src/pages/miniApp/miniApp.js'
import { Navigator } from '../src/pages/miniApp/navigator.js'

function createElement(): HTMLElement {
	const element = {
		classList: {
			add: vi.fn(),
			remove: vi.fn(),
		},
		addEventListener: vi.fn((_type: string, handler: (event: { propertyName: string }) => void) => {
			handler({ propertyName: 'transform' })
		}),
		removeEventListener: vi.fn(),
		remove: vi.fn(),
		style: {},
		parentNode: {
			removeChild: vi.fn(),
		},
	}
	return element as unknown as HTMLElement
}

function createBridge(pagePath: string): Bridge {
	const bridge = {
		opts: { pagePath },
		destroy: vi.fn(),
		start: vi.fn(),
		startAndWait: vi.fn(),
		pageShow: vi.fn(),
		pageHide: vi.fn(),
		webview: {
			el: createElement(),
		},
	} as unknown as Bridge
	bridge.startAndWait = vi.fn(async (options: Parameters<Bridge['start']>[0]) => bridge.start(options))
	return bridge
}

function createApp(): MiniApp {
	// 桩造一个 MiniApp：只填测试用到的字段，字段之间彼此不满足真实类型约束
	// （如 appConfig.app 缺 entryPagePath/pages），这里先按 Record<string, unknown>
	// 自由赋值，最后统一 unknown 收窄回 MiniApp，避免每个字段单独类型体操。
	const app: Record<string, unknown> = Object.create(MiniApp.prototype)
	app.appConfig = {
		app: {},
		modules: {
			'pages/first': {},
			'pages/second': {},
		},
	}
	app.appInfo = { scene: 1001 }
	app.appId = 'test-app'
	app.navigator = new Navigator()
	app.jscore = { postMessage: vi.fn() }
	app.webviewAnimaEnd = true
	app._isTabBarPage = vi.fn(() => false)
	app._setTabBarVisible = vi.fn()
	app._syncHash = vi.fn()
	app.updateTargetPageColorStyle = vi.fn()
	return app as unknown as MiniApp
}

function callbackIds(app: MiniApp): unknown[] {
	const postMessage = app.jscore.postMessage as unknown as ReturnType<typeof vi.fn>
	return postMessage.mock.calls.map(([message]) => (message as { body: { id: unknown } }).body.id)
}

describe('MiniApp navigation callbacks', () => {
	it.each(['navigateTo', 'redirectTo', 'reLaunch', 'switchTab'] as const)('rejects an undeclared %s route before touching the stack or page view', async (name) => {
		const app = createApp()
		const page = createBridge('pages/first')
		app.navigator.pushPage(page)
		app._isTabBarPage = vi.fn(() => name === 'switchTab')
		app.createBridge = vi.fn().mockRejectedValue(new Error('must not load missing page'))

		await app[name]({ url: '/pages/missing?ignored=yes', success: 'success-id', fail: 'fail-id', complete: 'complete-id' })
		await vi.waitFor(() => expect(callbackIds(app)).toEqual(['fail-id', 'complete-id']))

		const path = name === 'switchTab' ? 'pages/missing' : 'pages/missing?ignored=yes'
		const args = { errMsg: `${name}:fail page "${path}" is not found` }
		expect(app.jscore.postMessage).toHaveBeenCalledWith({ type: 'triggerCallback', body: { id: 'fail-id', args } })
		expect(app.jscore.postMessage).toHaveBeenCalledWith({ type: 'triggerCallback', body: { id: 'complete-id', args } })
		expect(app.navigator.getStack()).toEqual([page])
		expect(app.createBridge).not.toHaveBeenCalled()
		expect(app.updateTargetPageColorStyle).not.toHaveBeenCalled()
		expect(page.destroy).not.toHaveBeenCalled()
	})

	it('keeps custom tabBar inside the page without falling back to the host tabBar', () => {
		const app = createApp()
		const tabBarEl = { style: {} as CSSStyleDeclaration, textContent: 'host tabBar' }
		app.el = {
			querySelector: vi.fn(() => tabBarEl),
			style: { setProperty: vi.fn() },
		} as unknown as HTMLElement
		app.appConfig!.app.tabBar = {
			custom: true,
			list: [{ pagePath: 'pages/first', text: 'First' }],
		}
		app._renderTabBar = vi.fn()

		app._initTabBar()

		expect(app.customTabBar).toBe(true)
		expect(app.tabBarPaths).toEqual(['pages/first'])
		expect(tabBarEl.textContent).toBe('')
		expect(tabBarEl.style.display).toBe('none')
		expect(app.tabBarHeight).toBe(0)
		expect(app._renderTabBar).not.toHaveBeenCalled()
	})

	it('restores only the top page as visible', async () => {
		const app = createApp()
		const root = createBridge('pages/first')
		const middle = createBridge('pages/first')
		const top = createBridge('pages/second')
		app.navigator.pushPage(root)
		app.createBridge = vi.fn()
			.mockResolvedValueOnce(middle)
			.mockResolvedValueOnce(top)

		await app.restorePageStack([
			{ pagePath: 'pages/first', query: {} },
			{ pagePath: 'pages/second', query: {} },
		])

		expect(middle.start).toHaveBeenCalledWith({ visible: false })
		expect(top.start).toHaveBeenCalledWith({ visible: true })
	})

	it('resolves navigateBack with success and complete callbacks', async () => {
		const app = createApp()
		const previous = createBridge('pages/first')
		const current = createBridge('pages/second')
		app.navigator.pushPage(previous)
		app.navigator.pushPage(current)

		await app.navigateBack({ success: 'success-id', fail: 'fail-id', complete: 'complete-id' })

		expect(callbackIds(app)).toEqual(['success-id', 'complete-id'])
		expect(app.webviewAnimaEnd).toBe(true)
		expect(current.destroy).toHaveBeenCalledTimes(1)
		expect(previous.pageShow).toHaveBeenCalledTimes(1)
	})

	it.each([
		[2.8, 2],
		[999, 3],
		[0, 1],
		[Number.NaN, 1],
		['2', 1],
	])('navigateBack normalizes delta %s and shows only the retained top page', async (delta, removed) => {
		const app = createApp()
		const pages = Array.from({ length: 4 }, (_, i) => createBridge(`pages/${i}`))
		for (const page of pages) app.navigator.pushPage(page)
		const target = pages[pages.length - 1 - removed]
		const lifecycle: string[] = []
		for (const page of pages) {
			vi.mocked(page.destroy).mockImplementation(() => { lifecycle.push(`unload ${page.opts.pagePath}`) })
			vi.mocked(page.pageShow).mockImplementation(() => { lifecycle.push(`show ${page.opts.pagePath}`) })
		}

		const opts = { delta, success: 'success-id', fail: 'fail-id', complete: 'complete-id' }
		await app.navigateBack(opts as Parameters<MiniApp['navigateBack']>[0])

		expect(app.navigator.getStack()).toEqual(pages.slice(0, -removed))
		const closed = pages.slice(-removed).reverse()
		expect(lifecycle).toEqual([...closed.map(page => `unload ${page.opts.pagePath}`), `show ${target.opts.pagePath}`])
		const currentElement = closed[0].webview!.el
		expect(currentElement.parentNode!.removeChild).toHaveBeenCalledExactlyOnceWith(currentElement)
		for (const page of closed.slice(1)) expect(page.webview!.el.remove).toHaveBeenCalledOnce()
		expect(callbackIds(app)).toEqual(['success-id', 'complete-id'])
	})

	it('rejects navigateBack when there is no previous page', async () => {
		const app = createApp()
		app.navigator.pushPage(createBridge('pages/first'))

		await app.navigateBack({ success: 'success-id', fail: 'fail-id', complete: 'complete-id' })

		expect(callbackIds(app)).toEqual(['fail-id', 'complete-id'])
		for (const id of ['fail-id', 'complete-id']) {
			expect(app.jscore.postMessage).toHaveBeenCalledWith({
				type: 'triggerCallback', body: { id, args: { errMsg: 'navigateBack:fail cannot navigate back at first page.' } },
			})
		}
	})

	it('rejects navigation while another transition is active', async () => {
		const app = createApp()
		app.webviewAnimaEnd = false

		await app.navigateTo({ url: 'pages/second', success: 'success-id', fail: 'fail-id', complete: 'complete-id' })

		expect(callbackIds(app)).toEqual(['fail-id', 'complete-id'])
	})

	it('restores the navigation lock when creating a page fails', async () => {
		const app = createApp()
		app.navigator.pushPage(createBridge('pages/first'))
		app.createBridge = vi.fn().mockRejectedValue(new Error('bridge failed'))

		await app.navigateTo({ url: 'pages/second', success: 'success-id', fail: 'fail-id', complete: 'complete-id' })

		expect(callbackIds(app)).toEqual(['fail-id', 'complete-id'])
		expect(app.webviewAnimaEnd).toBe(true)
	})
})
