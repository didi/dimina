import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import build from '../src/index.js'

const testDir = path.dirname(fileURLToPath(import.meta.url))
const cliPath = path.resolve(testDir, '../src/bin/index.js')

describe('style error contract', () => {
	const tempDirs = []

	afterEach(() => {
		for (const tempDir of tempDirs) {
			fs.rmSync(tempDir, { recursive: true, force: true })
		}
		tempDirs.length = 0
	})

	function createProject(extension, styleSource) {
		const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'style-error-contract-'))
		tempDirs.push(tempDir)
		const workDir = path.join(tempDir, 'app')
		const outputDir = path.join(tempDir, 'out')
		const pageDir = path.join(workDir, 'pages/index')
		fs.mkdirSync(pageDir, { recursive: true })
		fs.mkdirSync(outputDir)
		fs.writeFileSync(path.join(workDir, 'app.json'), JSON.stringify({
			appid: `style-error-${extension}`,
			pages: ['pages/index/index'],
		}))
		fs.writeFileSync(path.join(workDir, 'project.config.json'), '{}')
		fs.writeFileSync(path.join(workDir, 'app.js'), 'App({})\n')
		fs.writeFileSync(path.join(pageDir, 'index.js'), 'Page({})\n')
		fs.writeFileSync(path.join(pageDir, 'index.json'), '{}')
		fs.writeFileSync(path.join(pageDir, 'index.wxml'), '<view class="page" />\n')
		fs.writeFileSync(path.join(pageDir, `index.${extension}`), styleSource)
		return { outputDir, workDir }
	}

	it.each([
		['less', '.page {\n  color: @missing;\n}\n', 'preprocess', 2],
		['scss', '.page {\n  color: $missing;\n}\n', 'preprocess', 2],
		['wxss', '.page: {\n  color: red;\n}\n', 'transform', 1],
		['wxss', '.page {\n  color: red;\n', 'transform', 1],
	])('rejects invalid %s instead of emitting partial CSS', async (extension, source, stage, line) => {
		const { outputDir, workDir } = createProject(extension, source)
		let error
		try {
			await build(outputDir, workDir, false)
		}
		catch (caught) {
			error = caught
		}

		expect(error).toMatchObject({
			name: 'StyleCompileError',
			file: `/pages/index/index.${extension}`,
			line,
			stage,
		})
		expect(error.message).toContain(`[style:${stage}] /pages/index/index.${extension}:${line}`)
		expect(fs.existsSync(path.join(outputDir, 'main/pages_index_index.css'))).toBe(false)
	})

	it('reports the source file and line of an error in a Sass module', async () => {
		const { outputDir, workDir } = createProject('scss', '@use "./theme";')
		fs.writeFileSync(path.join(workDir, 'pages/index/_theme.scss'), '.card {\n  color: $missing;\n}')

		await expect(build(outputDir, workDir, false)).rejects.toMatchObject({
			name: 'StyleCompileError',
			file: '/pages/index/_theme.scss',
			stage: 'preprocess',
			line: 2,
		})
	})

	it.each([
		['scss', 'math.div', '$space: 40rpx;\n.card {\n  width: $space / 2;\n}'],
		['sass', 'math.div', '$space: 40rpx\n.card\n  padding: 0 $space / 2'],
		['scss', 'color.adjust', '.card {\n  display: block;\n  color: lighten(black, 20%);\n}'],
		['sass', 'color.adjust', '.card\n  display: block\n  background: darken(white, 20%)'],
	])('rejects legacy %s expressions with a migration hint for %s', async (extension, replacement, source) => {
		const { outputDir, workDir } = createProject(extension, source)
		await expect(build(outputDir, workDir, false)).rejects.toMatchObject({
			name: 'StyleCompileError',
			file: `/pages/index/index.${extension}`,
			stage: 'preprocess',
			line: 3,
			message: expect.stringContaining(replacement),
		})
		expect(fs.existsSync(path.join(outputDir, 'main/pages_index_index.css'))).toBe(false)
	})

	it.each([false, true])('locates slash division in a Sass partial (sourcemap=%s)', async (sourcemap) => {
		const { outputDir, workDir } = createProject('scss', '@use "./theme";')
		fs.writeFileSync(path.join(workDir, 'pages/index/_theme.scss'), [
			'$space: 40rpx;',
			'',
			'.card {',
			'  margin-left: $space / 2;',
			'}',
		].join('\n'))

		await expect(build(outputDir, workDir, false, { sourcemap })).rejects.toMatchObject({
			name: 'StyleCompileError',
			file: '/pages/index/_theme.scss',
			stage: 'preprocess',
			line: 4,
			column: 3,
			message: expect.stringContaining('math.div'),
		})
	})

	it.each([
		['wxss', '.page {\n  color: red;\n', 'transform', '1:1', 'Unclosed block'],
		['scss', '$space: 40rpx;\n.card { width: $space / 2; }', 'preprocess', '2:9', 'math.div'],
	])('returns a non-zero CLI status with the original %s location', (extension, source, stage, location, hint) => {
		const { outputDir, workDir } = createProject(extension, source)
		const result = spawnSync(process.execPath, [
			cliPath,
			'build',
			'--work-path',
			workDir,
			'--target-path',
			outputDir,
			'--no-app-id-dir',
		], {
			encoding: 'utf8',
			env: {
				...process.env,
				NO_COLOR: '1',
			},
		})

		expect(result.status).toBe(1)
		expect(result.stderr).toContain(`${workDir} 编译出错`)
		expect(result.stderr).toContain(`[style:${stage}] /pages/index/index.${extension}:${location}`)
		expect(result.stderr).toContain(hint)
	})
})
