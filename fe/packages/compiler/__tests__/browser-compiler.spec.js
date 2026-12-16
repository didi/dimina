import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { Worker } from 'node:worker_threads'
import { build } from 'vite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { modDefine, modRequire } from '../../common/src/core/amd.js'

describe('browser compiler registration metadata', () => {
	let outputDir
	beforeAll(async () => {
		outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dimina-browser-metadata-'))
		await build({
			configFile: fileURLToPath(new URL('../vite.browser.config.mjs', import.meta.url)),
			build: { outDir: outputDir },
		})
	}, 30000)
	afterAll(() => {
		const relative = path.relative(fs.realpathSync(os.tmpdir()), fs.realpathSync(outputDir))
		if (relative.startsWith('..') || path.isAbsolute(relative)) {
			throw new Error('The browser build must stay inside the temporary directory')
		}
		fs.rmSync(outputDir, { recursive: true, force: true })
	})

	async function compile(files) {
		const worker = new Worker(new URL('./fixtures/browser-compiler-worker.mjs', import.meta.url), {
			workerData: { files, outputDir, entry: path.join(outputDir, 'browser.js') },
			execArgv: [],
		})
		try {
			return await new Promise((resolve, reject) => {
				let completed = false
				worker.once('message', (result) => {
					completed = true
					if (result.error) reject(new Error(result.error.stack || result.error.message))
					else resolve(result)
				})
				worker.once('error', reject)
				worker.once('exit', (code) => {
					if (!completed) reject(new Error(`Browser compilation worker exited before returning output: ${code}`))
				})
			})
		}
		finally {
			await worker.terminate()
		}
	}

	it.each([
		['ordinary modules', 'plain', ''],
		['local globalThis bindings', 'shadow', 'const globalThis = {}\n'],
	])('loads a page and component with %s', async (_name, prefix, declaration) => {
		const page = `pages/${prefix}/home`
		const component = `components/${prefix}/card`
		const compiled = await compile({
			'app.json': JSON.stringify({ pages: [page] }),
			'app.js': 'App({})\n',
			'app.wxss': '',
			[`${page}.json`]: JSON.stringify({ pureDataPattern: '^page_', usingComponents: { card: `/${component}` } }),
			[`${page}.js`]: `${declaration}Page({})\n`,
			[`${page}.wxml`]: '<card />\n',
			[`${page}.wxss`]: '',
			[`${component}.json`]: JSON.stringify({ component: true, pureDataPattern: '^private_' }),
			[`${component}.js`]: `${declaration}Component({})\n`,
			[`${component}.wxml`]: '<view>card</view>\n',
			[`${component}.wxss`]: '',
		})
		const { output, assets, entrySHA256 } = compiled
		expect(assets).toHaveLength(2)
		expect(new Set(assets.map(asset => asset.path)).size).toBe(2)
		for (const asset of assets) expect(asset.bytes).toBeGreaterThan(0)
		console.log('Browser compiler fixture:', JSON.stringify({
			case: _name, entrySHA256, assets, outputFiles: Object.keys(output), logicCode: output['main/logic.js'],
		}))
		const registered = []
		const context = { modDefine, App() {} }
		context.Page = context.Component = () => registered.push(context.__extraInfo)
		vm.runInNewContext(output['main/logic.js'], context)
		expect(registered).toHaveLength(0)
		expect(context.__extraInfo).toBeUndefined()
		modRequire('app')
		expect(context.__extraInfo).toBeUndefined()
		modRequire(`/${component}`)
		expect.soft(registered.at(-1)).toMatchObject({ path: `/${component}`, component: true, pureDataPattern: '^private_' })
		modRequire(page)
		expect.soft(registered.at(-1)).toMatchObject({ path: page, pureDataPattern: '^page_', usingComponents: { card: `/${component}` } })
		expect(registered).toHaveLength(2)
	}, 15000)
})
