import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { withMiniProgram } from '@dimina/e2e'

const geometryProject = fileURLToPath(new URL('./fixtures/desktop-geometry/', import.meta.url))
const gameProject = fileURLToPath(new URL('./fixtures/desktop-game/', import.meta.url))
const viewport = { width: 460, height: 780 }
const webviewFrame = '.dimina-native-webview__window'
const desktopOptions = {
	desktop: true,
	browserLaunchOptions: { executablePath: process.env.DIMINA_CHROME_PATH },
	contextOptions: { viewport },
}

async function inspectGeometry(frame, count) {
	await frame.getByRole('button', { name: 'Inspect geometry' }).click()
	return readReport(frame, '#geometry', new RegExp(`"count":${count},`))
}

async function readReport(frame, selector, marker) {
	const report = frame.locator(selector).filter({ hasText: marker })
	await report.waitFor({ state: 'attached' })
	return JSON.parse(await report.textContent())
}

test('keeps the desktop drag strip above mini programs and out of the game canvas', async () => {
	await withMiniProgram({ ...desktopOptions, projectRoot: geometryProject }, async ({ page, currentPage }) => {
		await currentPage().getByText('Custom tab', { exact: true }).waitFor()
		assert.equal(await page.evaluate(() => getComputedStyle(document.elementFromPoint(100, 10)).getPropertyValue('--app-region').trim()), 'drag')
	})

	await withMiniProgram({ ...desktopOptions, projectRoot: gameProject, contextOptions: { viewport, hasTouch: true } }, async ({ page, currentPage }) => {
		const canvas = currentPage().locator('canvas[data-dimina-game-canvas]')
		await canvas.waitFor()
		await canvas.evaluate((element) => {
			const touches = []
			element.addEventListener('touchstart', (event) => {
				touches.push(event.changedTouches[0].clientY)
				element.dataset.touches = JSON.stringify(touches)
			})
		})
		await page.touchscreen.tap(100, 30)
		await page.touchscreen.tap(100, 10)
		assert.deepEqual(JSON.parse(await canvas.getAttribute('data-touches')), [30, 10])
	})
})

test('reads the visible desktop tab geometry after switching to a cached tab', async () => {
	await withMiniProgram({ ...desktopOptions, projectRoot: geometryProject }, async ({ page, currentPage }) => {
		await currentPage().getByText('Custom tab', { exact: true }).waitFor()
		const initial = await inspectGeometry(currentPage(), 1)
		await page.getByText('Normal', { exact: true }).click()
		await currentPage().getByText('Normal tab', { exact: true }).waitFor()
		const normal = await inspectGeometry(currentPage(), 1)
		assert.equal(initial.sync.windowHeight - normal.sync.windowHeight, 64)

		await page.getByText('Custom', { exact: true }).click()
		await currentPage().getByText('Custom tab', { exact: true }).waitFor()
		const cached = await inspectGeometry(currentPage(), 2)
		assert.deepEqual(cached.sync, initial.sync)
		assert.deepEqual(cached.async, cached.sync)
		assert.deepEqual(cached.callback, cached.sync)

		await page.locator(webviewFrame).last().waitFor({ state: 'hidden' })
		const outgoing = await readReport(page.frameLocator(webviewFrame).last(), '#hide-geometry', /"async":/)
		assert.deepEqual(outgoing.sync, normal.sync)
		assert.deepEqual(outgoing.async, normal.sync)
	})
})

test('keeps the desktop source viewport during onHide and refreshes it on return', async () => {
	await withMiniProgram({ ...desktopOptions, projectRoot: geometryProject }, async ({ page, currentPage }) => {
		await currentPage().getByText('Custom tab', { exact: true }).waitFor()
		const source = page.frameLocator(webviewFrame).first()
		const initial = await readReport(source, '#show-geometry', /"count":1,/)
		assert.equal(initial.geometry.statusBarHeight, 20)
		assert.equal(initial.geometry.safeTop, 20)

		await source.getByRole('button', { name: 'Open detail' }).click()
		await currentPage().getByText('Default detail', { exact: true }).waitFor()
		const detail = await readReport(currentPage(), '#show-geometry', /"count":1,/)
		assert.equal(detail.geometry.windowHeight, viewport.height - 64)
		assert.equal(detail.geometry.safeTop, 64)
		const hidden = await readReport(source, '#hide-geometry', /"async":/)
		assert.deepEqual(hidden.sync, initial.geometry)
		assert.deepEqual(hidden.async, hidden.sync)

		await page.locator('.dimina-native-webview__navigation-left-btn:visible').click()
		const returned = await readReport(currentPage(), '#show-geometry', /"count":2,/)
		assert.deepEqual(returned.geometry, initial.geometry)
	})
})

test('reports the measured desktop size to each stacked page during resize', async () => {
	await withMiniProgram({ ...desktopOptions, projectRoot: geometryProject }, async ({ page, currentPage }) => {
		await currentPage().getByRole('button', { name: 'Open detail' }).click()
		await currentPage().getByText('Default detail', { exact: true }).waitFor()
		await page.setViewportSize({ width: viewport.width, height: 700 })
		const frames = page.locator(webviewFrame)
		const retained = await readReport(page.frameLocator(webviewFrame).first(), '#resize-geometry', /"screenHeight":700/)
		const shown = await readReport(currentPage(), '#resize-geometry', /"screenHeight":700/)
		const [retainedHeight, shownHeight] = await frames.evaluateAll(elements => elements.map(element => element.clientHeight))
		assert.notEqual(retainedHeight, shownHeight)
		assert.equal(retained.event.windowHeight, retainedHeight)
		assert.equal(retained.geometry.windowHeight, retainedHeight)
		assert.equal(shown.event.windowHeight, shownHeight)
		assert.equal(shown.geometry.windowHeight, shownHeight)
	})
})
