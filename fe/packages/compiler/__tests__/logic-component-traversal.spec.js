import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { SourceMapConsumer } from 'source-map-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getCurrentModuleInfo, modDefine, modRequire } from '../../common/src/core/amd.js'
import build from '../src/index.js'
import { getPages, storeInfo } from '../src/env.js'
import { compileJS } from '../src/core/logic-compiler.js'

describe('logic compiler component dependency traversal', () => {
	let tempDir

	function writeProjectFile(filePath, content) {
		const fullPath = path.join(tempDir, filePath)
		fs.mkdirSync(path.dirname(fullPath), { recursive: true })
		fs.writeFileSync(fullPath, content)
	}

	function prepareProject(usingComponents) {
		writeProjectFile('app.json', JSON.stringify({ pages: ['pages/dependency/index'] }))
		writeProjectFile('app.js', 'App({})')
		writeProjectFile('project.config.json', JSON.stringify({ appid: 'logic-component-traversal' }))
		writeProjectFile('pages/dependency/index.json', JSON.stringify({ usingComponents }))
		writeProjectFile('pages/dependency/index.js', 'Page({})')
	}

	function writeComponent(componentPath, usingComponents = {}) {
		writeProjectFile(`${componentPath}.json`, JSON.stringify({
			component: true,
			usingComponents,
		}))
		writeProjectFile(`${componentPath}.js`, 'Component({})')
	}

	beforeEach(() => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'logic-component-traversal-'))
	})

	afterEach(() => {
		vi.restoreAllMocks()
		fs.rmSync(tempDir, { recursive: true, force: true })
	})

	it.each(['app', 'page', 'import'])('preserves component metadata when %s references the file before the subpackage', async (kind) => {
		prepareProject({})
		const home = 'pages/dependency/index'
		const card = '/components/card'
		writeProjectFile('app.json', JSON.stringify({ pages: [home], subPackages: [{ root: 'sub', pages: ['details'] }] }))
		writeProjectFile('sub/details.js', 'Page({})')
		writeProjectFile('sub/details.json', JSON.stringify({ usingComponents: { card } }))
		writeComponent('components/card', { leaf: '/components/leaf' })
		writeComponent('components/leaf')
		if (kind === 'app') writeProjectFile('app.js', "App({ load() { return require('./components/card') } })")
		else writeProjectFile(home + '.js', `Page({ load() { return ${kind === 'import' ? 'import' : 'require'}('../../components/card') } })`)

		storeInfo(tempDir)
		const { mainPages, subPages } = getPages()
		const main = await compileJS(mainPages, null, null, { completedTasks: 0 })
		const sub = await compileJS(subPages.sub_sub.info, 'sub_sub', main, { completedTasks: 0 })
		expect(main.filter(entry => entry.path === card)).toHaveLength(1)
		expect(main.find(entry => entry.path === card).meta).toMatchObject({
			component: true, usingComponents: { leaf: '/components/leaf' },
		})
		expect(main.find(entry => entry.path === '/components/leaf')?.meta?.component).toBe(true)
		expect(sub.map(entry => entry.path)).toEqual(['sub/details'])
	})

	it.each([false, true])('registers components outside the scope of a local globalThis (sourcemap=%s)', async sourcemap => {
		const card = sourcemap ? 'components/mapped' : 'components/minified'
		prepareProject({ card: `/${card}` })
		writeComponent(card)
		const source = 'var globalThis = this\nComponent({})'
		writeProjectFile(`${card}.js`, source)
		writeProjectFile('pages/dependency/index.js', `require('../../${card}')\nPage({})`)
		const outputDir = path.join(tempDir, 'dist')
		await build(outputDir, tempDir, false, { stages: ['logic'], sourcemap })
		const logic = fs.readFileSync(path.join(outputDir, 'main/logic.js'), 'utf8')
		const registrations = []
		const sandbox = {
			modDefine,
			Page() { registrations.push(getCurrentModuleInfo()) },
			Component() { registrations.push(getCurrentModuleInfo()) },
		}
		expect(logic).not.toContain('__extraInfo')
		vm.runInNewContext(logic, sandbox)
		expect(registrations).toEqual([])
		modRequire('pages/dependency/index')
		expect(registrations).toMatchObject([
			{ path: `/${card}`, component: true },
			{ path: 'pages/dependency/index', usingComponents: { card: `/${card}` } },
		])
		expect(getCurrentModuleInfo()).toBeUndefined()
		if (sourcemap) {
			const map = new SourceMapConsumer(fs.readFileSync(path.join(outputDir, 'main/logic.js.map'), 'utf8'))
			const line = logic.split('\n').findIndex(text => text.includes('Component({')) + 1
			const original = map.originalPositionFor({ line, column: 0 })
			expect(original).toMatchObject({ source: `../../${card}.js`, line: 2 })
			expect(map.sourceContentFor(original.source)).toBe(source)
		}
	})

	it.each([false, true])('preserves page-local bindings and module exports (sourcemap=%s)', async sourcemap => {
		prepareProject({})
		writeProjectFile('pages/dependency/index.js', `
			'use strict'
			const globalThis = { label: 'local' }
			const __extraInfo = 'business'
			module.exports = { globalThis, __extraInfo, load: () => import('./lazy') }
			Page({})
		`)
		writeProjectFile('pages/dependency/lazy.ts', 'export const value: number = 42')
		const outputDir = path.join(tempDir, 'dist')
		await build(outputDir, tempDir, false, { stages: ['logic'], sourcemap })
		const register = vi.fn()
		const sandbox = { modDefine, Page() { register(getCurrentModuleInfo()) } }
		vm.runInNewContext(fs.readFileSync(path.join(outputDir, 'main/logic.js'), 'utf8'), sandbox)
		const page = modRequire('pages/dependency/index')
		expect(register).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ path: 'pages/dependency/index' }))
		expect(sandbox).not.toHaveProperty('__extraInfo')
		expect(page.globalThis).toEqual({ label: 'local' })
		expect(page.__extraInfo).toBe('business')
		expect((await page.load()).value).toBe(42)
	})

	it('silently closes a mutual component dependency cycle', async () => {
		prepareProject({ 'node-a': '/components/cycle-a' })
		writeComponent('components/cycle-a', { 'node-b': '/components/cycle-b' })
		writeComponent('components/cycle-b', { 'node-a': '/components/cycle-a' })
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

		storeInfo(tempDir)
		const result = await compileJS(getPages().mainPages, null, null, { completedTasks: 0 })
		const paths = result.map(item => item.path)

		expect(paths).toContain('/components/cycle-a')
		expect(paths).toContain('/components/cycle-b')
		expect(warn).not.toHaveBeenCalled()
	})

	it('compiles every module in a deep acyclic component chain', async () => {
		const depth = 24
		prepareProject({ 'depth-0': '/components/logic-depth-0' })
		for (let index = 0; index < depth; index++) {
			const usingComponents = index < depth - 1
				? { [`depth-${index + 1}`]: `/components/logic-depth-${index + 1}` }
				: {}
			writeComponent(`components/logic-depth-${index}`, usingComponents)
		}
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

		storeInfo(tempDir)
		const result = await compileJS(getPages().mainPages, null, null, { completedTasks: 0 })
		const paths = result.map(item => item.path)

		expect(paths).toContain(`/components/logic-depth-${depth - 1}`)
		expect(warn).not.toHaveBeenCalled()
	})
})
