import { getModuleInfo, hasModule, hasModuleUpdate, isWebWorker, modRequire, onModuleRollback, withModuleErrorHandler } from '@dimina/common'
import { disposeCanvasNodes, installMiniGameGlobals } from '../api/core/ui/canvas/canvas-node'
import { AppModule } from '../instance/app/app-module'
import { ComponentModule } from '../instance/component/component-module'
import { PageModule } from '../instance/page/page-module'
import message from './message'
import router from './router'

// The desktop host shows this text to the user. Keep stacks and arbitrary
// object fields inside the app's own error callbacks.
function describeModuleError(error) {
	let detail
	try {
		if (error !== null && typeof error === 'object') {
			const name = typeof error.name === 'string' ? error.name : ''
			const message = typeof error.message === 'string' && error.message
				? error.message
				: typeof error.errMsg === 'string' ? error.errMsg : ''
			detail = [name, message].filter(Boolean).join(': ')
		}
		else if (typeof error !== 'function') {
			detail = String(error)
		}
	}
	catch {
		// A thrown object may have getters that throw.
	}
	if (!detail) return 'Unknown module error'
	return detail.length > 1024 ? detail.slice(0, 1023) + '…' : detail
}

class Loader {
	constructor() {
		this.staticModules = {}
		this.deferredLoads = new Map()
		this.loadedScripts = new Set()
	}

	// A Promise callback can register a page after its factory returns. Only
	// one such load can own an unscoped Page() at a time. Normal synchronous
	// entries never take this path.
	deferLoad(request) {
		if (!this.pendingPage) return false
		this.deferredLoads.set(request.bridgeId, request)
		return true
	}

	finishRegistration({ bridgeId, resourceLoadId }) {
		const pending = this.pendingPage
		if (!pending || pending.bridgeId !== bridgeId) return
		if (resourceLoadId != null && resourceLoadId !== pending.resourceLoadId) return
		this.pendingPage = undefined
		if (!this.deferredLoads.size) return
		Promise.resolve().then(() => {
			for (const [id, body] of this.deferredLoads) {
				if (this.pendingPage) break
				this.deferredLoads.delete(id)
				message.handleMsg({ type: 'loadResource', body })
			}
		})
	}

	cancelRegistration(request) {
		const queued = this.deferredLoads.get(request.bridgeId)
		if (request.resourceLoadId == null || queued?.resourceLoadId === request.resourceLoadId) {
			this.deferredLoads.delete(request.bridgeId)
		}
		this.finishRegistration(request)
	}

	/**
	 * [Container] loadResource -> [Service] loadResource
	 * @param {*} opts
	 */
	loadResource(opts) {
		const { bridgeId, pagePath, root, resourceLoadId } = opts
		let loadingRoot = root
		withModuleErrorHandler(() => {
			if (isWebWorker) {
				// 普通分包直启时，App 和共享模块仍由主包提供。独立分包无需预载主包。
				const roots = opts.loadMainPackage ? ['main', root] : [root]
				for (const packageRoot of roots) {
					loadingRoot = packageRoot
					this.loadScript(`${packageRoot}/logic.js`, opts)
				}
			}
			this.loadModules(opts)
		}, (error, moduleId) => {
			// Only send strings across the bridge. The original exception continues
			// to the message handler for App.onError and wx.onError.
			const detail = describeModuleError(error)
			const source = moduleId ?? `${loadingRoot}/logic.js`
			const location = source === pagePath ? pagePath : `${pagePath} (${source})`
			message.invoke({
				type: 'serviceResourceLoadFailed',
				target: 'service',
				body: { bridgeId, pagePath, resourceLoadId, errors: [`Failed to load ${location}: ${detail}`] },
			})
		})
		message.invoke({
			type: 'serviceResourceLoaded',
			target: 'service',
			body: { bridgeId, resourceLoadId },
		})
		return true
	}

	loadScript(path, { appId, baseUrl, resourceUrls, resourceContents }) {
		if (this.loadedScripts.has(path)) return
		if (resourceContents && Object.hasOwn(resourceContents, path)) {
			// eslint-disable-next-line no-new-func -- Execute compiled modules inside the app runtime, like importScripts.
			new Function(resourceContents[path])()
		}
		else {
			globalThis.importScripts(resourceUrls?.[path] ?? `${baseUrl}${appId}/${path}`)
		}
		this.loadedScripts.add(path)
	}

