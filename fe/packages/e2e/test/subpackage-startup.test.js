import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { withMiniProgram } from '@dimina/e2e'

for (const independent of [false, true]) {
	test(`starts directly on ${independent ? 'an independent' : 'a regular'} subpackage page`, async (t) => {
		const projectRoot = await mkdtemp(join(tmpdir(), 'dimina-subpackage-'))
		t.after(() => rm(projectRoot, { recursive: true, force: true }))
		await mkdir(join(projectRoot, 'feature'))
		const files = {
			'project.config.json': JSON.stringify({ appid: 'subpackage-startup' }),
			'app.json': JSON.stringify({
				pages: ['index'],
				subPackages: [{ root: 'feature/', pages: ['home'], independent }],
			}),
			'app.js': 'App({ onLaunch({ path }) { this.entry = path } })',
			'index.js': 'Page({})',
			'index.wxml': '<view>Home</view>',
			'feature/home.js': `Page({
				onLoad({ from }) {
					this.setData({ label: (getApp()?.entry || 'independent') + '/' + from })
				},
			})`,
			'feature/home.wxml': '<view id="label">{{label}}</view>',
			'feature/home.wxss': '#label { color: #123456 }',
		}
		for (const [file, content] of Object.entries(files)) await writeFile(join(projectRoot, file), content)
		await withMiniProgram({
			projectRoot,
			pagePath: '/feature/home?from=share',
			browserLaunchOptions: { executablePath: process.env.DIMINA_CHROME_PATH },
		}, async ({ currentPage }) => {
			const label = currentPage().locator('#label')
			assert.equal(await label.textContent(), independent ? 'independent/share' : 'feature/home/share')
			assert.equal(await label.evaluate(el => getComputedStyle(el).color), 'rgb(18, 52, 86)')
		})
	})
}
