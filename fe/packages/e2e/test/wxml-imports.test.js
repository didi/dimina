import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { withMiniProgram } from '@dimina/e2e'

test('an import-only page loads and WXML updates preserve literal placeholders (#472)', async (t) => {
	const projectRoot = await mkdtemp(join(tmpdir(), 'dimina-wxml-'))
	t.after(() => rm(projectRoot, { recursive: true, force: true }))
	await mkdir(join(projectRoot, 'pages'))
	const placeholder = `\${this.name}`
	const files = {
		'project.config.json': JSON.stringify({ appid: 'wxml-imports' }),
		'app.json': JSON.stringify({ pages: ['pages/empty', 'pages/home'] }),
		'app.js': 'App({})',
		'pages/home.js': `Page({
			data: { name: 'First' },
			update() { this.setData({ name: 'Second' }) },
		})`,
		'pages/home.wxml': `<view>
			<view id="label" intro="${placeholder}" mixed="${placeholder} - {{name}}"
				actual="{{this.name}}" optional="{{this?.name}}" computed="{{this['name']}}">{{this.name}}</view>
			<button bindtap="update">Update</button>
		</view>`,
		'pages/empty.js': 'Page({})',
		// Keep the final newline out of this file. Whitespace used to mask the missing module.
		'pages/empty.wxml': '<import src="./missing.wxml"/>',
	}
	for (const [file, content] of Object.entries(files)) await writeFile(join(projectRoot, file), content)
	await withMiniProgram({
		projectRoot,
		browserLaunchOptions: { executablePath: process.env.DIMINA_CHROME_PATH },
	}, async ({ page, currentPage }) => {
		assert.equal(await page.locator('#mount').getAttribute('data-startup'), 'ready')
		await page.workers()[0].evaluate(() => new Promise((resolve, reject) => {
			wx.navigateTo({ url: '/pages/home', success: resolve, fail: reject })
		}))
		const label = currentPage().locator('#label')
		async function checkLabel(name) {
			await label.filter({ hasText: name }).waitFor()
			assert.equal(await label.getAttribute('intro'), placeholder)
			assert.equal(await label.getAttribute('mixed'), `${placeholder} - ${name}`)
			assert.equal(await label.getAttribute('actual'), name)
			assert.equal(await label.getAttribute('optional'), name)
			assert.equal(await label.getAttribute('computed'), name)
		}
		await checkLabel('First')
		await currentPage().getByText('Update', { exact: true }).click()
		await checkLabel('Second')
	})
})
