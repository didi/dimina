import { createContainer } from '@dimina/fe-container-sdk'
import '@dimina/fe-container-sdk/style.css'

const mount = document.getElementById('mount')
const params = new URLSearchParams(location.search)

async function start() {
	try {
		const container = createContainer({
			mount,
			apis: window.testApis,
			extModules: window.testExtModules,
			resourceBaseUrl: '/',
			pageFrameUrl: '/pageFrame.html',
			appTransitions: false,
			urlSync: false,
		})
		const miniApp = await container.openApp({ appId: params.get('appId'), path: params.get('path') ?? undefined })
		await miniApp.whenReady()
		mount.dataset.startup = 'ready'
	}
	catch (error) {
		mount.dataset.error = `Mini program startup failed: ${error?.message ?? String(error)}`
		mount.dataset.startup = 'failed'
	}
}

start()
