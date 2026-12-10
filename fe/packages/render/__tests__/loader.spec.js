import { transformRpx, APP_RPX_VALUES_PROPERTY, rpxReference } from '@dimina/common'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))

vi.mock('../src/core/message', () => ({
	default: { invoke },
}))

import loader from '../src/core/loader'

describe('render resource loader', () => {
	beforeEach(() => {
		invoke.mockReset()
		window.modRequire = vi.fn()
		loader.staticModules = {}
		vi.restoreAllMocks()
	})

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
			await expect(loader.loadResource({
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
			})).resolves.toBe(true)
			expect(window.modRequire).toHaveBeenCalledWith('pages/index/index')
		}
		finally {
			for (const style of document.head.querySelectorAll('style')) {
				if (!existingStyles.has(style)) style.remove()
			}
		}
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
