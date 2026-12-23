export const systemInfoFields = {
	getWindowInfo: ['pixelRatio', 'screenWidth', 'screenHeight', 'windowWidth', 'windowHeight', 'statusBarHeight', 'safeArea', 'screenTop'],
	getAppBaseInfo: ['SDKVersion', 'enableDebug', 'host', 'language', 'version', 'theme', 'fontSizeScaleFactor', 'fontSizeSetting'],
	getDeviceInfo: ['abi', 'benchmarkLevel', 'brand', 'model', 'platform', 'system'],
}

class HostEnv {
	constructor() {
		this.listeners = new Set()
		this.reset()
	}

	reset() {
		this.active = false
		this.pages = new Map()
		this.shownPageId = undefined
		this.callbackPageId = undefined
		this.snapshot = {
			systemInfo: null,
			menuRect: null,
		}
	}

	init(snapshot = {}) {
		this.active = true
		this.snapshot = {
			...this.snapshot,
			...snapshot,
		}
	}

	setPage(bridgeId, patch) {
		const snapshot = { ...this.pages.get(bridgeId), ...patch }
		this.pages.set(bridgeId, snapshot)
		// The first resource load supplies the launch snapshot until a page is shown.
		this.shownPageId ??= bridgeId
		if (this.shownPageId === bridgeId) this.init(snapshot)
	}

	showPage(bridgeId, snapshot) {
		// 原生端切换已加载的 tab 只派发 pageShow，不会重入页面栈或附带新快照。
		this.shownPageId = bridgeId
		if (snapshot) this.setPage(bridgeId, snapshot)
	}

	removePage(bridgeId) {
		this.pages.delete(bridgeId)
		if (this.shownPageId === bridgeId) this.shownPageId = undefined
	}

	getPageId() {
		return this.callbackPageId ?? this.shownPageId
	}

	withPage(bridgeId, run) {
		if (!this.pages.has(bridgeId)) return run()
		const previous = this.callbackPageId
		this.callbackPageId = bridgeId
		// Page and component callbacks share a Worker. Scope only the synchronous call stack.
		try {
			return run()
		}
		finally {
			this.callbackPageId = previous
		}
	}

	update(patch = {}, bridgeId) {
		if (bridgeId) this.setPage(bridgeId, patch)
		else this.snapshot = { ...this.snapshot, ...patch }
		this.listeners.forEach(listener => listener(patch, this.snapshot))
	}

	onUpdate(listener) {
		this.listeners.add(listener)
		return () => this.listeners.delete(listener)
	}

	get(key) {
		if (!this.active) {
			return null
		}
		const snapshot = this.pages.get(this.getPageId()) ?? this.snapshot
		return snapshot[key] ?? null
	}

	getSystemInfo() {
		return this.get('systemInfo')
	}

	getMenuRect() {
		return this.get('menuRect')
	}
}

export default new HostEnv()
