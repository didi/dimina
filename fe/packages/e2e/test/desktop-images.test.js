import assert from 'node:assert/strict'
import { appendFile, copyFile, cp, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { withMiniProgram } from '@dimina/e2e'

const desktopImages = {
	projectRoot: fileURLToPath(new URL('./fixtures/desktop-images/', import.meta.url)),
	desktop: true,
	browserLaunchOptions: { executablePath: process.env.DIMINA_CHROME_PATH },
	contextOptions: { viewport: { width: 414, height: 736 } },
}

function background(frame, selector) {
	return frame.locator(selector).evaluate(node => getComputedStyle(node).backgroundImage)
}

function backgroundWidth(frame, selector) {
	return frame.locator(selector).evaluate(async (node) => {
		const image = new Image()
		image.src = getComputedStyle(node).backgroundImage.match(/^url\("(.+)"\)$/)[1]
		await image.decode()
		return image.naturalWidth
	})
}

async function useLegacyUrls(page, relative) {
	// Reproduce the two URL formats emitted by older compilers.
	await page.context().route('**/wxheadlessimages001/main/app-config.json', async (route) => {
		const response = await route.fetch()
		const config = await response.json()
		delete config.imageAssets
		await route.fulfill({ response, json: config })
	})
	await page.context().route('**/wxheadlessimages001/main/*.{js,css}', async (route) => {
		const response = await route.fetch()
		const prefix = 'wxheadlessimages001/main/static/'
		let body = (await response.text()).replaceAll('url(static/', `url(/${prefix}`)
		if (relative) body = body.replaceAll(`/${prefix}`, prefix)
		await route.fulfill({ response, body })
	})
}

for (const [desktop, mode] of [
	[true, 'default'],
	[true, 'legacy absolute'],
	[true, 'legacy relative'],
	[false, 'default'],
	[false, 'legacy absolute'],
	[false, 'legacy relative'],
]) {
	test(`loads compiled ${desktop ? 'desktop' : 'Web'} images with ${mode} DMCC URLs`, async (t) => {
		const relative = mode === 'legacy relative'
		const requests = []
		await withMiniProgram({
			...desktopImages,
			desktop,
			async preparePage(page) {
				page.on('request', (request) => {
					if (request.url().includes('dot.svg')) requests.push(new URL(request.url()).pathname)
				})
				if (mode !== 'default') await useLegacyUrls(page, relative)
			},
		}, async ({ page, currentPage }) => {
			const frame = currentPage()
			await frame.locator('.dd-image img[src*="dot.svg"]').nth(2).waitFor({ state: 'attached' })
			const images = await frame.locator('.dd-image img').evaluateAll(async (nodes) => {
				await Promise.all(nodes.map(node => node.decode()))
				return nodes.map(node => ({ src: node.src, width: node.naturalWidth }))
			})
			const base = desktop ? '/desktop/packages/' : '/'
			const path = new RegExp(`^${base}wxheadlessimages001/main/static/[^/]+_dot\\.svg$`)
			const url = images[0].src
			assert.match(new URL(url).pathname, path)
			assert.deepEqual(images.map(image => image.width), [24, 24, 24])
			assert.equal(images[1].src, url)
			assert.equal(images[2].src, `${url}?v=2#dot`)
			await t.test('loads the app.wxss background from the same URL as the image', async () => {
				if (!desktop && mode === 'default') assert.equal(await frame.locator('link[href$="/main/app.css"]').count(), 1)
				assert.equal(await background(frame, '#global-background'), `url("${url}")`)
				assert.equal(await frame.locator('#global-background').evaluate(node => getComputedStyle(node).backgroundSize), 'contain')
			})
			await t.test('decodes escaped non-ASCII filenames from app.wxss', async () => {
				assert.equal(await backgroundWidth(frame, '#escaped-background'), 16)
			})
			await t.test('resolves video posters and sanitized rich-text images', async () => {
				assert.equal(await frame.locator('video').evaluate(node => node.poster), images[2].src)
				const richImage = frame.locator('#rich img')
				assert.equal(await richImage.evaluate(node => node.src), url)
				assert.equal(await richImage.getAttribute('onerror'), null)
			})
			await t.test('preserves rpx shorthands next to a package URL', async () => {
				assert.equal(await background(frame, '#background'), `url("${url}")`)
				assert.equal(await frame.locator('#background').evaluate(node => getComputedStyle(node).padding), '13px 13px 13px 7px')
			})
			await t.test('resolves a background shorthand with a color override', async () => {
				assert.equal(await background(frame, '#shorthand'), `url("${url}")`)
			})
			const worker = page.workers()[0]
			await t.test('loads image metadata without changing the original path', async () => {
				const info = await worker.evaluate(() => new Promise((resolve) => {
					const { src } = getCurrentPages()[0].data
					wx.getImageInfo({ src, success: resolve, fail: resolve })
				}))
				assert.equal(info.errMsg, 'getImageInfo:ok')
				assert.equal(info.width, 24)
				const assetPath = new URL(url).pathname.slice(base.length)
				assert.equal(info.path, `${relative ? '' : '/'}${assetPath}?v=2#dot`)
			})
			await t.test('keeps bound inline backgrounds through updates and resize', async () => {
				assert.equal(await background(frame, '#inline'), `url("${images[2].src}")`)
				await worker.evaluate(() => {
					const current = getCurrentPages()[0]
					current.setData({ src: current.data.src.replace('v=2', 'v=3') })
				})
				await frame.locator('#inline[style*="v=3"]').waitFor()
				await page.setViewportSize({ width: 750, height: 736 })
				await frame.locator('#inline[style*="24px"]').waitFor()
				assert.equal(await frame.locator('#inline').evaluate(node => getComputedStyle(node).backgroundPositionX), '24px')
				assert.equal(await background(frame, '#inline'), `url("${url}?v=3#dot")`)
			})
			assert.ok(requests.length > 0)
			for (const request of requests) assert.match(request, path)
		})
	})
}

test('Web packages without images keep native stylesheet requests', async () => {
	const requests = []
	await withMiniProgram({
		...desktopImages,
		desktop: false,
		projectRoot: fileURLToPath(new URL('./fixtures/desktop-geometry/', import.meta.url)),
		preparePage: page => page.route('**/wxheadlessdesktop001/main/*.css', (route) => {
			const request = route.request()
			requests.push(request.resourceType())
			if (!request.headers().accept.includes('text/css')) return route.fulfill({ status: 406 })
			return route.continue()
		}),
	}, async () => {
		assert.deepEqual(requests, ['stylesheet', 'stylesheet'])
	})
})

for (const [desktop, mode] of [[true, 'default'], [true, 'legacy absolute'], [true, 'legacy relative'], [false, 'legacy relative']]) {
	test(`loads ${mode} ${desktop ? 'desktop' : 'Web'} backgrounds as external stylesheets under CSP`, async () => {
		const failedImages = []
		await withMiniProgram({
			...desktopImages,
			desktop,
			async preparePage(page) {
				if (mode !== 'default') await useLegacyUrls(page, mode === 'legacy relative')
				page.on('response', (response) => {
					if (response.url().includes('/main/static/') && response.status() >= 400) failedImages.push(response.url())
				})
				await page.route('**/pageFrame.html*', async (route) => {
					const response = await route.fetch()
					const policy = "style-src-elem 'self'; connect-src 'none'"
					await route.fulfill({ response, headers: { ...response.headers(), 'Content-Security-Policy': policy } })
				})
			},
		}, async ({ currentPage }) => {
			const frame = currentPage()
			await frame.locator('link[href$="/main/pages_index.css"]').waitFor({ state: 'attached' })
			const src = await frame.locator('.dd-image img').first().evaluate(node => node.src)
			for (const selector of ['#global-background', '#background', '#shorthand']) {
				assert.equal(await background(frame, selector), `url("${src}")`, selector)
			}
			assert.equal(await frame.locator('#shorthand').evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(238, 238, 238)')
			assert.equal(await frame.locator('#background').evaluate(node => getComputedStyle(node).padding), '13px 13px 13px 7px')
			assert.deepEqual(failedImages, [])
		})
	})
}

test('a page named resolvePackageAsset can render images', async () => {
	await withMiniProgram({ ...desktopImages, pagePath: 'resolvePackageAsset' }, async ({ currentPage }) => {
		const src = await currentPage().locator('body').evaluate(node => node.querySelector('.dd-image img')?.src)
		assert.match(src ?? '', /\/packages\/wxheadlessimages001\/main\/static\//)
	})
})

for (const desktop of [true, false]) {
	test(`preserves CSS URL fallbacks and custom functions on ${desktop ? 'desktop' : 'Web'}`, async (t) => {
		const projectRoot = await mkdtemp(join(tmpdir(), 'dimina-wxss-'))
		t.after(() => rm(projectRoot, { recursive: true, force: true }))
		await cp(desktopImages.projectRoot, projectRoot, { recursive: true })
		await copyFile(join(projectRoot, 'images/测试.svg'), join(projectRoot, 'pages/a\u007Fb.svg'))
		await appendFile(join(projectRoot, 'pages/index.wxss'), `
			#background {
				--token: 预览url(../images/dot.svg);
				background-image: url(./a\u000Bb.svg);
			}
			#shorthand { background-image: url(./a\\7f b.svg); }
		`)
		await withMiniProgram({ ...desktopImages, desktop, projectRoot }, async ({ currentPage }) => {
			const frame = currentPage()
			assert.equal(await backgroundWidth(frame, '#background'), 24)
			assert.equal(await backgroundWidth(frame, '#shorthand'), 16)
			const token = await frame.locator('#background').evaluate(node => getComputedStyle(node).getPropertyValue('--token'))
			assert.ok(token.trim().endsWith('url(../images/dot.svg)'), token)
		})
	})

	test(`resolves getImageInfo from the caller during onHide on ${desktop ? 'desktop' : 'Web'}`, async () => {
		await withMiniProgram({ ...desktopImages, desktop, pagePath: 'pages/dynamic' }, async ({ page }) => {
			const worker = page.workers()[0]
			const getWidth = () => worker.evaluate(async () => (await wx.getImageInfo({ src: './images/dot.svg' })).width)
			assert.equal(await getWidth(), 12)
			await worker.evaluate(() => wx.navigateTo({ url: '/resolvePackageAsset' }))
			const hidden = await worker.evaluate(() => getApp().hiddenImage)
			assert.equal(hidden.path, './images/dot.svg')
			assert.equal(hidden.width, 12)
			assert.equal(await getWidth(), 24)
		})
	})

	test(`resolves dynamic package images from the declaring WXML on ${desktop ? 'desktop' : 'Web'}`, async () => {
		const requests = []
		await withMiniProgram({
			...desktopImages,
			desktop,
			pagePath: 'pages/dynamic',
			preparePage: page => page.on('request', (request) => {
				if (request.url().includes('.svg')) requests.push(new URL(request.url()).pathname)
			}),
		}, async ({ page, currentPage }) => {
			const frame = currentPage()
			const widths = () => frame.locator('.dd-image img').evaluateAll(async (nodes) => {
				await Promise.allSettled(nodes.map(node => node.decode()))
				return nodes.map(node => node.naturalWidth)
			})
			assert.deepEqual(await widths(), [16, 20, 24, 24, 32])
			const icon = frame.locator('#joined img')
			const src = await icon.evaluate(node => node.src)
			assert.equal(src, (await frame.locator('#bound img').evaluate(node => node.src)) + '?v=2#icon')
			assert.equal(await background(frame, '#joined'), `url("${src}")`)
			const worker = page.workers()[0]
			assert.equal(await worker.evaluate(() => getCurrentPages()[0].data.src), '../images/dot.svg')
			const info = await worker.evaluate(() => new Promise((resolve) => {
				wx.getImageInfo({ src: './resources/kind/dot.svg', success: resolve, fail: resolve })
			}))
			assert.equal(info.width, 16)
			assert.equal(info.path, './resources/kind/dot.svg')
			await worker.evaluate(() => {
				getCurrentPages()[0].setData({ name: 'square', dir: './resources/kind/', 'items[0].id': 'square' })
			})
			await frame.locator('#included img[src*="square.svg"]').waitFor({ state: 'attached' })
			assert.deepEqual(await widths(), [20, 20, 20, 24, 36])
			const base = desktop ? '/desktop/packages/' : '/'
			assert.ok(requests.length >= 4)
			for (const path of requests) assert.ok(path.startsWith(`${base}wxheadlessimages001/main/static/`), path)
		})
	})
}
