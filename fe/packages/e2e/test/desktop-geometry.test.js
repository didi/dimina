import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { withMiniProgram } from '@dimina/e2e'

const geometryProject = fileURLToPath(new URL('./fixtures/desktop-geometry/', import.meta.url))
const fixedViewportProject = fileURLToPath(new URL('./fixtures/desktop-fixed-viewport/', import.meta.url))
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

async function inspectGrid(frame, count) {
	await frame.getByRole('button', { name: 'Inspect grid' }).click()
	const { count: _, ...report } = await readReport(frame, '#grid-report', new RegExp(`"count":${count},`))
	return frame.locator('#box').evaluate((box, report) => ({
		...report,
		innerWidth: window.innerWidth,
		innerHeight: window.innerHeight,
		boxHeight: box.getBoundingClientRect().height,
	}), report)
}

test('scales a fixed desktop viewport without reflowing its rpx grid or notifying resize listeners', async () => {
	await withMiniProgram({ ...desktopOptions, projectRoot: fixedViewportProject }, async ({ page, currentPage }) => {
		const initial = await inspectGrid(currentPage(), 1)
		assert.equal(initial.boxHeight, initial.gridHeight)
		assert.ok(initial.gridHeight > 0)
		const resizedWindows = [
			{ width: 414, height: 780 },
			{ width: 360, height: 840 },
			{ width: 640, height: 620 },
		]
		for (const [index, resizedWindow] of resizedWindows.entries()) {
			await page.setViewportSize(resizedWindow)
			const resized = await inspectGrid(currentPage(), index + 2)
			assert.equal(resized.gridHeight, resized.boxHeight, 'the once-measured box still fits its rpx grid')
			assert.deepEqual(resized, initial)
			const scale = Math.min(resizedWindow.width / 414, resizedWindow.height / 736)
			const bounds = await page.locator(webviewFrame).boundingBox()
			assert.ok(Math.abs(bounds.width - scale * 414) < 0.05)
			assert.ok(Math.abs(bounds.height - scale * initial.innerHeight) < 0.05)
			assert.ok(Math.abs(bounds.x - (resizedWindow.width - bounds.width) / 2) < 0.05)
			const strip = await page.locator('.desktop-window-drag-region').boundingBox()
			const appRegion = await page.evaluate(({ x, y, width, height }) => {
				const target = document.elementFromPoint(x + width / 2, y + height / 2)
				return getComputedStyle(target).getPropertyValue('--app-region').trim()
			}, strip)
			assert.equal(appRegion, 'drag')
		}
		assert.equal(initial.innerWidth, 414)
		assert.equal(initial.windowWidth, initial.innerWidth)
		assert.equal(initial.windowHeight, initial.innerHeight)
		assert.equal(initial.screenWidth, 414)
		assert.equal(initial.screenHeight, 736)
		assert.equal(initial.statusBarHeight, 20)
		assert.equal(initial.safeArea.top, 64)
		assert.equal(initial.menu.width, 80)
		assert.equal(initial.pageResizes, 0)
		assert.equal(initial.windowResizes, 0)

		const tabBar = page.locator('.dimina-mini-app__tabbar')
		const tabBarHeight = await tabBar.evaluate(element => element.offsetHeight)
		assert.ok(tabBarHeight > 0)
		assert.equal(initial.windowHeight, initial.screenHeight - initial.safeArea.top - tabBarHeight)
		await tabBar.getByText('Other', { exact: true }).click()
		await currentPage().getByText('Other tab').waitFor()
		assert.equal(await currentPage().locator('body').evaluate(() => window.innerHeight), initial.windowHeight)
		await tabBar.getByText('Grid', { exact: true }).click()
		const inspectButton = currentPage().getByRole('button', { name: 'Inspect grid' })
		assert.equal(await inspectButton.evaluate(() => window.innerHeight), initial.windowHeight)

		await page.setViewportSize({ width: 414, height: 1000 })
		await page.waitForFunction(height => document.getElementById('root').getBoundingClientRect().height === height, initial.screenHeight)
		const menu = page.locator('.dimina-mini-app-menu')
		const readStage = () => menu.evaluate((element) => {
			const stage = document.getElementById('root')
			const { left, right, bottom, top } = stage.getBoundingClientRect()
			return {
				top,
				scrollTop: stage.scrollTop,
				appTop: element.closest('.dimina-mini-app').getBoundingClientRect().top,
				hitsMenuInGutter: element.contains(document.elementFromPoint((left + right) / 2, bottom + 20)),
			}
		})
		await inspectButton.focus()
		const stage = await readStage()
		assert.equal(stage.hitsMenuInGutter, false, 'the closed capsule menu does not receive hits in the letterbox')
		await page.keyboard.press('Tab')
		assert.deepEqual(await readStage(), stage, 'Tab does not shift the fixed stage')
		await page.locator('.dimina-mini-app-navigation__actions-variable').click()
		await menu.getByRole('button', { name: '取消' }).click()
	})
})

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
		await currentPage().locator('#window-resize-geometry').filter({ hasText: /^ready$/ }).waitFor()
		await page.setViewportSize({ width: 420, height: 700 })
		const frames = page.locator(webviewFrame)
		const retained = await readReport(page.frameLocator(webviewFrame).first(), '#resize-geometry', /"screenHeight":700/)
		const shown = await readReport(currentPage(), '#resize-geometry', /"screenHeight":700/)
		const windowResize = await readReport(currentPage(), '#window-resize-geometry', /"windowWidth":420/)
		const [retainedHeight, shownHeight] = await frames.evaluateAll(elements => elements.map(element => element.clientHeight))
		assert.notEqual(retainedHeight, shownHeight)
		assert.equal(retained.event.windowHeight, retainedHeight)
		assert.equal(retained.geometry.windowHeight, retainedHeight)
		assert.equal(shown.event.windowHeight, shownHeight)
		assert.equal(shown.geometry.windowHeight, shownHeight)
		assert.equal(shown.event.windowWidth, 420)
		assert.equal(shown.geometry.windowWidth, 420)
		assert.deepEqual(windowResize, shown.event)
		assert.equal(await currentPage().locator('body').evaluate(() => window.innerWidth), 420)
	})
})
