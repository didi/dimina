import type { Bridge } from '../src/core/bridge.js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createContainer } from '../src/index.js'
import { MiniApp } from '../src/pages/miniApp/miniApp.js'
import { Navigator } from '../src/pages/miniApp/navigator.js'
import { installFetchMock } from './fixtures/mock-fetch.js'

describe('system info viewport coordinates', () => {
	let mount: HTMLElement

	beforeEach(() => {
		installFetchMock()
		mount = document.createElement('div')
		document.body.appendChild(mount)
	})

	it('uses the logical viewport size instead of its transformed visual bounds', async () => {
		const container = createContainer({ mount })
		const miniApp = await container.openApp({ appId: 'wx-logical-viewport', path: 'pages/index/index' })
		const viewport = mount.querySelector<HTMLElement>('.dimina-native-webview__root')!

		Object.defineProperties(viewport, {
			clientWidth: { configurable: true, value: 409 },
			clientHeight: { configurable: true, value: 865 },
		})
		viewport.getBoundingClientRect = () => ({
			x: 0,
			y: 0,
			top: 0,
			left: 0,
			right: 319,
			bottom: 674,
			width: 319,
			height: 674,
			toJSON: () => ({}),
		})

		const systemInfo = miniApp.getSystemInfoSync()

		expect(systemInfo.windowWidth).toBe(409)
		expect(systemInfo.windowHeight).toBe(865)
		expect(systemInfo.screenWidth).toBe(409)
		expect(systemInfo.screenHeight).toBe(865)
		expect(systemInfo.safeArea).toMatchObject({ right: 409, bottom: 865, width: 409 })
	}, 10000)

	it('preserves desktop identity and updates the snapshot before notifying every live page', async () => {
		const container = createContainer({ mount, hostSystemInfo: { platform: 'mac', system: 'darwin', version: '0.1.0' } })
		const miniApp = await container.openApp({ appId: 'wx-desktop-viewport', path: 'pages/index/index' })
		const viewport = mount.querySelector<HTMLElement>('.dimina-native-webview__root')!
		Object.defineProperties(viewport, { clientWidth: { configurable: true, value: 900 }, clientHeight: { configurable: true, value: 700 } })
		const post = vi.spyOn(miniApp.jscore, 'postMessage')
		miniApp.notifyViewportChange()
		expect(post.mock.calls[0][0]).toMatchObject({ type: 'hostEnvUpdate', body: { systemInfo: { platform: 'mac', version: '0.1.0', windowWidth: 900, windowHeight: 700, deviceOrientation: 'landscape' } } })
		expect(post.mock.calls[1][0]).toMatchObject({ type: 'pageResize', body: { bridgeId: miniApp.navigator.top!.id, size: { size: { windowWidth: 900, windowHeight: 700 }, deviceOrientation: 'landscape' } } })
		miniApp.destroy()
	}, 10000)

	it.each([false, true])('releases window callbacks on unsubscribe (fixedViewport=%s)', async (fixedViewport) => {
		const container = createContainer({ mount, shell: { fixedViewport } })
		const app = await container.openApp({ appId: 'wx-window-unsubscribe', path: 'pages/index/index' })
		const post = vi.spyOn(app.jscore, 'postMessage')
		const resize = () => {
			post.mockClear()
			if (fixedViewport) app.notifyViewportChange()
			else globalThis.dispatchEvent(new Event('resize'))
			return post.mock.calls.filter(([msg]) => msg.type === 'triggerCallback')
		}
		try {
			app.onWindowResize({ success: 'first' })
			app.onWindowResize({ success: 'second' })
			app.offWindowResize({ callbackId: 'first' })
			expect(resize()).toMatchObject([[{ body: { id: 'second' } }]])
			app.offWindowResize()
			expect(resize()).toEqual([])
			if (!fixedViewport) expect(post).not.toHaveBeenCalled()
			app.onWindowResize({ success: 'again' })
			expect(resize()).toMatchObject([[{ body: { id: 'again' } }]])
		}
		finally {
			app.destroy()
		}
	}, 10000)

	it('unsubscribes the last window listener even after the calling page bridge has gone', async () => {
		const app = await createContainer({ mount }).openApp({ appId: 'wx-window-unload', path: 'pages/index/index' })
		try {
			app.onWindowResize({ success: 'gone' })
			const worker = app.jscore.worker!
			worker.onmessage?.(new MessageEvent('message', { data: {
				method: 'invoke', type: 'invokeAPI', target: 'container',
				body: { name: 'offWindowResize', bridgeId: 'unloaded-page', params: { callbackId: 'gone' } },
			} }))
			const post = vi.spyOn(app.jscore, 'postMessage')
			globalThis.dispatchEvent(new Event('resize'))
			expect(post).not.toHaveBeenCalled()
		}
		finally {
			app.destroy()
		}
	}, 10000)

	it('reports the current desktop page viewport and the full desktop window separately', () => {
		const app = Object.create(MiniApp.prototype) as MiniApp
		app.el = document.createElement('div')
		app.el.innerHTML = `
			<div class="dimina-mini-app-navigation__actions"></div>
			<div><div class="dimina-native-webview__root"></div></div>
			<div><div class="dimina-native-webview__root"></div></div>`
		const menu = app.el.firstElementChild!
		const [custom, normal] = app.el.querySelectorAll('.dimina-native-webview__root')
		Object.defineProperties(app.el, { clientWidth: { value: 460 }, clientHeight: { value: 780 } })
		Object.defineProperties(custom, { clientWidth: { value: 460 }, clientHeight: { value: 780 } })
		Object.defineProperties(normal, { clientWidth: { value: 460 }, clientHeight: { value: 716 }, offsetTop: { value: 64 } })
		vi.spyOn(menu, 'getBoundingClientRect').mockReturnValue(new DOMRect(372, 25, 80, 36))
		app.parent = {
			el: app.el,
			shell: { useLayoutGeometry: true, getStatusBarRect: () => new DOMRect(0, 0, 460, 20) },
		} as unknown as MiniApp['parent']
		app.navigator = { top: { webview: { el: normal.parentElement } } } as MiniApp['navigator']

		expect(app.getHostEnvSnapshot()).toMatchObject({
			menuRect: { top: 25, bottom: 61, height: 36 },
			systemInfo: { statusBarHeight: 20, screenHeight: 780, windowHeight: 716, safeArea: { top: 64, bottom: 780, height: 716 } },
		})
		app.navigator = { top: { webview: { el: custom.parentElement } } } as MiniApp['navigator']
		expect(app.getSystemInfoSync()).toMatchObject({
			statusBarHeight: 20, screenHeight: 780, windowHeight: 780, safeArea: { top: 20, bottom: 780, height: 760 },
		})
	})

	it('sends each measurable desktop page its own viewport when the host resizes', () => {
		const app = Object.create(MiniApp.prototype) as MiniApp
		app.el = mount
		mount.innerHTML = '<div class="dimina-mini-app-navigation__actions"></div>'
		Object.defineProperties(mount, { clientWidth: { value: 410 }, clientHeight: { value: 700 } })
		app.parent = {
			el: mount,
			shell: { useLayoutGeometry: true, getStatusBarRect: () => new DOMRect(0, 0, 410, 20) },
		} as unknown as MiniApp['parent']
		app.navigator = new Navigator()
		const postMessage = vi.fn()
		app.jscore = { postMessage } as unknown as MiniApp['jscore']

		const createPage = (id: string, height: number, top: number) => {
			const el = document.createElement('div')
			const viewport = document.createElement('div')
			viewport.className = 'dimina-native-webview__root'
			Object.defineProperties(viewport, {
				clientWidth: { value: 410 },
				clientHeight: { value: height, configurable: true },
				offsetTop: { value: top },
			})
			el.append(viewport)
			mount.append(el)
			vi.spyOn(el, 'getClientRects').mockReturnValue({ length: height ? 1 : 0 } as DOMRectList)
			return { id, webview: { el } } as unknown as Bridge
		}
		app.navigator.pushPage(createPage('custom', 700, 0))
		app.navigator.pushPage(createPage('normal', 636, 64))
		const cached = createPage('cached', 0, 0)
		app.navigator.setTabBridge('pages/cached', cached)

		app.notifyViewportChange()

		for (const { bridgeId, height, top } of [
			{ bridgeId: 'custom', height: 700, top: 20 },
			{ bridgeId: 'normal', height: 636, top: 64 },
		]) {
			expect(postMessage).toHaveBeenCalledWith({
				type: 'pageResize',
				body: {
					bridgeId,
					size: { size: { windowWidth: 410, windowHeight: height }, deviceOrientation: 'portrait' },
					hostEnv: expect.objectContaining({
						systemInfo: expect.objectContaining({
							windowHeight: height,
							safeArea: expect.objectContaining({ top }),
						}),
					}),
				},
			})
		}
		expect(postMessage).toHaveBeenNthCalledWith(1, {
			type: 'hostEnvUpdate',
			body: expect.objectContaining({
				bridgeId: 'normal',
				systemInfo: expect.objectContaining({ windowHeight: 636 }),
			}),
		})
		expect(postMessage).toHaveBeenCalledTimes(3)

		postMessage.mockClear()
		app.notifyViewportChange()
		app.flushPendingViewportResize(cached, app.getHostEnvSnapshot(cached))
		expect(postMessage).toHaveBeenCalledTimes(3)

		postMessage.mockClear()
		const cachedWebview = cached.webview!.el
		vi.mocked(cachedWebview.getClientRects).mockReturnValue({ length: 1 } as DOMRectList)
		Object.defineProperty(cachedWebview.firstElementChild, 'clientHeight', { value: 630 })
		const cachedHostEnv = app.getHostEnvSnapshot(cached)
		app.flushPendingViewportResize(cached, cachedHostEnv)
		app.flushPendingViewportResize(cached, cachedHostEnv)

		expect(postMessage).toHaveBeenCalledExactlyOnceWith({
			type: 'pageResize',
			body: {
				bridgeId: 'cached',
				size: { size: { windowWidth: 410, windowHeight: 630 }, deviceOrientation: 'portrait' },
				hostEnv: cachedHostEnv,
			},
		})
	})
})
