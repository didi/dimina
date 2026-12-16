import { isRpxPixelConversionEnabled, transformRpx, APP_RPX_VALUES_PROPERTY, PAGE_RPX_VALUES_PROPERTY, PACKAGE_ASSET_RESOLVER, rpxReference, rpxVariableName } from '@dimina/common'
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

	describe('hosted package styles', () => {
		const base = document.createElement('base')
		const cssResponse = css => new Response(css, { headers: { 'Content-Type': 'text/css; charset=UTF-8' } })
		beforeEach(() => {
			base.href = new URL('/session/packages/', window.location.href).href
			document.head.prepend(base)
		})
		afterEach(() => base.remove())

		it('resolves legacy app-relative URLs in inline WXSS at the Web origin root', async () => {
			base.href = new URL('/', window.location.href).href
			const opts = inlineResources('images', '.bg{background:url(app/main/static/dot.png) no-repeat}', '.icon{background:url(./icon.svg)}')
			opts.resourceUrls = { 'main/pages_images.css': '/shared/page.css' }
			await expect(loader.loadResource(opts)).resolves.toBe(true)
			const page = loader.getReadyPage(opts)
			expect(page.styles[0].textContent).toContain(`url("${base.href}app/main/static/dot.png")`)
			expect(page.styles[1].textContent).toContain(`url("${base.href}shared/icon.svg")`)
			expect(page.resolveAsset).toBeUndefined()
		})

		it('activates the resolver with its page and clears it when leaving the app', async () => {
			const opts = inlineResources('images', '', '.dot{background-image:url(/app/main/static/a.png)}')
			await loader.loadResource(opts)
			const page = loader.getReadyPage(opts)
			const style = page.styles[1]
			expect(style.textContent).toContain(`${base.href}app/main/static/a.png`)
			expect(style.media).toBe('not all')
			expect(document[PACKAGE_ASSET_RESOLVER]).toBeUndefined()
			expect(loader.activatePageStyles(page)).toBe(true)
			expect(style.sheet.media.mediaText).toBe('')
			expect(document[PACKAGE_ASSET_RESOLVER]('/app/main/static/a.png')).toBe(`${base.href}app/main/static/a.png`)
			await loader.loadResource({ runtimeType: 'game' })
			expect(document[PACKAGE_ASSET_RESOLVER]).toBeUndefined()
		})

		it('keeps app CSS before page CSS even when the page finishes first', async () => {
			const app = Promise.withResolvers()
			vi.spyOn(globalThis, 'fetch')
				.mockReturnValueOnce(app.promise)
				.mockResolvedValueOnce(cssResponse('.page{background:url(app/main/static/a.png);padding:var(--pad);padding-left:7px}'))
			const opts = { ...inlineResources('images'), baseUrl: base.href }
			const pending = loader.loadResource(opts)
			app.resolve(cssResponse('.app{background:url(./icon.svg)}'))
			await expect(pending).resolves.toBe(true)
			const page = loader.getReadyPage(opts)
			expect(loader.activatePageStyles(page)).toBe(true)
			expect([...document.head.querySelectorAll('style')].map(style => style.textContent)).toEqual([
				`.app{background:url("${base.href}app/main/icon.svg")}`,
				`.page{background:url("${base.href}app/main/static/a.png");padding:var(--pad);padding-left:7px}`,
			])
		})

		it('resolves inline compiled package CSS against its logical file path', async () => {
			const opts = { ...inlineResources('images', '', '.a{background:url(static/a.png)}'), baseUrl: base.href }
			await expect(loader.loadResource(opts)).resolves.toBe(true)
			expect(loader.getReadyPage(opts).styles[1].textContent).toContain(`${base.href}app/main/static/a.png`)
		})

		it('cancels an outstanding stylesheet request when another page takes its place', async () => {
			const request = Promise.withResolvers()
			const fetch = vi.spyOn(globalThis, 'fetch').mockReturnValueOnce(request.promise)
			const pending = loader.loadResource({ ...inlineResources('pending', ''), baseUrl: base.href })
			const current = inlineResources('current', '', '.current{color:red}')
			await loader.loadResource(current)
			expect(fetch.mock.calls[0][1].signal.aborted).toBe(true)
			request.resolve(cssResponse('.stale{color:blue}'))
			await expect(pending).resolves.toBe(false)
			expect(loader.activatePageStyles(loader.getReadyPage(current))).toBe(true)
			expect(document.head.querySelectorAll('style')).toHaveLength(2)
			expect(document.head.textContent).not.toContain('.stale')
		})

		it('activates a loaded link through its sheet without triggering a WebKit reload', async () => {
			base.href = new URL('/', window.location.href).href
			const opts = { ...inlineResources('linked', undefined, ''), imageAssets: {} }
			const pending = loader.loadResource(opts)
			const link = document.head.querySelector('link[rel="stylesheet"]')
			const media = { mediaText: link.media }
			Object.defineProperty(link, 'sheet', { value: { media } })
			const remove = vi.spyOn(link, 'removeAttribute')
			link.dispatchEvent(new Event('load'))
			await expect(pending).resolves.toBe(true)
			expect(loader.activatePageStyles(loader.getReadyPage(opts))).toBe(true)
			expect(remove).not.toHaveBeenCalledWith('media')
			expect(media.mediaText).toBe('')
		})

		it.each(['blocked fetch', 'HTTP 406', 'cross-origin redirect'])('falls back in place to a link on %s', async (reason) => {
			const fetch = vi.spyOn(globalThis, 'fetch')
			if (reason === 'blocked fetch') fetch.mockRejectedValueOnce(new TypeError('Failed to fetch'))
			else if (reason === 'HTTP 406') fetch.mockResolvedValueOnce(new Response(null, { status: 406 }))
			else {
				const response = cssResponse('.banner{background:url(/images/hero.png)}')
				Object.defineProperty(response, 'url', { value: 'https://cdn.example/static/page.css' })
				fetch.mockResolvedValueOnce(response)
			}
			const opts = { ...inlineResources('external', undefined, '.page{color:red}'), baseUrl: base.href }
			const pending = loader.loadResource(opts)
			const link = await vi.waitFor(() => {
				const element = document.head.querySelector('link[rel="stylesheet"]')
				expect(element).not.toBeNull()
				return element
			})
			expect(link.nextElementSibling.textContent).toBe('.page{color:red}')
			expect(fetch.mock.calls[0][1].headers.Accept).toContain('text/css')
			if (reason === 'cross-origin redirect') {
				Object.defineProperty(link, 'sheet', {
					value: {
						get cssRules() { throw new DOMException('Cross-origin sheet', 'SecurityError') },
					},
				})
			}
			link.dispatchEvent(new Event('load'))
			await expect(pending).resolves.toBe(true)
			const page = loader.getReadyPage(opts)
			expect(page.styles[0]).toBe(link)
			expect(loader.activatePageStyles(page)).toBe(true)
		})

		it('rejects an HTML fallback served with status 200 for a missing stylesheet', async () => {
			vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('<html></html>', { headers: { 'Content-Type': 'text/html' } }))
			vi.spyOn(console, 'error').mockImplementation(() => {})
			const opts = { ...inlineResources('missing', ''), baseUrl: base.href }
			await expect(loader.loadResource(opts)).resolves.toBe(false)
			expect(document.head.querySelectorAll('style, link')).toHaveLength(0)
			expect(invoke).toHaveBeenCalledWith(expect.objectContaining({ type: 'renderResourceLoadFailed' }))
		})

		it.each([
			['/session/packages/', 'https://cdn.example/page.css'],
			['/', '/shared/page.css'],
		])('keeps unrelated stylesheets as links with package base %s', async (path, stylesheet) => {
			base.href = new URL(path, window.location.href).href
			const fetch = vi.spyOn(globalThis, 'fetch')
			const opts = { ...inlineResources('external', ''), resourceUrls: { 'main/pages_external.css': stylesheet } }
			const pending = loader.loadResource(opts)
			const link = document.head.querySelector('link[rel="stylesheet"]')
			expect(link.href).toBe(new URL(stylesheet, base.href).href)
			link.dispatchEvent(new Event('load'))
			await expect(pending).resolves.toBe(true)
			expect(fetch).not.toHaveBeenCalled()
		})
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
