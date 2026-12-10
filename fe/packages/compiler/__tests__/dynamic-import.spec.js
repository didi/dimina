import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { SourceMapConsumer } from 'source-map-js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { hasModule, modDefine, modRequire } from '../../common/src/core/amd.js'
import build from '../src/index.js'
import { compileJS } from '../src/core/logic-compiler.js'
import { getPages, storeInfo } from '../src/env.js'

describe('mini-program dynamic imports', () => {
	let projectDir
	let outputDir

	beforeEach(() => {
		projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dimina-dynamic-import-'))
		outputDir = path.join(projectDir, 'dist')
		write('project.config.json', '{"appid":"dynamic-import"}')
	})

	afterEach(() => {
		fs.rmSync(projectDir, { recursive: true, force: true })
	})

	function write(file, content) {
		const target = path.join(projectDir, file)
		fs.mkdirSync(path.dirname(target), { recursive: true })
		fs.writeFileSync(target, content)
	}

	it.each([false, true])('bundles and lazily evaluates local imports (sourcemap=%s)', async sourcemap => {
		const root = sourcemap ? 'mapped' : 'minified'
		write('app.json', JSON.stringify({ pages: [`${root}/home`] }))
		write('app.js', 'App({})')
		write(`${root}/home.wxml`, '<view>Dynamic import</view>')
		write(`${root}/home.js`, `
			'use strict';
			const require = 'business require';
			const __diminaImport = 'business binding';
			module.exports = {
				business: require + ', ' + __diminaImport,
				strict: function () { return this === undefined; },
				load: () => import('./lazy'),
				again: require => import('/${root}/lazy/index.ts'),
				legacy: () => import(\`./legacy.js\`),
				empty: () => import('./empty.js'),
				missing: () => import('./missing.js'),
			};
		`)
		write(`${root}/lazy/index.ts`, `
			state.executions++;
			export default 'lazy module';
			export let count: number = 1;
			export function increment() { count++; }
		`)
		write(`${root}/legacy.js`, 'module.exports = { named: 7, default: "user property", lazy: () => require("./lazy") };')
		write(`${root}/empty.js`, '')

		await build(outputDir, projectDir, false, { sourcemap })
		const logic = fs.readFileSync(path.join(outputDir, 'main/logic.js'), 'utf8')
		const state = { executions: 0 }
		vm.runInNewContext(logic, { modDefine, state })
		expect(hasModule(`/${root}/lazy/index`)).toBe(true)
		const page = modRequire(`${root}/home`)
		expect(page.business).toBe('business require, business binding')
		expect(page.strict.call(undefined)).toBe(true)
		const first = page.load()
		const second = page.again('function argument')
		expect(first).toBeInstanceOf(Promise)
		expect(state.executions).toBe(0)
		const [namespace, again] = await Promise.all([first, second])
		expect(state.executions).toBe(1)
		expect(namespace).toBe(again)
		expect(await page.load()).toBe(namespace)
		expect(namespace.default).toBe('lazy module')
		expect(namespace.count).toBe(1)
		namespace.increment()
		expect(again.count).toBe(2)
		expect(namespace).not.toHaveProperty('__esModule')
		const legacy = await page.legacy()
		expect(legacy.named).toBe(7)
		expect(legacy.default).toBe(modRequire(`/${root}/legacy`))
		expect(legacy.default.lazy().count).toBe(2)
		expect(state.executions).toBe(1)
		expect((await page.empty()).default).toEqual({})
		await expect(page.missing()).rejects.toThrow(`module /${root}/missing not found`)
		if (sourcemap) {
			const map = fs.readFileSync(path.join(outputDir, 'main/logic.js.map'), 'utf8')
			const consumer = new SourceMapConsumer(map)
			const lines = logic.split('\n')
			const index = lines.findIndex(line => line.includes('load: () =>'))
			const column = lines[index].indexOf('__diminaImport_')
			expect(consumer.originalPositionFor({ line: index + 1, column })).toMatchObject({
				source: '../../mapped/home.js', line: 8,
			})
		}
	})

	it('keeps same-subpackage imports local and leaves host import expressions intact', async () => {
		write('app.json', '{"pages":["home"],"subPackages":[{"root":"feature","pages":["page","details"]}]}')
		write('app.js', 'App({})')
		write('home.js', 'Page({})')
		write('feature/page.js', `
			Page({
				load: () => import('./lazy.js'),
				loadEntry: () => import('./details.js'),
				loadURL: () => import('https://example.test/module.js'),
				loadHost: () => import('/external/module.js'),
				loadVariable: path => import(path),
			});
		`)
		write('feature/lazy.js', 'export const value = 42;')
		write('feature/details.js', 'Page({})')
		storeInfo(projectDir)
		const { mainPages, subPages } = getPages()
		const main = await compileJS(mainPages, null, null, { completedTasks: 0 })
		const sub = await compileJS(subPages.sub_feature.info, 'sub_feature', main, { completedTasks: 0 })
		expect(main.map(module => module.path)).not.toContain('/feature/lazy')
		expect(sub.map(module => module.path)).toContain('/feature/lazy')
		expect(sub.map(module => module.path)).not.toContain('/feature/details')
		const page = sub.find(module => module.path === 'feature/page')
		expect(page.code).toContain('__diminaImport("feature/details")')
		expect(page.code).toContain('import("https://example.test/module.js")')
		expect(page.code).toContain('import("/external/module.js")')
		expect(page.code).toContain('import(path)')
	})

	it('diagnoses project imports across a subpackage boundary', async () => {
		write('app.json', '{"pages":["home"],"subPackages":[{"root":"feature","pages":["page"]}]}')
		write('app.js', 'App({})')
		write('home.js', "Page({ load: () => import('./feature/lazy.js') })")
		write('feature/lazy.js', 'export const value = 42;')
		storeInfo(projectDir)
		await expect(compileJS(getPages().mainPages, null, null, { completedTasks: 0 }))
			.rejects.toThrow('[logic] home: import("./feature/lazy.js") 跨分包动态导入暂不支持')
	})
})
