import { disableRpxPixelConversion, enableRpxPixelConversion, APP_RPX_VALUES_PROPERTY, PAGE_RPX_VALUES_PROPERTY } from '@dimina/common'
import message from './message'
import { Module } from './module'

function setStylesActive(styles, active) {
	for (const style of styles) style.media = active ? '' : 'not all'
}

function readRpxValues() {
	const rootStyle = window.getComputedStyle(document.documentElement)
	const [appFormat, ...appValues] = rootStyle.getPropertyValue(APP_RPX_VALUES_PROPERTY).trim().split(/\s+/)
	const [pageFormat, ...pageValues] = rootStyle.getPropertyValue(PAGE_RPX_VALUES_PROPERTY).trim().split(/\s+/)
	return appFormat === 'enabled' && pageFormat === appFormat ? appValues.concat(pageValues).map(Number) : null
}

function setRpxValues(values) {
	if (values === null) disableRpxPixelConversion()
	else enableRpxPixelConversion(values)
}

function appendExternalResource(element, signal, failureMessage) {
	return new Promise((resolve, reject) => {
		const finish = (error) => {
			signal.removeEventListener('abort', cancel)
			element.onload = null
			element.onerror = null
			if (error) reject(error)
			else resolve()
		}
		const cancel = () => finish()
		if (signal.aborted) {
			cancel()
			return
		}
		signal.addEventListener('abort', cancel, { once: true })
		element.onload = () => finish()
		element.onerror = () => finish(new Error(failureMessage))
		document.head.append(element)
	})
}

class Loader {
	constructor() {
		this.staticModules = {}
		this.pendingLoad = null
		this.activeStyles = []
		this.activeRpxValues = null
	}

	async loadResource(opts) {
		const { bridgeId, appId, pagePath, root, baseUrl, resourceLoadId, runtimeType, resourceUrls, resourceContents } = opts
		if (this.pendingLoad) {
			const { controller, styles, script } = this.pendingLoad
			this.pendingLoad = null
			controller.abort()
			for (const style of styles) style.remove()
			script?.remove()
		}
		if (runtimeType === 'game') {
			for (const style of this.activeStyles) style.remove()
			this.activeStyles = []
			this.activeRpxValues = null
			disableRpxPixelConversion()
			this.reportResourceLoaded({ bridgeId, resourceLoadId })
			return true
		}

		const load = { controller: new AbortController(), styles: [], script: null }
		this.pendingLoad = load
		const filename = pagePath.replace(/\//g, '_')
		const appStyleResourcePath = resourceUrls?.['main/app.css'] ?? `${baseUrl}${appId}/main/app.css`
		const styleResourcePath = resourceUrls?.[`${root}/${filename}.css`] ?? `${baseUrl}${appId}/${root}/${filename}.css`
		const viewResourcePath = resourceUrls?.[`${root}/${filename}.js`] ?? `${baseUrl}${appId}/${root}/${filename}.js`

		const results = await Promise.allSettled([
			this.loadStyleFile(appStyleResourcePath, resourceContents?.['main/app.css'], load),
			this.loadStyleFile(styleResourcePath, resourceContents?.[`${root}/${filename}.css`], load),
			this.loadScriptFile(viewResourcePath, resourceContents?.[`${root}/${filename}.js`], load),
		])
		if (this.pendingLoad !== load) return false
		this.pendingLoad = null
		load.script?.remove()

		const errors = results
			.filter(result => result.status === 'rejected')
			.map(result => result.reason instanceof Error ? result.reason.message : String(result.reason))
		if (errors.length) {
			for (const style of load.styles) style.remove()
			this.reportResourceLoadFailed({ bridgeId, pagePath, errors, resourceLoadId })
			return false
		}

		// Redirects can reuse the document. Only the incoming pair can contribute its format markers.
		setStylesActive(this.activeStyles, false)
		setStylesActive(load.styles, true)
		let rpxValues
		try {
			rpxValues = readRpxValues()
			setRpxValues(rpxValues)
			window.modRequire(pagePath)
		}
		catch (error) {
			for (const style of load.styles) style.remove()
			setStylesActive(this.activeStyles, true)
			setRpxValues(this.activeRpxValues)
			this.reportResourceLoadFailed({
				bridgeId,
				pagePath,
				resourceLoadId,
				errors: [error instanceof Error ? error.message : String(error)],
			})
			return false
		}

		for (const style of this.activeStyles) style.remove()
		this.activeStyles = load.styles
		this.activeRpxValues = rpxValues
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

	async loadStyleFile(path, content, load) {
		const inline = typeof content === 'string'
		const style = document.createElement(inline ? 'style' : 'link')
		style.media = 'not all'
		load.styles.push(style)
		if (inline) {
			style.textContent = content
			document.head.append(style)
			return
		}
		style.rel = 'stylesheet'
		style.href = path
		return appendExternalResource(style, load.controller.signal, `样式文件加载失败: ${path}`)
	}

	async loadScriptFile(path, content, load) {
		if (typeof content === 'string') {
			// eslint-disable-next-line no-new-func -- Execute host-provided compiled view modules inside the render realm.
			new Function(content)()
			return
		}
		const script = document.createElement('script')
		script.src = path
		load.script = script
		return appendExternalResource(script, load.controller.signal, `脚本文件加载失败: ${path}`)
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
