import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { modDefine, modRequire } from '../../common/src/core/amd.js'
import { getComponent, getPages, storeInfo } from '../src/env.js'
import { compileJS } from '../src/core/logic-compiler.js'
import { wrapModDefine } from '../src/core/sourcemap.js'

describe('JSON pureDataPattern compilation', () => {
	let tempDir
	beforeEach(() => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pure-data-config-'))
	})
	afterEach(() => {
		const relative = path.relative(fs.realpathSync(os.tmpdir()), fs.realpathSync(tempDir))
		if (relative.startsWith('..') || path.isAbsolute(relative)) {
			throw new Error('The test directory must stay inside the temporary directory')
		}
		fs.rmSync(tempDir, { recursive: true, force: true })
	})
	function write(relativePath, content) {
		const file = path.join(tempDir, relativePath)
		fs.mkdirSync(path.dirname(file), { recursive: true })
		fs.writeFileSync(file, content)
	}

	it.each([
		['ordinary modules', ''],
		['local globalThis bindings', 'const globalThis = {}\n'],
	])('passes component, main page, and subpackage JSON patterns into emitted %s', async (_name, declaration) => {
		write('app.json', JSON.stringify({
			pages: ['pages/home'],
			subPackages: [{ root: 'sub', pages: ['details'] }],
		}))
		write('project.config.json', '{}')
		write('app.js', 'App({})')
		write('pages/home.json', JSON.stringify({
			pureDataPattern: '^main_',
			usingComponents: { card: '/components/card' },
		}))
		write('pages/home.js', `${declaration}Page({})`)
		write('sub/details.json', JSON.stringify({ pureDataPattern: '^sub_' }))
		write('sub/details.js', `${declaration}Page({})`)
		write('components/card.json', JSON.stringify({ component: true, pureDataPattern: '^private_' }))
		write('components/card.js', `${declaration}Component({})`)
		storeInfo(tempDir)
		const pages = getPages()
		expect(pages.mainPages[0].pureDataPattern).toBe('^main_')
		expect(Object.values(pages.subPages)[0].info[0].pureDataPattern).toBe('^sub_')
		expect(getComponent('/components/card').pureDataPattern).toBe('^private_')
		const main = await compileJS(pages.mainPages, null, null, { completedTasks: 0 })
		const sub = await compileJS(Object.values(pages.subPages)[0].info, 'sub', main, { completedTasks: 0 })
		const output = [...main, ...sub]
		const registered = []
		const sandbox = { modDefine, App() {} }
		sandbox.Page = sandbox.Component = () => registered.push(sandbox.__extraInfo)
		const bundleCode = output.map((module) => {
			const { header, code, footer } = wrapModDefine(module)
			return header + code + footer
		}).join('')
		vm.runInNewContext(bundleCode, sandbox)
		expect(sandbox.__extraInfo).toBeUndefined()
		modRequire('app')
		expect(sandbox.__extraInfo).toBeUndefined()
		for (const [id, pattern] of [
			['pages/home', '^main_'],
			['/components/card', '^private_'],
			['sub/details', '^sub_'],
		]) {
			modRequire(id)
			expect(registered.at(-1)).toMatchObject({ path: id, pureDataPattern: pattern })
			if (id === '/components/card') expect(registered.at(-1).component).toBe(true)
		}
		expect(registered).toHaveLength(3)
	})
})
