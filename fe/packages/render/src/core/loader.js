import { enableRpxPixelConversion, APP_RPX_VALUES_PROPERTY, PAGE_RPX_VALUES_PROPERTY } from '@dimina/common'
import message from './message'
import { Module } from './module'

class Loader {
	constructor() {
		this.staticModules = {}
	}

	async loadResource(opts) {
		const { bridgeId, appId, pagePath, root, baseUrl, resourceLoadId, runtimeType, resourceUrls, resourceContents } = opts
		if (runtimeType === 'game') {
			this.reportResourceLoaded({ bridgeId, resourceLoadId })
			return true
		}

		const filename = pagePath.replace(/\//g, '_')
		const appStyleResourcePath = resourceUrls?.['main/app.css'] ?? `${baseUrl}${appId}/main/app.css`
		const styleResourcePath = resourceUrls?.[`${root}/${filename}.css`] ?? `${baseUrl}${appId}/${root}/${filename}.css`
		const viewResourcePath = resourceUrls?.[`${root}/${filename}.js`] ?? `${baseUrl}${appId}/${root}/${filename}.js`

		const results = await Promise.allSettled([
			this.loadStyleFile(appStyleResourcePath, resourceContents?.['main/app.css']),
			this.loadStyleFile(styleResourcePath, resourceContents?.[`${root}/${filename}.css`]),
			this.loadScriptFile(viewResourcePath, resourceContents?.[`${root}/${filename}.js`]),
		])

		const errors = results
			.filter(result => result.status === 'rejected')
			.map(result => result.reason instanceof Error ? result.reason.message : String(result.reason))
		if (errors.length) {
			this.reportResourceLoadFailed({ bridgeId, pagePath, errors, resourceLoadId })
			return false
		}

		try {
			const rootStyle = window.getComputedStyle(document.documentElement)
			// App and page styles can be served from different versions of the Web cache.
			const [appFormat, ...appValues] = rootStyle.getPropertyValue(APP_RPX_VALUES_PROPERTY).trim().split(/\s+/)
			const [pageFormat, ...pageValues] = rootStyle.getPropertyValue(PAGE_RPX_VALUES_PROPERTY).trim().split(/\s+/)
			if (appFormat === 'enabled' && pageFormat === appFormat) {
				enableRpxPixelConversion(appValues.concat(pageValues).map(Number))
			}
			window.modRequire(pagePath)
		}
		catch (error) {
			this.reportResourceLoadFailed({
				bridgeId,
				pagePath,
				resourceLoadId,
				errors: [error instanceof Error ? error.message : String(error)],
			})
			return false
		}

		this.reportResourceLoaded({ bridgeId, resourceLoadId })
		return true
	}

	reportResourceLoaded({ bridgeId, resourceLoadId }) {
		message.invoke({
			type: 'renderResourceLoaded',
			target: 'service',
			body: {
				bridgeId,
				resourceLoadId,
			},
		})
	}

	reportResourceLoadFailed({ bridgeId, pagePath, errors, resourceLoadId }) {
		console.error('[system]', '[render]', `资源加载失败: ${errors.join('; ')}`)
		message.invoke({
			type: 'renderResourceLoadFailed',
			target: 'service',
			body: {
				bridgeId,
				resourceLoadId,
				pagePath,
				errors,
			},
		})
	}

	loadStyleFile(path, content) {
		if (typeof content === 'string') {
			const style = document.createElement('style')
			style.textContent = content
			document.head.append(style)
			return Promise.resolve()
		}
		return new Promise((resolve, reject) => {
			const style = document.createElement('link')
			style.rel = 'stylesheet'
			style.href = path
			style.onload = () => {
				resolve()
			}
			style.onerror = () => {
				reject(new Error(`样式文件加载失败: ${path}`))
			}
			document.head.append(style)
		})
	}

	loadScriptFile(path, content) {
		if (typeof content === 'string') {
			// eslint-disable-next-line no-new-func -- Execute host-provided compiled view modules inside the render realm.
			try { new Function(content)(); return Promise.resolve() }
			catch (error) { return Promise.reject(error) }
		}
		return new Promise((resolve, reject) => {
			const script = document.createElement('script')
			script.src = path
			script.onload = () => {
				resolve()
			}
			script.onerror = () => {
				reject(new Error(`脚本文件加载失败: ${path}`))
			}
			document.head.append(script)
		})
	}

	/**
	 * 创建渲染层映射实例
	 * window.Module -> create
	 * @param {{path: string, scopeId: string, usingComponents: object, render: Function}} moduleInfo
	 */
	createModule(moduleInfo) {
		const { path, usingComponents, componentPlaceholder = {} } = moduleInfo
		if (this.staticModules[path]) {
			return
		}

		this.staticModules[path] = new Module(moduleInfo)

		for (const [componentName, componentPath] of Object.entries(usingComponents)) {
			try {
				window.modRequire(componentPath)
			}
			catch (error) {
				const placeholderName = componentPlaceholder[componentName]
				const placeholderPath = placeholderName && usingComponents[placeholderName]
				if (!placeholderPath) {
					throw error
				}
				window.modRequire(placeholderPath)
			}
		}
	}

	/**
	 * serviceResourceLoaded && renderResourceLoaded ->
	 * [Container]resourceLoaded -> [Service]resourceLoaded -> [Service]initialDataReady -> [Container]initialDataReady -> [Render]setInitialData
	 * @param {*} initialData
	 */
	setInitialData(initialData) {
		const componentStyleIsolations = new Map()
		for (const [path, data] of Object.entries(initialData)) {
			if (!data) {
				continue
			}
			const module = this.staticModules[path]
			if (!module) {
				continue
			}
			module.setInitialData(data)
			if (module.styleIsolation) {
				componentStyleIsolations.set(module.moduleInfo.id, module.styleIsolation)
			}
		}
		return componentStyleIsolations
	}

	getModuleByPath(path) {
		return this.staticModules[path]
	}
}

export default new Loader()
