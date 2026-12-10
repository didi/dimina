import { isRpxPixelConversionEnabled, transformRpx, APP_RPX_VALUES_PROPERTY, PAGE_RPX_VALUES_PROPERTY, rpxReference, rpxVariableName } from '@dimina/common'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))

vi.mock('../src/core/message', () => ({
	default: { invoke },
}))

import loader from '../src/core/loader'

function inlineResources(page, appCss, pageCss) {
	return {
		bridgeId: 'reused-bridge',
		resourceLoadId: `load-${page}`,
		appId: 'app',
		pagePath: `pages/${page}`,
		root: 'main',
		baseUrl: '/',
		resourceContents: {
			'main/app.css': appCss,
			[`main/pages_${page}.css`]: pageCss,
			[`main/pages_${page}.js`]: '',
		},
	}
}

describe('render resource loader', () => {
	beforeEach(() => {
		invoke.mockReset()
		window.modRequire = vi.fn()
		loader.staticModules = {}
		vi.restoreAllMocks()
	})
	afterEach(() => loader.loadResource({ runtimeType: 'game' }))

	it('loads a declared placeholder when the target component module is unavailable', () => {
		window.modRequire.mockImplementation((modulePath) => {
			if (modulePath === '/components/async-card') {
				throw new Error(`module ${modulePath} not found`)
			}
		})

		loader.createModule({
			path: '/components/shell',
			usingComponents: {
				'async-card': '/components/async-card',
				'loading-card': '/components/loading-card',
			},
			componentPlaceholder: {
				'async-card': 'loading-card',
			},
		})

		expect(window.modRequire).toHaveBeenCalledWith('/components/async-card')
		expect(window.modRequire).toHaveBeenCalledWith('/components/loading-card')
		expect(loader.getModuleByPath('/components/shell')).toBeDefined()
	})

	it('reports loaded only after every resource and the page module succeed', async () => {
		vi.spyOn(document.head, 'append').mockImplementation((element) => {
			queueMicrotask(() => element.onload())
			return element
		})

		await expect(loader.loadResource({
			bridgeId: 'bridge-success',
			resourceLoadId: 'load-success',
			appId: 'app',
			pagePath: 'pages/index/index',
			root: 'main',
			baseUrl: '/',
		})).resolves.toBe(true)

		expect(window.modRequire).toHaveBeenCalledWith('pages/index/index')
		expect(invoke).toHaveBeenCalledWith({
			type: 'renderResourceLoaded',
			target: 'service',
			body: { bridgeId: 'bridge-success', resourceLoadId: 'load-success' },
		})
	})

	it('acknowledges a mini game without loading page view or style resources', async () => {
		const append = vi.spyOn(document.head, 'append')
		await expect(loader.loadResource({
			bridgeId: 'bridge-game',
			resourceLoadId: 'load-game',
			appId: 'game-app',
			pagePath: 'game',
			root: 'main',
			baseUrl: '/',
			runtimeType: 'game',
		})).resolves.toBe(true)

		expect(append).not.toHaveBeenCalled()
		expect(window.modRequire).not.toHaveBeenCalled()
		expect(invoke).toHaveBeenCalledWith(expect.objectContaining({
			type: 'renderResourceLoaded',
			body: { bridgeId: 'bridge-game', resourceLoadId: 'load-game' },
		}))
	})

	it.each([
		['legacy', '.dd-page{font-size:3.733333vw}'],
		['current', `:root{${APP_RPX_VALUES_PROPERTY}:enabled 28}.dd-page{font-size:${rpxReference(28)}}`],
	])('keeps dynamic styles in vw with %s app CSS and legacy page CSS', async (_, appCss) => {
		window.modRequire.mockImplementation(() => {
			expect(transformRpx('font-size:28rpx')).toBe('font-size:3.733333vw')
		})
		const existingStyles = new Set(document.head.querySelectorAll('style'))
		try {
			const opts = {
				bridgeId: 'bridge-legacy-style',
				appId: 'app',
				pagePath: 'pages/index/index',
				root: 'main',
				baseUrl: '/',
				resourceContents: {
					'main/app.css': appCss,
					'main/pages_index_index.css': '.copy{width:88.8vw}',
					'main/pages_index_index.js': '',
				},
			}
			await expect(loader.loadResource(opts)).resolves.toBe(true)
			expect(loader.activatePageStyles(loader.getReadyPage(opts))).toBe(true)
			expect(transformRpx('28rpx')).toBe('3.733333vw')
			expect(window.modRequire).toHaveBeenCalledWith('pages/index/index')
		}
		finally {
			for (const style of document.head.querySelectorAll('style')) {
				if (!existingStyles.has(style)) style.remove()
			}
		}
	})

	it('keeps the outgoing styles and conversion until a mixed-format page renders', async () => {
		const appCss = `:root{${APP_RPX_VALUES_PROPERTY}:enabled 28}`
		const currentPageCss = `:root{${PAGE_RPX_VALUES_PROPERTY}:enabled 24}.current-page{color:blue}`
		const legacyPageCss = '.legacy-page{font-size:3.733333vw}'
		const runtimeStyle = document.createElement('style')
		runtimeStyle.textContent = 'body{margin:0}'
		document.head.append(runtimeStyle)

		try {
			const current = inlineResources('current', appCss, currentPageCss)
			await expect(loader.loadResource(current)).resolves.toBe(true)
			expect(loader.activatePageStyles(loader.getReadyPage(current))).toBe(true)
			expect(isRpxPixelConversionEnabled()).toBe(true)
			const legacy = inlineResources('legacy', appCss, legacyPageCss)
			await expect(loader.loadResource(legacy)).resolves.toBe(true)
			expect(isRpxPixelConversionEnabled()).toBe(true)
			expect(window.getComputedStyle(document.documentElement).getPropertyValue(PAGE_RPX_VALUES_PROPERTY)).toBe('enabled 24')
			expect(loader.activatePageStyles(loader.getReadyPage(legacy))).toBe(true)
			expect(transformRpx('28rpx')).toBe('3.733333vw')
			expect([...document.head.querySelectorAll('style')].map(style => style.textContent)).toEqual([
				runtimeStyle.textContent, appCss, legacyPageCss,
			])
		}
		finally {
			runtimeStyle.remove()
		}
	})

	it('discards a failed stylesheet pair before retrying the page with legacy CSS', async () => {
		const appCss = `:root{${APP_RPX_VALUES_PROPERTY}:enabled 28}`
		const pageCss = `:root{${PAGE_RPX_VALUES_PROPERTY}:enabled 24}`
		vi.spyOn(console, 'error').mockImplementation(() => {})
		window.modRequire.mockImplementationOnce(() => { throw new Error('retry needed') })

		await expect(loader.loadResource(inlineResources('retry', appCss, pageCss))).resolves.toBe(false)
		expect(document.head.querySelectorAll('style')).toHaveLength(0)
		const retry = inlineResources('retry', '', '')
		await expect(loader.loadResource(retry)).resolves.toBe(true)
		expect(loader.activatePageStyles(loader.getReadyPage(retry))).toBe(true)
		expect(transformRpx('28rpx')).toBe('3.733333vw')
	})

	it('restores the committed stylesheet pair and static lengths after a failed replacement', async () => {
		const appCss = `:root{${APP_RPX_VALUES_PROPERTY}:enabled 28}`
		const currentCss = `:root{${PAGE_RPX_VALUES_PROPERTY}:enabled 24}`
		const replacementCss = `:root{${PAGE_RPX_VALUES_PROPERTY}:enabled 16}`
		const rootStyle = document.documentElement.style
		vi.spyOn(console, 'error').mockImplementation(() => {})

		const current = inlineResources('current', appCss, currentCss)
		await expect(loader.loadResource(current)).resolves.toBe(true)
		expect(loader.activatePageStyles(loader.getReadyPage(current))).toBe(true)
		const previousValue = rootStyle.getPropertyValue(rpxVariableName(24))
		expect(previousValue).toMatch(/px$/)
		window.modRequire.mockImplementationOnce(() => { throw new Error('replacement failed') })

		await expect(loader.loadResource(inlineResources('replacement', appCss, replacementCss))).resolves.toBe(false)
		expect([...document.head.querySelectorAll('style')].map(style => style.textContent)).toEqual([appCss, currentCss])
		expect(rootStyle.getPropertyValue(rpxVariableName(24))).toBe(previousValue)
		expect(rootStyle.getPropertyValue(rpxVariableName(16))).toBe('')
	})

	it('discards a ready page superseded before first render', async () => {
		const previousLoad = inlineResources('same', '.previous{color:blue}', '')
		await expect(loader.loadResource(previousLoad)).resolves.toBe(true)
		const previousPage = loader.getReadyPage(previousLoad)
		const currentLoad = { ...inlineResources('same', '.current{color:green}', ''), resourceLoadId: 'new-load-id' }
		await expect(loader.loadResource(currentLoad)).resolves.toBe(true)
		expect(loader.getReadyPage(previousLoad)).toBeUndefined()
		expect(loader.activatePageStyles(previousPage)).toBe(false)
		expect(loader.activatePageStyles(loader.getReadyPage(currentLoad))).toBe(true)
		expect([...document.head.querySelectorAll('style')].map(style => style.textContent)).toEqual([
			'.current{color:green}', '',
		])
	})

	it('drops nodes and ignores events from a superseded load', async () => {
		const pending = loader.loadResource({ ...inlineResources('pending', '', ''), resourceContents: undefined })
		const elements = [...document.head.querySelectorAll('link, script')]
		expect(elements).toHaveLength(3)
		const [appStyle, pageStyle, script] = elements
		appStyle.dispatchEvent(new Event('load'))

		await expect(loader.loadResource(inlineResources('current', '', ''))).resolves.toBe(true)
		await expect(pending).resolves.toBe(false)
		expect(elements.every(element => !element.isConnected)).toBe(true)
		pageStyle.dispatchEvent(new Event('load'))
		script.dispatchEvent(new Event('error'))
		expect(window.modRequire.mock.calls).toEqual([['pages/current']])
		expect(invoke.mock.calls).toEqual([[expect.objectContaining({
			type: 'renderResourceLoaded',
			body: { bridgeId: 'reused-bridge', resourceLoadId: 'load-current' },
		})]])
	})

	it('reports a failure and never evaluates or acknowledges an incomplete page', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {})
		vi.spyOn(document.head, 'append').mockImplementation((element) => {
			queueMicrotask(() => {
				if (element.tagName === 'SCRIPT') {
					element.onerror()
				}
				else {
					element.onload()
				}
			})
			return element
		})

		await expect(loader.loadResource({
			bridgeId: 'bridge-failure',
			resourceLoadId: 'load-failure',
			appId: 'app',
			pagePath: 'pages/index/index',
			root: 'main',
			baseUrl: '/',
		})).resolves.toBe(false)

		expect(window.modRequire).not.toHaveBeenCalled()
		expect(invoke).toHaveBeenCalledWith(expect.objectContaining({
			type: 'renderResourceLoadFailed',
			target: 'service',
			body: expect.objectContaining({
				bridgeId: 'bridge-failure',
				resourceLoadId: 'load-failure',
				pagePath: 'pages/index/index',
				errors: [expect.stringContaining('脚本文件加载失败')],
			}),
		}))
		expect(invoke).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'renderResourceLoaded' }))
	})

	it('reports module evaluation failures without acknowledging the page', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {})
		vi.spyOn(document.head, 'append').mockImplementation((element) => {
			queueMicrotask(() => element.onload())
			return element
		})
		window.modRequire.mockImplementation(() => {
			throw new Error('module evaluation failed')
		})

		await expect(loader.loadResource({
			bridgeId: 'bridge-module-failure',
			resourceLoadId: 'load-module-failure',
			appId: 'app',
			pagePath: 'pages/index/index',
			root: 'main',
			baseUrl: '/',
		})).resolves.toBe(false)

		expect(invoke).toHaveBeenCalledWith(expect.objectContaining({
			type: 'renderResourceLoadFailed',
			body: expect.objectContaining({
				resourceLoadId: 'load-module-failure',
				errors: ['module evaluation failed'],
			}),
		}))
		expect(invoke).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'renderResourceLoaded' }))
	})
})
