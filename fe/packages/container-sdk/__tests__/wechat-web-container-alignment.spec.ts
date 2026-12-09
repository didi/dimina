import type { Bridge } from '../src/core/bridge.js'
import type { MiniApp as MiniAppType } from '../src/pages/miniApp/miniApp.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MiniApp } from '../src/pages/miniApp/miniApp.js'
import { Navigator } from '../src/pages/miniApp/navigator.js'
import { mergePageConfig } from '../src/utils/util.js'

function createBareMiniApp() {
	const app = Object.create(MiniApp.prototype) as MiniAppType
	app.el = document.createElement('div')
	app.el.innerHTML = '<ul class="dimina-mini-app-navigation__actions"></ul><div class="dimina-mini-app__webviews"></div><div class="dimina-mini-app__tabbar"></div>'
	document.body.appendChild(app.el)
	app.navigator = new Navigator()
	app.toastInfo = { dom: null, timer: null, maskEl: null }
	app._modalStack = []
	app._modalPendingTimers = new Set()
	app._modalPageTouchTarget = null
	app._destroyed = false
	app.webviewAnimaEnd = true
	app.tabBarConfig = null
	app.tabBarPaths = []
	app.tabBarEl = null
	app.tabBarHeight = 0
	app.tabBarBadges = []
	app.tabBarRedDots = []
	app.tabBarApiVisible = true
	app.customTabBar = false
	app._alertBeforeUnloadMessages = new Map()
	app.callbacks = new Map()
	const callbackEvents: Array<{ id: string, data: unknown }> = []
	app.jscore = {
		postMessage: vi.fn((msg: { type: string, body?: { id?: string, args?: unknown } }) => {
			if (msg.type === 'triggerCallback' && msg.body?.id) {
				callbackEvents.push({ id: msg.body.id, data: msg.body.args })
			}
		}),
	} as unknown as MiniAppType['jscore']
	app.appConfig = {
		app: {
			pages: ['pages/home/index', 'pages/detail/index'],
			subPackages: [{ root: 'pkgA', pages: ['sub/index'] }],
			window: { navigationBarTextStyle: 'black' },
		},
		modules: {
			'pages/home/index': {},
			'pages/detail/index': {},
			'pkgA/sub/index': { root: 'sub_pkgA' },
		},
	} as unknown as MiniAppType['appConfig']
	app.appInfo = { appId: 'wx-test', scene: 1001 } as unknown as MiniAppType['appInfo']
	app.parent = {
		updateStatusBarColor: vi.fn(),
		getActiveView: () => app,
		isSleeping: false,
	} as unknown as MiniAppType['parent']
	app.safeSyncUrl = vi.fn()
	app.isPresentedTop = () => true
	return { app, callbackEvents }
}

function makeFakeBridge(id: string, pagePath: string, root = 'main') {
	const el = document.createElement('div')
	el.innerHTML = '<div class="dimina-native-webview__navigation"><h2 class="dimina-native-webview__navigation-title">Title</h2></div>'
	return {
		id,
		opts: {
			pagePath,
			query: {},
			root,
			isRoot: false,
			configInfo: mergePageConfig({ window: { navigationBarTextStyle: 'black' } }),
		},
		webview: {
			el,
			applyPageStyle: vi.fn(),
			setTabBarInset: vi.fn(),
		},
		destroy: vi.fn(),
		resetStatus: vi.fn(),
		start: vi.fn(),
		pageShow: vi.fn(),
		pageHide: vi.fn(),
	} as unknown as Bridge
}

afterEach(() => {
	document.body.innerHTML = ''
	vi.useRealTimers()
	vi.restoreAllMocks()
})

