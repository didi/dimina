import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const hotpathSpies = vi.hoisted(() => ({
	cheerioLoad: vi.fn(),
	esbuildTransform: vi.fn(),
	postcssPlugins: vi.fn(),
}))

vi.mock('cheerio', async (importOriginal) => {
	const actual = await importOriginal()
	return {
		...actual,
		load(...args) {
			hotpathSpies.cheerioLoad(args[0])
			return actual.load(...args)
		},
	}
})

vi.mock('esbuild', async (importOriginal) => {
	const actual = await importOriginal()
	return {
		...actual,
		transform(...args) {
			hotpathSpies.esbuildTransform(...args)
			return actual.transform(...args)
		},
	}
})

vi.mock('postcss', async (importOriginal) => {
	const actual = await importOriginal()
	const wrapped = (...args) => {
		hotpathSpies.postcssPlugins(args[0]?.map(plugin => plugin?.postcssPlugin).filter(Boolean) || [])
		return actual.default(...args)
	}
	Object.assign(wrapped, actual.default)
	return { ...actual, default: wrapped }
})

describe('compiler CPU hot paths', () => {
	let tempDir
	let outputDir
	let originalTargetPath

	beforeEach(() => {
		vi.clearAllMocks()
		originalTargetPath = process.env.TARGET_PATH
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'compiler-hotpaths-'))
		outputDir = path.join(tempDir, 'dist')
		fs.mkdirSync(outputDir, { recursive: true })
		process.env.TARGET_PATH = outputDir
	})

	afterEach(() => {
		if (originalTargetPath) process.env.TARGET_PATH = originalTargetPath
		else delete process.env.TARGET_PATH
		fs.rmSync(tempDir, { recursive: true, force: true })
	})

	function writeFile(relativePath, content) {
		const filePath = path.join(tempDir, relativePath)
		fs.mkdirSync(path.dirname(filePath), { recursive: true })
		fs.writeFileSync(filePath, content)
	}

	it('parses each template source once and minifies all view modules in one esbuild call', async () => {
		writeFile('app.json', JSON.stringify({ pages: ['pages/index'] }))
		writeFile('project.config.json', JSON.stringify({ appid: 'hotpath-view' }))
		writeFile('pages/index.json', JSON.stringify({
			usingComponents: { card: '/components/card' },
		}))
		writeFile('pages/index.wxml', [
			'<include src="./fragment.wxml" />',
			'<card><text slot="content">A</text><text slot="content">B</text></card>',
		].join('\n'))
		writeFile('pages/fragment.wxml', '<view wx:for="{{items}}" wx:if="{{item.visible}}">{{item.name}}</view>')
		writeFile('components/card.json', JSON.stringify({ component: true }))
		writeFile('components/card.wxml', '<view><slot name="content" /></view>')

		const { getPages, storeInfo } = await import('../src/env.js')
		storeInfo(tempDir)
		const { compileML } = await import('../src/core/view-compiler.js')
		await compileML(getPages().mainPages, null, { completedTasks: 0 })

		expect(hotpathSpies.cheerioLoad).toHaveBeenCalledTimes(3)
		expect(hotpathSpies.esbuildTransform).toHaveBeenCalledTimes(1)
		const bundleSource = hotpathSpies.esbuildTransform.mock.calls[0][0]
		expect(bundleSource).toContain("modDefine('pages/index'")
		expect(bundleSource).toContain("modDefine('/components/card'")
	})

	it('shares a large template scope and render bodies within each page bundle', async () => {
		writeFile('app.json', JSON.stringify({ pages: ['one', 'two'] }))
		writeFile('project.config.json', '{"appid":"large-template-scope"}')
		const call = '<template is="{{chosen}}" />'
		const widget = '<import src="/shared.wxml" />' + call
		const shared = Array.from({ length: 120 }, (_, index) =>
			`<template name="item-${index}"><view>body-${index}-marker</view>${call}</template>`,
		).join('\n')
		writeFile('shared.wxml', shared)
		writeFile('widget.wxml', widget)
		writeFile('widget.json', '{"component":true}')
		for (const page of ['one', 'two']) {
			writeFile(`${page}.json`, '{"usingComponents":{"widget":"/widget"}}')
			writeFile(`${page}.wxml`, widget + '<widget />')
		}

		const { getDependencyGraph, getPages, storeInfo } = await import('../src/env.js')
		storeInfo(tempDir)
		const { compileML } = await import('../src/core/view-compiler.js')
		await compileML(getPages().mainPages, null, { completedTasks: 0 })

		for (const [bundle] of hotpathSpies.esbuildTransform.mock.calls) {
			expect(bundle).toContain("modDefine('/widget'")
			expect([...bundle.matchAll(/modDefine\('template-scope:/g)]).toHaveLength(1)
			expect([...bundle.matchAll(/body-119-marker/g)]).toHaveLength(1)
		}
		expect(hotpathSpies.esbuildTransform).toHaveBeenCalledTimes(2)
		expect(hotpathSpies.cheerioLoad.mock.calls.filter(([source]) => source === widget)).toHaveLength(1)
		expect(getDependencyGraph().getAffectedEntries(path.join(tempDir, 'shared.wxml')))
			.toEqual(expect.arrayContaining(['one', 'two']))
	})

	it('runs external-class and prefix processing in one PostCSS pass', async () => {
		writeFile('app.json', JSON.stringify({ pages: ['pages/index'] }))
		writeFile('project.config.json', JSON.stringify({ appid: 'hotpath-style' }))
		writeFile('pages/index.json', '{}')
		writeFile('pages/index.wxss', 'view { display: flex; user-select: none; }')

		const { getPages, storeInfo } = await import('../src/env.js')
		storeInfo(tempDir)
		const { compileSS } = await import('../src/core/style-compiler.js')
		await compileSS(getPages().mainPages, null, { completedTasks: 0 })

		const postprocessPasses = hotpathSpies.postcssPlugins.mock.calls
			.map(([plugins]) => plugins)
			.filter(plugins => plugins.includes('dimina-external-class') || plugins.includes('autoprefixer'))
		expect(postprocessPasses).toEqual([
			expect.arrayContaining(['dimina-external-class', 'autoprefixer']),
		])
	})

	it('reuses a single scoped template compilation for shared @import stylesheets across component ids', async () => {
		writeFile('app.json', JSON.stringify({ pages: ['pages/index'] }))
		writeFile('project.config.json', JSON.stringify({ appid: 'hotpath-style-import' }))
		writeFile('pages/index.json', JSON.stringify({
			usingComponents: {
				'comp-a': '/components/a',
				'comp-b': '/components/b',
				'comp-c': '/components/c',
			},
		}))
		writeFile('pages/index.wxss', '')
		writeFile('components/shared.wxss', '.shared-btn { display: flex; } @keyframes pulse { from { opacity: 0; } to { opacity: 1; } }')
		for (const name of ['a', 'b', 'c']) {
			writeFile(`components/${name}.json`, JSON.stringify({ component: true }))
			writeFile(`components/${name}.wxss`, `@import "./shared.wxss"; .only-${name} { color: red; }`)
		}

		const { getComponent, getDependencyGraph, getPages, storeInfo } = await import('../src/env.js')
		storeInfo(tempDir)
		const { compileSS } = await import('../src/core/style-compiler.js')
		await compileSS(getPages().mainPages, null, { completedTasks: 0 })

		const sharedCssTransforms = hotpathSpies.esbuildTransform.mock.calls
			.filter(([code, opts]) => opts?.loader === 'css' && code.includes('.shared-btn') && !code.includes('.only-'))
		// shared.wxss is compiled once into a template rather than once per importing component.
		expect(sharedCssTransforms).toHaveLength(1)

		const outputCss = fs.readFileSync(path.join(outputDir, 'main/pages_index.css'), 'utf8')
		for (const name of ['a', 'b', 'c']) {
			const comp = getComponent(`/components/${name}`)
			expect(outputCss).toContain(`.shared-btn[data-v-${comp.id}]`)
			expect(outputCss).toContain(`[data-dd-external-class-scope~=data-v-${comp.id}]`)
			expect(outputCss).toContain(`@keyframes pulse-${comp.id}`)
		}
		expect(getDependencyGraph().getAffectedEntries(path.join(tempDir, 'components/shared.wxss')))
			.toEqual(expect.arrayContaining(['pages/index']))
	})

	it('boosts external class selectors accurately without postcss-selector-parser AST cloning', async () => {
		const { boostExternalClassSelectors } = await import('../src/core/style-compiler.js')
		const output = boostExternalClassSelectors(
			'.a[data-v-x] .b[data-v-x]::before, :is(.c, .d)[data-v-x], [data-raw="[data-v-x]"][data-v-x]{color:red}',
			'x',
		)

		expect(output).toContain('.a[data-v-x] .b[data-v-x][data-dd-external-class-scope~=data-v-x]::before')
		expect(output).toContain(':is(.c, .d)[data-v-x][data-dd-external-class-scope~=data-v-x]')
		expect(output).toContain('[data-raw="[data-v-x]"][data-v-x][data-dd-external-class-scope~=data-v-x]')
	})
})