	loadModules(opts) {
		const { bridgeId, pagePath, runtimeType } = opts
		// 防止 App 声明周期调用的 API 找不到对应的 Bridge
		router.setInitId(bridgeId)
		if (runtimeType === 'game') {
			disposeCanvasNodes(bridgeId)
			installMiniGameGlobals()
			modRequire(pagePath)
			return
		}
		// 独立分包不会打包主包 app 模块。与微信运行库一致，此时允许
		// 分包依赖通过 getApp({ allowDefault: true }) 使用默认 App；等主包
		// app 模块真正加载后，runtime 会把默认对象合并进正式 App 实例。
		if (hasModule('app')) {
			modRequire('app')
		}
		modRequire(pagePath)
		const info = getModuleInfo(pagePath) ?? (globalThis.__extraInfo?.path === pagePath ? globalThis.__extraInfo : undefined)
		const page = this.staticModules[pagePath]
		if (info && page?.extraInfo !== info) {
			this.pendingPage = { info, bridgeId, resourceLoadId: opts.resourceLoadId }
		}
		else if (hasModuleUpdate()) {
			this.refreshComponents(page?.usingComponents, new Set())
		}
	}

	// A cached page factory does not require its children again. Only walk
	// the registered graph if a bundle replaced an existing definition.
	refreshComponents(usingComponents, seen) {
		if (!usingComponents) return
		for (const path of Object.values(usingComponents)) {
			if (seen.has(path)) continue
			seen.add(path)
			if (hasModuleUpdate(path)) modRequire(path)
			this.refreshComponents(this.staticModules[path]?.usingComponents, seen)
		}
	}

	/**
	 * 创建逻辑层 App 映射实例
	 * @param {*} moduleInfo
	 */
	createAppModule(moduleInfo) {
		const appModule = new AppModule(moduleInfo)
		this.staticModules[AppModule.type] = appModule
	}

	/**
	 *创建逻辑层 Page/Component 映射实例
	 * [Container]loadResource -> [Service]loadResource -> globalThis.Page/globalThis.Component -> create
	 * @param {*} moduleInfo {{data: object, method: object}} 模块逻辑信息
	 * @param {*} extraInfo {{path: string, component: boolean, usingComponents: object}} 模块额外信息
	 * @param {*} type {{type: string}} type
	 */
	createModule(moduleInfo, extraInfo, type) {
		if (!extraInfo) {
			const pending = this.pendingPage
			if (!pending) throw new Error('Page or Component called outside a module registration')
			try {
				return this.createModule(moduleInfo, pending.info, type)
			}
			finally {
				this.finishRegistration(pending)
			}
		}
		const { path, usingComponents } = extraInfo
		// Identical definitions keep their AMD record. A redefinition gets
		// its own metadata even if only the page JSON or the factory changed.
		const previous = this.staticModules[path]
		if (previous?.extraInfo === extraInfo) {
			return
		}

		if (usingComponents) {
			for (const componentPath of Object.values(usingComponents)) {
				modRequire(componentPath)
			}
		}

		// Page/Component preparation writes options and merged behavior
		// fields. Keep the original require() export intact for later loads.
		moduleInfo = { ...moduleInfo }
		if (type === PageModule.type) {
			const pageModule = new PageModule(moduleInfo, extraInfo)
			this.staticModules[path] = pageModule
		}
		else if (type === ComponentModule.type) {
			const componentModule = new ComponentModule(moduleInfo, extraInfo)
			this.staticModules[path] = componentModule
		}
		else {
			console.error(`[service] createModule ${type} error`)
			return
		}
		// Page()/Component() may run before the factory throws. Successful
		// dependencies remain cached and must keep their own registrations.
		const registered = this.staticModules[path]
		onModuleRollback(() => {
			if (this.staticModules[path] !== registered) return
			if (previous) this.staticModules[path] = previous
			else delete this.staticModules[path]
		})
	}

	getPropsByPath(usingComponents) {
		const res = {}
		this.getComponentProps(res, usingComponents)
		return res
	}

	getComponentProps(res, usingComponents) {
		if (!usingComponents) {
			return
		}

		for (const componentPath of Object.values(usingComponents)) {
			const component = this.staticModules[componentPath]
			if (!component || res[componentPath]) {
				continue
			}
			res[componentPath] = component.getProps()
			this.getComponentProps(res, component.usingComponents)
		}
	}

	getAppModule() {
		return this.staticModules[AppModule.type]
	}

	getModuleByPath(path) {
		return this.staticModules[path]
	}
}

export default new Loader()