describe('Web container-sdk WeChat alignment', () => {
	it('updates curBridge.opts.root when redirectTo crosses between main and subpackage', () => {
		const { app } = createBareMiniApp()
		const bridge = makeFakeBridge('b-1', 'pages/home/index', 'main')
		app.navigator.pushPage(bridge)

		app.redirectTo({ url: 'pkgA/sub/index', success: 's1', fail: 'f1', complete: 'c1' })
		expect(bridge.opts.pagePath).toBe('pkgA/sub/index')
		expect(bridge.opts.root).toBe('sub_pkgA')

		app.redirectTo({ url: 'pages/detail/index', success: 's2', fail: 'f2', complete: 'c2' })
		expect(bridge.opts.pagePath).toBe('pages/detail/index')
		expect(bridge.opts.root).toBe('main')
	})

	it('keeps showLoading visible until hideLoading, settles showToast with empty title and errMsg', () => {
		vi.useFakeTimers()
		const { app, callbackEvents } = createBareMiniApp()

		app.showLoading({ title: 'Loading...', success: 'load-ok', complete: 'load-done' })
		expect(app.toastInfo.dom).not.toBeNull()
		vi.advanceTimersByTime(10000)
		expect(app.toastInfo.dom).not.toBeNull()
		expect(callbackEvents.find(e => e.id === 'load-ok')?.data).toEqual({ errMsg: 'showLoading:ok' })

		app.hideLoading({ success: 'hide-ok', complete: 'hide-done' })
		expect(app.toastInfo.dom).toBeNull()
		expect(callbackEvents.find(e => e.id === 'hide-ok')?.data).toEqual({ errMsg: 'hideLoading:ok' })

		app.showToast({ title: '', icon: 'success', success: 'empty-ok', complete: 'empty-done' })
		expect(callbackEvents.find(e => e.id === 'empty-ok')?.data).toEqual({ errMsg: 'showToast:ok' })
		expect(callbackEvents.find(e => e.id === 'empty-done')).toBeDefined()
	})

	it('settles showActionSheet on mask click with fail cancel, supports alertText and rejects >6 items', () => {
		const { app, callbackEvents } = createBareMiniApp()

		app.showActionSheet({
			itemList: ['1', '2', '3', '4', '5', '6', '7'],
			fail: 'too-many-fail',
			complete: 'too-many-done',
		})
		expect(callbackEvents.find(e => e.id === 'too-many-fail')?.data).toMatchObject({
			errMsg: expect.stringContaining('showActionSheet:fail'),
		})

		app.showActionSheet({
			alertText: 'Choose one',
			itemList: ['A', 'B'],
			success: 'sheet-ok',
			fail: 'sheet-fail',
			complete: 'sheet-done',
		})
		expect(app.el.querySelector('.dimina-action-sheet-alert')?.textContent).toBe('Choose one')

		const mask = app.el.querySelector<HTMLElement>('.dimina-action-sheet-mask')!
		mask.click()
		expect(callbackEvents.find(e => e.id === 'sheet-fail')?.data).toEqual({ errMsg: 'showActionSheet:fail cancel' })
		expect(callbackEvents.find(e => e.id === 'sheet-done')).toBeDefined()
	})

	it('enforces WeChat 10-page stack limit on navigateTo', async () => {
		const { app, callbackEvents } = createBareMiniApp()
		for (let i = 0; i < 10; i++) {
			app.navigator.pushPage(makeFakeBridge(`b-${i}`, 'pages/home/index'))
		}
		await app.navigateTo({ url: 'pages/detail/index', fail: 'limit-fail', complete: 'limit-done' })
		expect(callbackEvents.find(e => e.id === 'limit-fail')?.data).toEqual({
			errMsg: 'navigateTo:fail webview count limit exceed',
		})
	})

	it('dispatches onTabItemTap when clicking a tab bar item (including active tab)', () => {
		const { app } = createBareMiniApp()
		const bridge = makeFakeBridge('tab-b1', 'pages/home/index')
		app.navigator.pushPage(bridge)
		app.navigator.setTabBridge('pages/home/index', bridge)
		app.navigator.setActiveTabPath('pages/home/index')
		app.appConfig!.app.tabBar = {
			list: [
				{ pagePath: 'pages/home/index', text: 'Home' },
				{ pagePath: 'pages/detail/index', text: 'Detail' },
			],
		}
		app._initTabBar()
		const firstTab = app.el.querySelector<HTMLElement>('.dimina-tabbar-item[data-index="0"]')!
		firstTab.click()

		expect(app.jscore.postMessage).toHaveBeenCalledWith({
			type: 'onTabItemTap',
			body: {
				bridgeId: 'tab-b1',
				index: 0,
				pagePath: 'pages/home/index',
				text: 'Home',
			},
		})
	})

	it('releases tab page bottom insets on hideTabBar and restores them on showTabBar', async () => {
		const { app } = createBareMiniApp()
		const home = makeFakeBridge('tab-home', 'pages/home/index')
		const detail = makeFakeBridge('tab-detail', 'pages/detail/index')
		app.appConfig!.app.tabBar = {
			list: [
				{ pagePath: home.opts.pagePath, text: 'Home' },
				{ pagePath: detail.opts.pagePath, text: 'Detail' },
			],
		}
		app._initTabBar()
		const tabBar = app.tabBarEl!
		vi.spyOn(tabBar, 'getBoundingClientRect').mockImplementation(() =>
			new DOMRect(0, 0, 460, tabBar.style.display === 'none' ? 0 : 70),
		)
		app.navigator.pushPage(home)
		app.navigator.setActiveTabPath(home.opts.pagePath)
		app.navigator.setTabBridge(home.opts.pagePath, home)
		app.navigator.setTabBridge(detail.opts.pagePath, detail)

		app.showTabBar()
		expect(home.webview!.el.style.bottom).toBe('70px')

		app.hideTabBar()
		expect(tabBar.style.display).toBe('none')
		expect(home.webview!.el.style.bottom).toBe('0px')
		expect(app.el.style.getPropertyValue('--dimina-tabbar-height')).toBe('0px')

		await app.switchTab({ url: detail.opts.pagePath })
		expect(app.navigator.top).toBe(detail)
		expect(tabBar.style.display).toBe('none')
		expect(detail.webview!.el.style.bottom).toBe('0px')

		app.showTabBar()
		expect(tabBar.style.display).toBe('block')
		expect(detail.webview!.el.style.bottom).toBe('70px')
		expect(app.el.style.getPropertyValue('--dimina-tabbar-height')).toBe('70px')
	})

	it('validates setNavigationBarColor frontColor, toggles navigationBarLoading, supports editable showModal and enableAlertBeforeUnload', async () => {
		const { app, callbackEvents } = createBareMiniApp()
		const rootBridge = makeFakeBridge('b-root', 'pages/home/index')
		const topBridge = makeFakeBridge('b-top', 'pages/detail/index')
		app.navigator.pushPage(rootBridge)
		app.navigator.pushPage(topBridge)

		// Invalid frontColor fails
		app.setNavigationBarColor({ frontColor: '#ff0000', backgroundColor: '#ffffff', fail: 'color-fail', complete: 'color-done' })
		expect(callbackEvents.find(e => e.id === 'color-fail')?.data).toMatchObject({
			errMsg: expect.stringContaining('setNavigationBarColor:fail'),
		})

		// Navigation bar loading
		app.showNavigationBarLoading({ success: 'nav-load-ok', complete: 'nav-load-done' }, topBridge)
		expect(topBridge.webview!.el.querySelector('.dimina-native-webview__navigation-loading')).not.toBeNull()
		expect(callbackEvents.find(e => e.id === 'nav-load-ok')?.data).toEqual({ errMsg: 'showNavigationBarLoading:ok' })
		app.hideNavigationBarLoading({ success: 'nav-hide-ok', complete: 'nav-hide-done' }, topBridge)
		expect(topBridge.webview!.el.querySelector('.dimina-native-webview__navigation-loading')).toBeNull()

		// Editable showModal returns user input content
		app.showModal({ title: 'Edit', content: 'init', editable: true, placeholderText: 'type here', success: 'modal-ok', complete: 'modal-done' })
		const input = app.el.querySelector<HTMLInputElement>('.dimina-dialog__input')!
		expect(input).not.toBeNull()
		expect(input.value).toBe('init')
		expect(input.placeholder).toBe('type here')
		input.value = 'edited text'
		const buttons = app.el.querySelectorAll<HTMLButtonElement>('.dimina-dialog__button')
		buttons[buttons.length - 1].click()
		expect(callbackEvents.find(e => e.id === 'modal-ok')?.data).toEqual({
			cancel: false,
			confirm: true,
			content: 'edited text',
			errMsg: 'showModal:ok',
		})

		// enableAlertBeforeUnload blocks navigateBack when cancelled
		app.enableAlertBeforeUnload({ message: 'Leave page?', success: 'alert-ok' }, topBridge)
		const backPromise = app.navigateBack({ fail: 'back-fail', complete: 'back-done' })
		const dialogs = app.el.querySelectorAll<HTMLElement>('.dimina-dialog')
		const alertDialog = dialogs[dialogs.length - 1]
		const cancelBtn = alertDialog.querySelectorAll<HTMLButtonElement>('.dimina-dialog__button')[0]
		cancelBtn.click()
		await backPromise
		expect(app.navigator.size).toBe(2)
		expect(callbackEvents.find(e => e.id === 'back-fail')?.data).toEqual({ errMsg: 'navigateBack:fail cancel' })
	})
})
