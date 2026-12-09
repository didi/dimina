import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createContainer } from '../src/index.js'
import { MiniApp } from '../src/pages/miniApp/miniApp.js'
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
})
