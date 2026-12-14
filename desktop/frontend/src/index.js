import { createContainer } from '@dimina/fe-container-sdk'
import '@dimina/fe-container-sdk/style.css'
import { desktop, registerDesktopApis, registerHostApis, dispatchRuntimeEvent } from './native.js'
import { AppListView, getAppInfo } from '@dimina/container-ui'
import desktopConfig from '../../mygo.json'
import '@dimina/container-ui/style.css'
import './style.css'
import './app-list.css'

const root = document.getElementById('root')

async function presentWindow() {
	// A hidden WKWebView can pause animation frames. Wait for the loading UI's
	// assets and force layout instead, before allowing the native window to show.
	await document.fonts.ready
	await Promise.all(Array.from(root.querySelectorAll('img'), img => img.decode().catch(() => {})))
	root.getBoundingClientRect()
	await desktop.presentWindow()
}

function showError(error) {
	console.error('[desktop]', error)
	let status = document.getElementById('status')
	if (!status) {
		status = document.createElement('div')
		status.id = 'status'
		status.setAttribute('role', 'alert')
		root.appendChild(status)
	}
	status.textContent = error?.message || String(error)
	status.hidden = false
}

async function launcher() {
	root.innerHTML = `<main class="desktop-library">
		<header class="desktop-library__navigation"><h1>星河小程序</h1></header>
		<div id="status" role="alert" hidden></div>
	</main>`
	const library = new AppListView({
		loadApps: async () => (await desktop.listApps()).map(getAppInfo),
		onOpen: app => desktop.openApp(app.appId),
		refreshable: true,
		action: {
			label: '导入小程序',
			refreshAfter: true,
			onClick: async () => {
				try { await desktop.importApp() }
				catch (error) {
					if (String(error?.message).includes('已取消导入')) return false
					throw error
				}
			},
		},
	})
	root.firstElementChild.appendChild(library.el)
	const onFind = (event) => {
		if ((event.metaKey || event.ctrlKey) && event.key === 'f') { event.preventDefault(); library.search.focus() }
	}
	window.addEventListener('keydown', onFind)
	window.addEventListener('pagehide', () => {
		library.destroy()
		window.removeEventListener('keydown', onFind)
	}, { once: true })
	await library.refresh()
}

