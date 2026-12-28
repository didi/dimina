import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { COMPILE_CACHE_VERSION } from '../src/common/compile-cache.js'
import { storeInfo } from '../src/env.js'

const testDir = path.dirname(fileURLToPath(import.meta.url))
const compileCliPath = path.resolve(testDir, '../src/bin/compile.js')

describe('compile CLI persistent dependency cache', () => {
	let tempDir
	let feDir
	let appPath
	let publicPath

	beforeEach(() => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'compile-cli-cache-'))
		feDir = path.join(tempDir, 'fe')
		appPath = path.join(tempDir, 'examples/miniprogram/cache-app')
		publicPath = path.join(feDir, 'packages/container/public')
		fs.mkdirSync(path.join(feDir, 'packages/compiler/src'), { recursive: true })
		fs.mkdirSync(publicPath, { recursive: true })
		fs.writeFileSync(path.join(feDir, 'packages/compiler/src/stamp.js'), 'compiler stamp\n')
		writeAppFile('app.json', JSON.stringify({ pages: ['pages/index/index'] }))
		writeAppFile('app.js', 'App({})\n')
		writeAppFile('app.wxss', '')
		writeAppFile('project.config.json', JSON.stringify({ appid: 'compile-cache-app' }))
		writeAppFile('pages/index/index.json', '{}')
		writeAppFile('pages/index/index.js', 'Page({ data: { value: 1 } })\n')
		writeAppFile('pages/index/index.wxml', '<view>initial</view>\n')
		writeAppFile('pages/index/index.wxss', '.page { color: red; }\n')
	})

	afterEach(() => {
		fs.rmSync(tempDir, { recursive: true, force: true })
	})

	function writeAppFile(relativePath, content) {
		const filePath = path.join(appPath, relativePath)
		fs.mkdirSync(path.dirname(filePath), { recursive: true })
		fs.writeFileSync(filePath, content)
	}

	function runCompile() {
		return spawnSync(process.execPath, [compileCliPath], {
			cwd: feDir,
			encoding: 'utf8',
			env: {
				...process.env,
				NO_COLOR: '1',
			},
		})
	}

	it.each([
		['./card.wxml', 'card.wxml'],
		['./card', 'card.ddml'],
		['./card', 'card.wxml', 'card.ddml'],
	])('rebuilds import %s when a symlink adds %s (#472)', (src, filename, fallback) => {
		writeAppFile('pages/index/index.wxml', `<import src="${src}"/><template is="card"/>`)
		writeAppFile('shared/card.wxml', '<template name="card"><view>restored card</view></template>')
		if (fallback) writeAppFile(`pages/index/${fallback}`, '<template name="card"><view>fallback card</view></template>')
		const readView = () => fs.readFileSync(path.join(publicPath, 'compile-cache-app/main/pages_index_index.js'), 'utf8')
		const first = runCompile()
		expect(first.status, first.stderr).toBe(0)
		expect(readView()).not.toContain('restored card')
		if (fallback) expect(readView()).toContain('fallback card')

		fs.symlinkSync('../../shared/card.wxml', path.join(appPath, 'pages/index', filename))
		const restored = runCompile()
		expect(restored.status, restored.stderr).toBe(0)
		expect(readView()).toContain('restored card')
		expect(readView()).not.toContain('fallback card')
	})

	it('skips unchanged apps and incrementally runs only the changed dependency stage', () => {
		const first = runCompile()
		expect(first.status, first.stderr).toBe(0)
		const cachePath = path.join(publicPath, 'compile-cache.json')
		const cache = JSON.parse(fs.readFileSync(cachePath, 'utf8'))
		expect(cache.version).toBe(COMPILE_CACHE_VERSION)
		expect(JSON.stringify(cache)).not.toContain(tempDir)
		expect(cache.apps['cache-app']).toMatchObject({
			appInfo: {
				appId: 'compile-cache-app',
				path: 'pages/index/index',
			},
		})
		expect(cache.apps['cache-app'].dependencyGraph.fileEdges.length).toBeGreaterThan(0)
		expect(Object.keys(cache.apps['cache-app'].fileFingerprints).length).toBeGreaterThan(0)

		const publicAppList = JSON.parse(fs.readFileSync(path.join(publicPath, 'appList.json'), 'utf8'))
		expect(publicAppList[0]).not.toHaveProperty('dependencyGraph')

		const second = runCompile()
		expect(second.status, second.stderr).toBe(0)
		expect(second.stdout).not.toContain('编译项目')

		const logicPath = path.join(publicPath, 'compile-cache-app/main/logic.js')
		const stylePath = path.join(publicPath, 'compile-cache-app/main/pages_index_index.css')
		const logicBefore = fs.readFileSync(logicPath, 'utf8')
		const styleBefore = fs.readFileSync(stylePath, 'utf8')
		writeAppFile('pages/index/index.wxml', '<view>incremental view</view>\n')

		const third = runCompile()
		expect(third.status, third.stderr).toBe(0)
		expect(third.stdout).toContain('编译视图')
		expect(third.stdout).not.toContain('编译逻辑')
		expect(third.stdout).not.toContain('编译样式')
		expect(fs.readFileSync(logicPath, 'utf8')).toBe(logicBefore)
		expect(fs.readFileSync(stylePath, 'utf8')).toBe(styleBefore)
		expect(fs.readFileSync(
			path.join(publicPath, 'compile-cache-app/main/pages_index_index.js'),
			'utf8',
		)).toContain('incremental view')
	})
})

describe('temporary compiler output path', () => {
	let tempDir
	let projectPath
	let originalGithubWorkspace
	let originalTargetPath

	beforeEach(() => {
		originalGithubWorkspace = process.env.GITHUB_WORKSPACE
		originalTargetPath = process.env.TARGET_PATH
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'compiler-output-path-'))
		projectPath = path.join(tempDir, 'app')
		process.env.GITHUB_WORKSPACE = tempDir
		delete process.env.TARGET_PATH

		writeProjectFile('app.json', JSON.stringify({ pages: ['pages/index/index'] }))
		writeProjectFile('project.config.json', JSON.stringify({ appid: 'output-path-app' }))
		writeProjectFile('pages/index/index.json', '{}')
		writeProjectFile('pages/index/index.js', 'Page({})\n')
		writeProjectFile('pages/index/index.wxml', '<view />\n')
		writeProjectFile('pages/index/index.wxss', '')
	})

	afterEach(() => {
		vi.restoreAllMocks()
		if (originalGithubWorkspace === undefined) delete process.env.GITHUB_WORKSPACE
		else process.env.GITHUB_WORKSPACE = originalGithubWorkspace
		if (originalTargetPath === undefined) delete process.env.TARGET_PATH
		else process.env.TARGET_PATH = originalTargetPath
		fs.rmSync(tempDir, { recursive: true, force: true })
	})

	function writeProjectFile(relativePath, content) {
		const filePath = path.join(projectPath, relativePath)
		fs.mkdirSync(path.dirname(filePath), { recursive: true })
		fs.writeFileSync(filePath, content)
	}

	it('allocates distinct directories for builds started in the same millisecond', () => {
		vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)

		const firstTargetPath = storeInfo(projectPath).pathInfo.targetPath
		const secondTargetPath = storeInfo(projectPath).pathInfo.targetPath

		expect(firstTargetPath).not.toBe(secondTargetPath)
		expect(path.dirname(firstTargetPath)).toBe(tempDir)
		expect(path.dirname(secondTargetPath)).toBe(tempDir)
		expect(fs.existsSync(firstTargetPath)).toBe(true)
		expect(fs.existsSync(secondTargetPath)).toBe(true)
	})
})
