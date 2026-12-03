import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import build from '../src/index.js'

describe('concurrent compiler builds', () => {
	const tempDirs = []

	afterEach(() => {
		for (const tempDir of tempDirs.splice(0)) {
			fs.rmSync(tempDir, { recursive: true, force: true })
		}
	})

	function createProject(name, appId, pagePath) {
		const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), `compiler-${name}-`))
		tempDirs.push(projectDir)
		const write = (relativePath, content) => {
			const filePath = path.join(projectDir, relativePath)
			fs.mkdirSync(path.dirname(filePath), { recursive: true })
			fs.writeFileSync(filePath, content)
		}
		write('app.json', JSON.stringify({ pages: [pagePath] }))
		write('app.js', 'App({})\n')
		write('app.wxss', '')
		write('project.config.json', JSON.stringify({ appid: appId, projectname: name }))
		write(`${pagePath}.json`, '{}')
		write(`${pagePath}.js`, 'Page({})\n')
		write(`${pagePath}.wxml`, `<view>${name}</view>\n`)
		write(`${pagePath}.wxss`, '')
		return projectDir
	}

	it('keeps project metadata and outputs isolated', async () => {
		const firstProject = createProject('first-app', 'first-app-id', 'pages/first/index')
		const secondProject = createProject('second-app', 'second-app-id', 'pages/second/index')
		const firstOutput = path.join(firstProject, 'dist')
		const secondOutput = path.join(secondProject, 'dist')

		const [first, second] = await Promise.all([
			build(firstOutput, firstProject, false),
			build(secondOutput, secondProject, false),
		])

		expect(first).toMatchObject({ appId: 'first-app-id', name: 'first-app', path: 'pages/first/index' })
		expect(second).toMatchObject({ appId: 'second-app-id', name: 'second-app', path: 'pages/second/index' })
		expect(fs.readFileSync(path.join(firstOutput, 'main/app-config.json'), 'utf8')).toContain('pages/first/index')
		expect(fs.readFileSync(path.join(secondOutput, 'main/app-config.json'), 'utf8')).toContain('pages/second/index')
	})

	it('moves compiler-owned temporary output instead of retaining a duplicate tree', async () => {
		const project = createProject('move-output', 'move-output-id', 'pages/index/index')
		const output = path.join(project, 'dist')
		const originalWorkspace = process.env.GITHUB_WORKSPACE
		const originalTargetPath = process.env.TARGET_PATH
		process.env.GITHUB_WORKSPACE = project
		delete process.env.TARGET_PATH

		try {
			await build(output, project, false)
			const retainedCompilerDirs = fs.readdirSync(project)
				.filter(name => name.startsWith('dimina-fe-dist-'))
			expect(retainedCompilerDirs).toEqual([])
			expect(fs.existsSync(path.join(output, 'main/app-config.json'))).toBe(true)
		}
		finally {
			if (originalWorkspace === undefined) delete process.env.GITHUB_WORKSPACE
			else process.env.GITHUB_WORKSPACE = originalWorkspace
			if (originalTargetPath === undefined) delete process.env.TARGET_PATH
			else process.env.TARGET_PATH = originalTargetPath
		}
	})

	it('resets worker diagnostics cleanly across sequential warm-worker builds', async () => {
		const project = createProject('warm-reuse', 'warm-reuse-id', 'pages/index/index')
		const firstOutput = path.join(project, 'dist-1')
		const secondOutput = path.join(project, 'dist-2')
		fs.writeFileSync(path.join(project, 'pages/index/index.js'), 'Page({ onLoad() { wx.getUserProfile() } })\n')
		fs.writeFileSync(path.join(project, 'pages/index/index.wxml'), '<view><live-player /></view>\n')

		await build(firstOutput, project, false, { compatibilityReport: true })
		await build(secondOutput, project, false, { compatibilityReport: true })

		const firstReport = JSON.parse(fs.readFileSync(path.join(firstOutput, 'dimina-compatibility-report.json'), 'utf8'))
		const secondReport = JSON.parse(fs.readFileSync(path.join(secondOutput, 'dimina-compatibility-report.json'), 'utf8'))
		expect(secondReport.warnings).toEqual(firstReport.warnings)
		expect(secondReport.apis).toEqual(firstReport.apis)
		expect(secondReport.components).toEqual(firstReport.components)
	})

	it('downlevels ES2021+ syntax in plain CommonJS files to ES2020 during worker bundle minification', async () => {
		const project = createProject('es2020-cjs', 'es2020-cjs-id', 'pages/index/index')
		const output = path.join(project, 'dist')
		fs.writeFileSync(
			path.join(project, 'pages/index/index.js'),
			'Page({ onLoad(opt) { let a = opt.a; a ??= 1; a ||= 2; return a } })\n',
		)

		await build(output, project, false, { stages: ['logic'] })

		const logicCode = fs.readFileSync(path.join(output, 'main/logic.js'), 'utf8')
		expect(logicCode).not.toContain('??=')
		expect(logicCode).not.toContain('||=')
	})
})