async function openMiniProgram(bootstrap) {
	const appInfo = getAppInfo(bootstrap.app)
	const dragRegion = document.querySelector('.desktop-window-drag-region')
	root.replaceChildren(dragRegion)
	root.classList.add('runtime')
	const fixedViewport = bootstrap.fixedViewport
	if (fixedViewport) {
		const { width, height } = fixedViewport
		root.style.setProperty('--desktop-viewport-width', `${width}px`)
		root.style.setProperty('--desktop-viewport-height', `${height}px`)
		root.classList.add('runtime--fixed')
		document.body.classList.add('desktop-fixed-viewport')
		const fitViewport = () => {
			const { innerWidth, innerHeight } = window
			if (!innerWidth || !innerHeight) return
			const scale = innerWidth / width
			root.style.setProperty('--desktop-viewport-height', `${innerHeight / scale}px`)
			root.style.setProperty('--desktop-viewport-scale', scale)
		}
		fitViewport()
		window.addEventListener('resize', fitViewport)
		window.addEventListener('pagehide', () => window.removeEventListener('resize', fitViewport), { once: true })
	}
	document.title = bootstrap.app.name
	const generation = bootstrap.diagnosticsGeneration
	const pendingReports = new Set()
	const reportEvent = generation ? ({ phase, pagePath, bridgeId, resourceLoadId, failure }) => {
		if (pendingReports.size >= 200) return
		const report = desktop.recordLaunchDiagnostic(generation, { phase, pagePath, bridgeId, resourceLoadId, failure })
			.catch(() => {})
		pendingReports.add(report)
		void report.then(() => pendingReports.delete(report))
	} : undefined
	const container = createContainer({
		mount: root,
		shell: {
			getStatusBarRect: () => {
				if (!fixedViewport) return dragRegion.getBoundingClientRect()
				const { clientWidth: width, clientHeight: height } = dragRegion
				return { top: 0, left: 0, width, height, right: width, bottom: height }
			},
			useLayoutGeometry: true,
			fixedViewport: Boolean(fixedViewport),
		},
		launchDiagnostics: bootstrap.launchDiagnostics ? { versions: { host: desktopConfig.version }, onEvent: reportEvent } : undefined,
		appTransitions: false,
		urlSync: false,
		resourceBaseUrl: bootstrap.resourceBaseUrl,
		pageFrameUrl: new URL('pageFrame.html', bootstrap.baseUrl).href,
		allowedOrigins: [location.origin],
		synchronousApiUrl: bootstrap.synchronousApiUrl,
		hostSystemInfo: { platform: bootstrap.platform, brand: 'desktop', model: bootstrap.arch, system: bootstrap.system, version: desktopConfig.version },
		getAppInfo: () => appInfo,
		onAppWillDismiss: () => desktop.prepareToClose(),
		onAppDismiss: () => { if (!container.application.views.length) window.mygo.window.close() },
		onAppLaunchError: error => showError(error || new Error('小程序启动失败')),
	})
	if (bootstrap.launchDiagnostics) {
		window.diminaGetLaunchDiagnostics = () => container.getLaunchDiagnostics()
	}
	const { application } = container
	let observedView
	const dragRegionObserver = new MutationObserver(() => {
		const view = application.getActiveView()
		// Observe just the shell and active view. The SDK sets the game class when it reads the manifest.
		if (view !== observedView) {
			observedView = view
			dragRegionObserver.disconnect()
			dragRegionObserver.observe(application.el, { childList: true })
			if (view) dragRegionObserver.observe(view.el, { attributes: true, attributeFilter: ['class'] })
		}
		root.classList.toggle('runtime--game', view?.runtimeType === 'game')
	})
	dragRegionObserver.observe(application.el, { childList: true })
	registerDesktopApis(container, bootstrap.runtimeApis)
	if (Array.isArray(bootstrap.nativeApis)) registerHostApis(container, bootstrap.nativeApis)
	window.mygo.on('desktop:native-apis', names => registerHostApis(container, names))
	const setVisible = (visible) => {
		if (visible) container.application.wakeActiveView()
		else container.application.sleepActiveView()
	}
	window.mygo.on('desktop:visible', setVisible)
	window.mygo.on('desktop:close', () => {
		if (container.application.views.length) container.closeApp()
		else window.mygo.window.close()
	})
	document.addEventListener('visibilitychange', () => setVisible(!document.hidden))
	window.addEventListener('pagehide', () => {
		dragRegionObserver.disconnect()
		container.closeApp()
	})
	let currentApp
	const pendingEvents = []
	window.mygo.on('desktop:event', event => currentApp ? dispatchRuntimeEvent(currentApp, event) : pendingEvents.push(event))
	let lastHeight = fixedViewport ? root.clientHeight : undefined
	let app
	try {
		app = await container.openApp({ appId: bootstrap.app.appId, path: bootstrap.app.path })
		currentApp = app
		for (const event of pendingEvents) dispatchRuntimeEvent(app, event)
		pendingEvents.length = 0
		await presentWindow()
		await app.whenReady()
	}
	finally {
		if (pendingReports.size) await Promise.all(pendingReports)
	}
	const observer = new ResizeObserver(() => {
		// A proportional window resize changes only the scale, not the page layout.
		if (fixedViewport) {
			if (lastHeight === root.clientHeight) return
			lastHeight = root.clientHeight
		}
		// restartMiniProgram replaces the app instance without replacing the window.
		application.getActiveView()?.notifyViewportChange?.()
	})
	observer.observe(root)
	window.addEventListener('pagehide', () => observer.disconnect(), { once: true })
	await desktop.runtimeReady()
}

let bootstrap
try {
	bootstrap = await desktop.bootstrap()
	if (bootstrap.localDiagnostics) window.diminaGetDiagnosticsJSON = () => desktop.localDiagnosticsJSON()
	if (bootstrap.app) await openMiniProgram(bootstrap)
	else await launcher()
}
catch (error) {
	showError(error)
	if (bootstrap?.app) {
		try { await desktop.runtimeFailed(error?.message || String(error)) }
		catch (reportError) { console.error('[desktop] cannot report startup error', reportError) }
		try { await presentWindow() }
		catch (presentationError) { console.error('[desktop] cannot present error window', presentationError) }
	}
}
