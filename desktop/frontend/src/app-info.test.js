import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
	const app = { el: {}, whenReady: vi.fn().mockResolvedValue(), notifyViewportChange: vi.fn() }
	const application = { el: {}, views: [app], getActiveView: vi.fn(() => app) }
	const container = { openApp: vi.fn().mockResolvedValue(app), registerApi: vi.fn(), application, closeApp: vi.fn() }
	return {
		container,
		app,
		createContainer: vi.fn(() => container),
		desktop: {
			bootstrap: vi.fn().mockResolvedValue({ app: { appId: 'wx-desktop-logo', name: '星河示例' }, baseUrl: 'http://127.0.0.1:9000/private/', resourceBaseUrl: 'http://127.0.0.1:9000/private/packages/' }),
			presentWindow: vi.fn().mockResolvedValue(),
			prepareToClose: vi.fn().mockResolvedValue(),
			runtimeReady: vi.fn().mockResolvedValue(),
			runtimeFailed: vi.fn().mockResolvedValue(),
		},
	}
})

vi.mock('@dimina/fe-container-sdk', () => ({ createContainer: mocks.createContainer }))
vi.mock('./native.js', () => ({ desktop: mocks.desktop, registerDesktopApis: vi.fn(), registerHostApis: vi.fn() }))

beforeEach(() => {
	vi.resetModules()
	vi.clearAllMocks()
	mocks.container.application.views = [mocks.app]
	mocks.container.application.getActiveView.mockReturnValue(mocks.app)
	mocks.app.whenReady.mockResolvedValue()
	mocks.onHostMutation = undefined
	vi.stubGlobal('MutationObserver', class {
		constructor(callback) { mocks.onHostMutation = callback }
		observe() {}
		disconnect() {}
	})
})
afterEach(() => vi.unstubAllGlobals())

it('provides the launch screen with the same generated logo as the application list', async () => {
	const logo = 'data:image/png;base64,ZGVza3RvcC1sb2dv'
	const context = { scale: vi.fn(), fillRect: vi.fn(), fillText: vi.fn(), measureText: () => ({ actualBoundingBoxAscent: 20, actualBoundingBoxDescent: 4 }) }
	let decoded
	const logoDecoded = new Promise(resolve => { decoded = resolve })
	const image = { decode: vi.fn(() => logoDecoded) }
	const root = { replaceChildren: vi.fn(), classList: { add: vi.fn() }, querySelectorAll: () => [image], getBoundingClientRect: vi.fn() }
	const statusBarRect = { top: 0, right: 460, bottom: 20, left: 0, width: 460, height: 20 }
	vi.stubGlobal('document', {
		getElementById: () => root,
		querySelector: vi.fn(() => ({ getBoundingClientRect: () => statusBarRect })),
		createElement: () => ({ style: {}, getContext: () => context, toDataURL: () => logo }),
		addEventListener: vi.fn(),
		fonts: { ready: Promise.resolve() },
	})
	vi.stubGlobal('window', { mygo: { on: vi.fn() }, addEventListener: vi.fn(), devicePixelRatio: 2 })
	vi.stubGlobal('location', { origin: 'http://127.0.0.1:9000' })
	vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
	const started = import('./index.js')
	await vi.waitFor(() => expect(image.decode).toHaveBeenCalledOnce())
	expect(mocks.desktop.presentWindow).not.toHaveBeenCalled()
	decoded()
	await started
	expect(root.getBoundingClientRect).toHaveBeenCalledOnce()
	const options = mocks.createContainer.mock.calls[0][0]
	expect(options.getAppInfo('wx-desktop-logo')).toMatchObject({ name: '星河示例', logo })
	expect(options.appTransitions).toBe(false)
	expect(document.querySelector).toHaveBeenCalledWith('.desktop-window-drag-region')
	expect(options.shell.useLayoutGeometry).toBe(true)
	expect(options.shell.getStatusBarRect()).toBe(statusBarRect)
	expect(mocks.desktop.presentWindow).toHaveBeenCalledOnce()
	await options.onAppWillDismiss('wx-desktop-logo')
	expect(mocks.desktop.prepareToClose).toHaveBeenCalledOnce()
	const close = window.mygo.on.mock.calls.find(([name]) => name === 'desktop:close')[1]
	close()
	expect(mocks.container.closeApp).toHaveBeenCalledOnce()
})

