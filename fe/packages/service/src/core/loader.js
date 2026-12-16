import { hasModule, isWebWorker, modRequire, onModuleRollback, withModuleErrorHandler } from '@dimina/common'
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
	}

	/**
	 * [Container] loadResource -> [Service] loadResource
	 * @param {*} opts
	 */
	loadResource(opts) {
		const { bridgeId, pagePath, root, resourceLoadId } = opts
		withModuleErrorHandler(() => this.loadModules(opts), (error, moduleId) => {
			// Only send strings across the bridge. The original exception continues
			// to the message handler for App.onError and wx.onError.
			const detail = describeModuleError(error)
			const source = moduleId ?? `${root}/logic.js`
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

	loadModules(opts) {
		const { appId, bridgeId, pagePath, root, baseUrl, runtimeType, resourceUrls, resourceContents } = opts
		// webworker 需要主动加载资源
		if (isWebWorker) {
			this.isScriptLoaded = this.isScriptLoaded || {}
			if (!this.isScriptLoaded[root]) {
				const logicResourcePath = resourceUrls?.[`${root}/logic.js`] ?? `${baseUrl}${appId}/${root}/logic.js`
				if (resourceContents && Object.hasOwn(resourceContents, `${root}/logic.js`)) {
					// eslint-disable-next-line no-new-func -- Execute compiled modules inside the app runtime, like importScripts.
					new Function(resourceContents[`${root}/logic.js`])()
				} else {
					globalThis.importScripts(logicResourcePath)
				}
				this.isScriptLoaded[root] = true
			}
		}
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
		const { path, usingComponents } = extraInfo
		if (this.staticModules[path]) {
			return
		}

		if (usingComponents) {
			for (const componentPath of Object.values(usingComponents)) {
				modRequire(componentPath)
			}
		}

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
			if (this.staticModules[path] === registered) delete this.staticModules[path]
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
