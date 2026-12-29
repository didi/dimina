import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { withMiniProgram } from '@dimina/e2e'

async function createProject(t, files) {
	const projectRoot = await mkdtemp(join(tmpdir(), 'dimina-subpackage-'))
	t.after(() => rm(projectRoot, { recursive: true, force: true }))
	await writeFile(join(projectRoot, 'project.config.json'), JSON.stringify({ appid: 'subpackage-startup' }))
	for (const [file, content] of Object.entries(files)) {
		const target = join(projectRoot, file)
		await mkdir(dirname(target), { recursive: true })
		await writeFile(target, content)
	}
	return projectRoot
}

test('loads a main page with a custom root and a Unicode space in its background URL', async (t) => {
	const icon = '示例\u3000图.svg'
	const projectRoot = await createProject(t, {
		'app.json': JSON.stringify({ pages: ['home'] }),
		'app.js': 'App({})',
		'home.json': JSON.stringify({ root: 'home' }),
		'home.js': 'Page({ data: { label: "Ready" } })',
		'home.wxml': '<view id="label">{{label}}</view>',
		'home.wxss': `#label { background-image: url(./${icon}) }`,
		[icon]: '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="8"/>',
	})
	await withMiniProgram({
		projectRoot,
		browserLaunchOptions: { executablePath: process.env.DIMINA_CHROME_PATH },
	}, async ({ currentPage }) => {
		const label = currentPage().locator('#label')
		assert.equal(await label.textContent(), 'Ready')
		const size = await label.evaluate(async (el) => {
			const image = new Image()
			image.src = getComputedStyle(el).backgroundImage.match(/^url\("(.+)"\)$/)[1]
			await image.decode()
			return [image.naturalWidth, image.naturalHeight]
		})
		assert.deepEqual(size, [12, 8])
	})
})

for (const independent of [false, true]) {
	test(`starts directly on ${independent ? 'an independent' : 'a regular'} subpackage page`, async (t) => {
		const projectRoot = await createProject(t, {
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
		})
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