it('disables the window drag strip for a game and restores it for a mini program', async () => {
	const game = { ...mocks.app, el: {}, runtimeType: 'miniProgram' }
	const program = { ...mocks.app, runtimeType: 'miniProgram' }
	mocks.desktop.bootstrap.mockResolvedValueOnce({
		app: { appId: 'wx-desktop-game', name: 'Game', logo: 'game.png' },
		baseUrl: 'http://127.0.0.1:9000/',
		resourceBaseUrl: 'http://127.0.0.1:9000/packages/',
	})
	mocks.container.application.getActiveView.mockReturnValue(game)
	const toggle = vi.fn()
	const root = { replaceChildren: vi.fn(), classList: { add: vi.fn(), toggle }, querySelectorAll: () => [], getBoundingClientRect: vi.fn() }
	vi.stubGlobal('document', {
		getElementById: () => root,
		querySelector: vi.fn(),
		createElement: () => ({ style: {} }),
		addEventListener: vi.fn(),
		fonts: { ready: Promise.resolve() },
	})
	vi.stubGlobal('window', { mygo: { on: vi.fn() }, addEventListener: vi.fn() })
	vi.stubGlobal('location', { origin: 'http://127.0.0.1:9000' })
	vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
	mocks.container.openApp.mockImplementationOnce(async () => {
		mocks.onHostMutation?.()
		game.runtimeType = 'game'
		mocks.onHostMutation?.()
		return game
	})
	let gameModeAtPresentation
	mocks.desktop.presentWindow.mockImplementationOnce(async () => { gameModeAtPresentation = toggle.mock.lastCall })

	await import('./index.js')
	expect(mocks.desktop.runtimeReady).toHaveBeenCalledOnce()
	expect(gameModeAtPresentation).toEqual(['runtime--game', true])

	mocks.container.application.getActiveView.mockReturnValue(program)
	mocks.onHostMutation()
	expect(toggle).toHaveBeenLastCalledWith('runtime--game', false)
})

it('reports failed startup to the caller and can close the resulting error window', async () => {
	const error = new Error('render resource load failed')
	mocks.app.whenReady.mockRejectedValueOnce(error)
	const status = { setAttribute: vi.fn() }
	const context = { scale: vi.fn(), fillRect: vi.fn(), fillText: vi.fn(), measureText: () => ({ actualBoundingBoxAscent: 20, actualBoundingBoxDescent: 4 }) }
	const root = { replaceChildren: vi.fn(), classList: { add: vi.fn() }, querySelectorAll: () => [], getBoundingClientRect: vi.fn() }
	vi.stubGlobal('document', {
		getElementById: id => id === 'root' ? root : status,
		querySelector: vi.fn(),
		createElement: () => ({ style: {}, getContext: () => context, toDataURL: () => 'data:image/png;base64,bG9nbw==' }),
		addEventListener: vi.fn(),
		fonts: { ready: Promise.resolve() },
	})
	vi.stubGlobal('window', { mygo: { on: vi.fn(), window: { close: vi.fn() } }, addEventListener: vi.fn() })
	vi.stubGlobal('location', { origin: 'http://127.0.0.1:9000' })
	const log = vi.spyOn(console, 'error').mockImplementation(() => {})
	try {
		await import('./index.js')
		expect(mocks.desktop.runtimeFailed).toHaveBeenCalledWith(error.message)
		expect(mocks.desktop.runtimeReady).not.toHaveBeenCalled()
		mocks.container.application.views = []
		const close = window.mygo.on.mock.calls.find(([name]) => name === 'desktop:close')[1]
		close()
		expect(window.mygo.window.close).toHaveBeenCalledOnce()
		expect(mocks.container.closeApp).not.toHaveBeenCalled()
	} finally { log.mockRestore() }
})
