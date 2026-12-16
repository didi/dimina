import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { modDefine, modRequire } from '../../common/src/core/amd.js'
import build from '../src/index.js'

describe.each([false, true])('component metadata with sourcemap=%s', (sourcemap) => {
	let tempDir
	let errors

	beforeEach(() => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dimina-metadata-shadow-'))
		errors = vi.spyOn(console, 'error').mockImplementation(() => {})
		delete globalThis.__extraInfo
	})

	afterEach(() => {
		errors.mockRestore()
		delete globalThis.__extraInfo
		const relative = path.relative(fs.realpathSync(os.tmpdir()), fs.realpathSync(tempDir))
		if (relative.startsWith('..') || path.isAbsolute(relative)) {
			throw new Error('The test directory must stay inside the temporary directory')
		}
		fs.rmSync(tempDir, { recursive: true, force: true })
	})

	it.each([
		['ordinary module', ''],
		['var binding', 'var globalThis = this\n'],
		['let binding', 'let globalThis = {}\n'],
		['const binding', 'const globalThis = {}\n'],
		['function binding', 'function globalThis() {}\n'],
	])('keeps metadata outside an %s', async (_name, declaration) => {
		const workDir = path.join(tempDir, 'app')
		const outputDir = path.join(tempDir, 'out')
		fs.mkdirSync(path.join(workDir, 'pages/index'), { recursive: true })
		fs.mkdirSync(path.join(workDir, 'components/a'), { recursive: true })
		fs.writeFileSync(path.join(workDir, 'project.config.json'), JSON.stringify({ appid: 'metadata-test' }))
		fs.writeFileSync(path.join(workDir, 'app.json'), JSON.stringify({ pages: ['pages/index/index'] }))
		fs.writeFileSync(path.join(workDir, 'app.js'), 'App({})\n')
		fs.writeFileSync(path.join(workDir, 'pages/index/index.json'), JSON.stringify({ usingComponents: { a: '/components/a/index' } }))
		fs.writeFileSync(path.join(workDir, 'pages/index/index.js'), 'Page({})\n')
		fs.writeFileSync(path.join(workDir, 'pages/index/index.wxml'), '<a />\n')
		fs.writeFileSync(path.join(workDir, 'components/a/index.json'), JSON.stringify({ component: true, usingComponents: {} }))
		fs.writeFileSync(path.join(workDir, 'components/a/index.js'), `${declaration}Component({})\n`)
		fs.writeFileSync(path.join(workDir, 'components/a/index.wxml'), '<view>component</view>\n')

		await build(outputDir, workDir, true, { sourcemap })
		const logicPath = path.join(outputDir, 'metadata-test/main/logic.js')
		const logicCode = fs.readFileSync(logicPath, 'utf8')
		const observed = []
		const context = { modDefine, App() {}, Page() {} }
		context.Component = () => observed.push(context.__extraInfo)
		vm.runInNewContext(logicCode, context)
		modRequire('/components/a/index')

		expect(errors).not.toHaveBeenCalled()
		expect(observed).toHaveLength(1)
		expect(observed[0]).toMatchObject({ path: '/components/a/index', component: true, usingComponents: {} })
		if (sourcemap) {
			const map = JSON.parse(fs.readFileSync(`${logicPath}.map`, 'utf8'))
			const index = map.sources.findIndex(source => source.endsWith('/components/a/index.js'))
			expect(index).toBeGreaterThanOrEqual(0)
			expect(map.sourcesContent[index]).toBe(`${declaration}Component({})\n`)
		}
	})
})
