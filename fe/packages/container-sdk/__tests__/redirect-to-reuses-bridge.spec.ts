import type { JSCore } from '../src/core/jscore.js'
import type { MiniApp as MiniAppType } from '../src/pages/miniApp/miniApp.js'
import type { BridgeMessage } from '../src/types.js'
import mitt from 'mitt'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Bridge } from '../src/core/bridge.js'
import { MiniApp } from '../src/pages/miniApp/miniApp.js'
import { Navigator } from '../src/pages/miniApp/navigator.js'
import { WebView } from '../src/pages/webview/webview.js'
import { mergePageConfig } from '../src/utils/util.js'

type BridgeCtorOptions = ConstructorParameters<typeof Bridge>[0]

/** redirectTo 复用当前 Bridge 和 WebView，所以旧页面卸载后两侧连接都必须保留。 */
async function createOpenPage() {
	const service = mitt<{ invoke: BridgeMessage, publish: BridgeMessage }>()
	const listen = (type: 'invoke' | 'publish') => (handler: (msg: BridgeMessage) => void) => {
		service.on(type, handler)
		return () => service.off(type, handler)
	}
	const postMessage = vi.fn()
	const jscore = { invoke: listen('invoke'), publish: listen('publish'), postMessage, notifyServiceReady: vi.fn() } as unknown as JSCore

	const app = Object.create(MiniApp.prototype) as MiniAppType
	app.el = document.createElement('div')
	app.el.innerHTML = '<ul class="dimina-mini-app-navigation__actions"></ul>'
	app.navigator = new Navigator()
	app.webviewAnimaEnd = true
	app.tabBarPaths = []
	app._alertBeforeUnloadMessages = new Map()
	app.jscore = jscore
	app.appConfig = {
		app: { pages: ['pages/home/index', 'pages/detail/index'] },
		modules: { 'pages/home/index': {}, 'pages/detail/index': {} },
	} as unknown as MiniAppType['appConfig']
	app.appInfo = { appId: 'wx-test', scene: 1001 } as unknown as MiniAppType['appInfo']
	app.parent = { updateStatusBarColor: vi.fn(), syncUrl: vi.fn(), getActiveView: () => app, isSleeping: false } as unknown as MiniAppType['parent']
	app.getHostEnvSnapshot = vi.fn(() => ({})) as unknown as MiniAppType['getHostEnvSnapshot']

	const configInfo = mergePageConfig({})
	const bridge = new Bridge({ jscore, appId: 'wx-test', pagePath: 'pages/home/index', root: 'main', scene: 1001, query: {}, configInfo, isRoot: true } as unknown as BridgeCtorOptions)
	bridge.parent = app

	const webview = new WebView({ configInfo, isRoot: true, pageFrameHtml: '<!doctype html>' })
	webview.parent = bridge
	let renderPort!: MessagePort
	vi.spyOn(webview, 'frameLoaded').mockResolvedValue(undefined)
	Object.defineProperty(webview.iframe, 'contentWindow', {
		value: { postMessage: (_msg: unknown, _origin: string, [port]: MessagePort[]) => { renderPort = port } },
	})
	await webview.init()
	const rendered: BridgeMessage[] = []
	renderPort.onmessage = ({ data }) => rendered.push(data)
	vi.spyOn(bridge, 'createWebview').mockResolvedValue(webview)
	await bridge.init()
	app.navigator.pushPage(bridge)
	bridge.start()
	return { app, bridge, postMessage, rendered, renderPort, service }
}

let ports: MessagePort[] = []

afterEach(() => {
	ports.forEach(port => port.close())
	ports = []
	vi.restoreAllMocks()
})

describe('redirectTo on a reused bridge', () => {
	it('keeps the next page connected to the service and the render layer', async () => {
		const { app, bridge, postMessage, rendered, renderPort, service } = await createOpenPage()
		ports.push(renderPort)
		const firstLoad = bridge.resourceLoadId

		app.redirectTo({ url: 'pages/detail/index' })

		expect(bridge.opts.pagePath).toBe('pages/detail/index')
		expect(bridge.resourceLoadId).not.toBe(firstLoad)
		const body = { bridgeId: bridge.id, resourceLoadId: bridge.resourceLoadId }
		postMessage.mockClear()

		// 新页面的两侧资源都就绪后，容器才会通知逻辑层继续
		service.emit('invoke', { type: 'serviceResourceLoaded', target: 'service', body } as unknown as BridgeMessage)
		renderPort.postMessage({ type: 'invoke', message: { type: 'renderResourceLoaded', target: 'service', body } })
		await vi.waitFor(() => expect(postMessage.mock.calls.map(([msg]) => msg.type)).toContain('resourceLoaded'))

		service.emit('publish', { type: 'firstRender', target: 'render', body } as unknown as BridgeMessage)
		await vi.waitFor(() => expect(rendered.map(msg => msg.type)).toContain('firstRender'))
	})

	it('unloads the old page and does not add a second set of listeners', async () => {
		const { app, bridge, postMessage, renderPort, service } = await createOpenPage()
		ports.push(renderPort)
		const invoke = vi.spyOn(bridge, 'messageInvoke')
		const loaded = { bridgeId: bridge.id, resourceLoadId: bridge.resourceLoadId }
		bridge.messageInvoke('service', { type: 'serviceResourceLoaded', target: 'service', body: loaded } as unknown as BridgeMessage)
		bridge.messageInvoke('render', { type: 'renderResourceLoaded', target: 'service', body: loaded } as unknown as BridgeMessage)
		postMessage.mockClear()
		invoke.mockClear()

		app.redirectTo({ url: 'pages/detail/index' })
		app.redirectTo({ url: 'pages/home/index' })

		expect(postMessage.mock.calls.filter(([msg]) => msg.type === 'pageUnload')).toHaveLength(1)
		service.emit('invoke', { type: 'serviceResourceLoaded', target: 'service', body: { bridgeId: bridge.id, resourceLoadId: bridge.resourceLoadId } } as unknown as BridgeMessage)
		expect(invoke).toHaveBeenCalledTimes(1)
	})

	it('still disconnects both sides when the bridge is destroyed', async () => {
		const { bridge, renderPort, service } = await createOpenPage()
		ports.push(renderPort)
		const invoke = vi.spyOn(bridge, 'messageInvoke')

		bridge.destroy()
		service.emit('invoke', { type: 'serviceResourceLoaded', target: 'service', body: {} } as unknown as BridgeMessage)

		expect(invoke).not.toHaveBeenCalled()
		expect((bridge.webview as unknown as { messagePort: MessagePort | null }).messagePort).toBeNull()
	})
})
