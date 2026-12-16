import { createPackageAssetResolver, disableRpxPixelConversion, enableRpxPixelConversion, resolveStyleUrls, APP_RPX_VALUES_PROPERTY, PAGE_RPX_VALUES_PROPERTY, PACKAGE_ASSET_RESOLVER } from '@dimina/common'
import { resolveLinkedStyleUrls } from './linked-styles'
import message from './message'
import { Module } from './module'

function activateStyles(styles, linkedResolvers) {
	for (const style of styles) {
		const resolve = linkedResolvers?.get(style)
		// Removing a link's media attribute can reload the sheet in WebKit,
		// discarding CSSOM edits and hiding its rpx markers during activation.
		if (style.tagName !== 'LINK' || !style.sheet?.media) style.removeAttribute('media')
		const media = style.sheet?.media
		if (media) media.mediaText = ''
		if (resolve && style.sheet) resolveLinkedStyleUrls(style.sheet, resolve)
	}
}

function readRpxValues() {
	const rootStyle = window.getComputedStyle(document.documentElement)
	const [appFormat, ...appValues] = rootStyle.getPropertyValue(APP_RPX_VALUES_PROPERTY).trim().split(/\s+/)
	const [pageFormat, ...pageValues] = rootStyle.getPropertyValue(PAGE_RPX_VALUES_PROPERTY).trim().split(/\s+/)
	return appFormat === 'enabled' && pageFormat === appFormat ? appValues.concat(pageValues).map(Number) : null
}

function appendExternalResource(element, signal, failureMessage, placeholder) {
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
		if (placeholder) placeholder.replaceWith(element)
		else document.head.append(element)
	})
}

async function loadPackageStyle(style, url, resolveAsset, signal) {
	// Host policy can allow linked stylesheets while blocking inline styles or
	// fetch. In that case keep the original link in the same cascade position.
	if (!style.sheet) return false
	let response
	try {
		response = await fetch(url, { signal, headers: { Accept: 'text/css,*/*;q=0.1' } })
	}
	catch {
		return false
	}
	// Keep the browser's native content negotiation and URL base for CDN redirects.
	if (response.status === 406 || (response.url && new URL(response.url).origin !== new URL(url).origin)) return false
	const type = response.headers.get('content-type')
	if (!response.ok || (type && !/^text\/css(?:\s*;|$)/i.test(type))) {
		throw new Error(`样式文件加载失败: ${url}`)
	}
	const css = await response.text()
	if (!signal.aborted) style.textContent = resolveStyleUrls(css, resolveAsset, response.url || url)
	return Boolean(style.sheet)
}

class Loader {
	constructor() {
		this.staticModules = {}
		this.pendingLoad = null
		this.readyPage = null
		this.activeStyles = []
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
		if (this.readyPage) {
			for (const style of this.readyPage.styles) style.remove()
			this.readyPage = null
		}
		// Only the Web container supplies an explicit package base. Native hosts
		// resolve package paths through their own resource handlers.
		const packageBase = document.head.querySelector('base[href]')?.href
		const resolveAsset = createPackageAssetResolver(appId, packageBase)
		if (runtimeType === 'game') {
			for (const style of this.activeStyles) style.remove()
			this.activeStyles = []
			document[PACKAGE_ASSET_RESOLVER] = resolveAsset
			disableRpxPixelConversion()
			this.reportResourceLoaded({ bridgeId, resourceLoadId })
			return true
		}

		const load = { controller: new AbortController(), styles: [], script: null, packageBase, resolveAsset }
		if (packageBase && !opts.imageAssets) load.legacyAppId = appId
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
		load.script?.remove()

		const errors = results
			.filter(result => result.status === 'rejected')
			.map(result => result.reason instanceof Error ? result.reason.message : String(result.reason))
		if (errors.length) {
			this.pendingLoad = null
			for (const style of load.styles) style.remove()
			this.reportResourceLoadFailed({ bridgeId, pagePath, errors, resourceLoadId })
			return false
		}

		try {
			window.modRequire(pagePath)
		}
		catch (error) {
			if (this.pendingLoad !== load) return false
			this.pendingLoad = null
			for (const style of load.styles) style.remove()
			this.reportResourceLoadFailed({
				bridgeId,
				pagePath,
				resourceLoadId,
				errors: [error instanceof Error ? error.message : String(error)],
			})
			return false
		}

		if (this.pendingLoad !== load) return false
		this.pendingLoad = null
		this.readyPage = {
			bridgeId, pagePath, resourceLoadId, styles: load.styles, linkedResolvers: load.linkedResolvers,
			// Dynamic image lookup is also needed on root deployments, where
			// stylesheets can still be loaded directly by the browser.
			resolveAsset: opts.imageAssets ? createPackageAssetResolver(appId, packageBase, opts.imageAssets) : resolveAsset,
		}
		this.reportResourceLoaded({ bridgeId, resourceLoadId })
		return true
	}

	getReadyPage({ bridgeId, pagePath, resourceLoadId }) {
		const page = this.readyPage
		if (page && page.bridgeId === bridgeId && page.pagePath === pagePath
			&& (page.resourceLoadId ?? null) === (resourceLoadId ?? null)) return page
	}

	activatePageStyles(page) {
		if (!page || this.readyPage !== page) return false
		this.readyPage = null
		// The outgoing view has unmounted, so only the incoming pair can contribute format markers.
		for (const style of this.activeStyles) style.remove()
		this.activeStyles = page.styles
		document[PACKAGE_ASSET_RESOLVER] = page.resolveAsset
		activateStyles(this.activeStyles, page.linkedResolvers)
		const values = readRpxValues()
		if (values === null) disableRpxPixelConversion()
		else enableRpxPixelConversion(values)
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
		const { styles, packageBase, legacyAppId, controller: { signal } } = load
		const inline = typeof content === 'string'
		const url = packageBase && new URL(path, document.baseURI).href
		const packageUrl = url?.startsWith(packageBase) ? url : undefined
		// Before the image index, DMCC could emit appId/main/static/... in CSS.
		// Even at the Web root, the browser would prepend appId/main/ again.
		// Limit rewriting to this app's stylesheets, leaving other links alone.
		const resolveAsset = !load.resolveAsset && legacyAppId && packageUrl?.startsWith(`${packageBase}${legacyAppId}/`)
			? createPackageAssetResolver(legacyAppId, packageBase, undefined, { legacyStylesheet: true })
			: load.resolveAsset
		const index = styles.length
		let style
		if (inline || (resolveAsset && packageUrl)) {
			style = document.createElement('style')
			style.media = 'not all'
			styles.push(style)
			if (inline) style.textContent = resolveStyleUrls(content, resolveAsset, packageUrl)
			// Reserve cascade order before the two independent requests complete.
			document.head.append(style)
			if (inline || await loadPackageStyle(style, packageUrl, resolveAsset, signal) || signal.aborted) return
		}
		const link = document.createElement('link')
		link.media = 'not all'
		link.rel = 'stylesheet'
		link.href = path
		if (style && legacyAppId) {
			load.linkedResolvers ??= new Map()
			load.linkedResolvers.set(link, resolveAsset)
		}
		styles[index] = link
		return appendExternalResource(link, signal, `样式文件加载失败: ${path}`, style)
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
