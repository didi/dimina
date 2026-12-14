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

test('keeps the rpx grid and tab bar at their logical size while scaling the desktop window', async () => {
	const contextOptions = { viewport: { width: 414, height: 736 } }
	await withMiniProgram({ ...desktopOptions, projectRoot: fixedViewportProject, contextOptions }, async ({ page, currentPage }) => {
		const initial = await inspectGrid(currentPage(), 1)
		assert.equal(initial.boxHeight, initial.gridHeight)
		assert.ok(initial.gridHeight > 0)
		const tabBar = page.locator('.dimina-mini-app__tabbar')
		const tabBarHeight = await tabBar.evaluate(element => element.offsetHeight)
		assert.ok(tabBarHeight > 0)
		const resizedWindows = [
			{ width: 360, height: 640 },
			{ width: 414, height: 780 },
			{ width: 360, height: 840 },
			{ width: 640, height: 620 },
		]
		let windowHeight
		for (const [index, resizedWindow] of resizedWindows.entries()) {
			await page.setViewportSize(resizedWindow)
			const scale = resizedWindow.width / 414
			const screenHeight = Math.round(resizedWindow.height / scale)
			windowHeight = screenHeight - initial.safeArea.top - tabBarHeight
			// The first resize preserves the aspect ratio and only changes the scale.
			if (index === 0) {
				await page.waitForFunction(width => Math.abs(document.getElementById('root').getBoundingClientRect().width - width) < 0.05, resizedWindow.width)
			}
			else {
				const event = await readReport(currentPage(), '#grid-report', /"size":/)
				assert.deepEqual(event.size, { windowWidth: 414, windowHeight })
			}
			const resized = await inspectGrid(currentPage(), index + 2)
			assert.equal(resized.gridHeight, resized.boxHeight, 'the once-measured box still fits its rpx grid')
			assert.deepEqual(resized, {
				...initial, screenHeight, windowHeight, innerHeight: windowHeight,
				safeArea: { ...initial.safeArea, bottom: screenHeight, height: screenHeight - initial.safeArea.top },
				pageResizes: index, windowResizes: index,
			})
			const bounds = await page.locator(webviewFrame).boundingBox()
			assert.ok(Math.abs(bounds.width - resizedWindow.width) < 0.05)
			assert.ok(Math.abs(bounds.height / scale - windowHeight) <= 0.5)
			assert.ok(Math.abs(bounds.x) < 0.05)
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

		assert.equal(initial.windowHeight, initial.screenHeight - initial.safeArea.top - tabBarHeight)
		await tabBar.getByText('Other', { exact: true }).click()
		await currentPage().getByText('Other tab').waitFor()
		assert.equal(await currentPage().locator('body').evaluate(() => window.innerHeight), windowHeight)
		await tabBar.getByText('Grid', { exact: true }).click()
		const inspectButton = currentPage().getByRole('button', { name: 'Inspect grid' })
		assert.equal(await inspectButton.evaluate(() => window.innerHeight), windowHeight)

		await page.setViewportSize({ width: 414, height: 1000 })
		await page.waitForFunction(() => document.getElementById('root').clientHeight === 1000)
		const menu = page.locator('.dimina-mini-app-menu')
		const readStage = () => menu.evaluate((element) => {
			const stage = document.getElementById('root')
			const { top } = stage.getBoundingClientRect()
			return {
				top,
				scrollTop: stage.scrollTop,
				appTop: element.closest('.dimina-mini-app').getBoundingClientRect().top,
				hitsClosedMenu: element.contains(document.elementFromPoint(innerWidth / 2, innerHeight - 1)),
			}
		})
		await inspectButton.focus()
		const stage = await readStage()
		assert.equal(stage.hitsClosedMenu, false)
		await page.keyboard.press('Tab')
		assert.deepEqual(await readStage(), stage, 'Tab does not shift the fixed stage')
		await page.locator('.dimina-mini-app-navigation__actions-variable').click()
		await menu.getByRole('button', { name: '取消' }).click()
	})
})

test('fits a desktop mini program to the window width and resizes its logical height', async () => {
	const sizes = [
		{ width: 508, height: 660 },
		{ width: 900, height: 736 },
		{ width: 414, height: 736 },
		{ width: 414, height: 1000 },
		{ width: 360, height: 840 },
		{ width: 2760, height: 400 }, // The navigation area takes the entire logical height.
		{ width: 508, height: 660 },
	]
	await withMiniProgram({
		...desktopOptions,
		projectRoot: fixedViewportProject,
		pagePath: 'pages/fit/index',
		contextOptions: { viewport: sizes[0] },
	}, async ({ page }) => {
		// A zero-height frame is still attached and must receive the next resize.
		const frame = page.frameLocator(webviewFrame)
		for (const [i, { width, height }] of sizes.entries()) {
			const scale = width / 414
			const screenHeight = Math.round(height / scale)
			const windowHeight = Math.max(0, screenHeight - 64)
			const size = { windowWidth: 414, windowHeight }
			if (i) await page.setViewportSize({ width, height })
			const report = await readReport(frame, '#report', i ? new RegExp(`"screenHeight":${screenHeight},`) : /"viewport":/)
			assert.deepEqual(report, {
				...size, screenWidth: 414, screenHeight, menuWidth: 80,
				viewport: { width: 414, height: windowHeight },
				...(i && { size }),
			})
			if (i) assert.deepEqual(await readReport(frame, '#window-resize', new RegExp(`"windowHeight":${windowHeight}\\b`)), size)
			const stage = await page.locator('#root').boundingBox()
			assert.ok(Math.abs(stage.width - width) < 0.05 && Math.abs(stage.height - height) < 0.05)
			if (!windowHeight) continue
			const right = await frame.locator('#right').boundingBox()
			const bottom = await frame.locator('#bottom').boundingBox()
			assert.ok(Math.abs(right.x + right.width - width) < 0.05)
			assert.ok(Math.abs(right.height / scale - windowHeight) < 1)
			assert.ok(Math.abs(bottom.y + bottom.height - height) < 1)
			assert.ok(Math.abs(bottom.height / scale - 55) < 0.05)
		}
	})
})

test('delivers logical viewport changes to the replacement app after a desktop restart', async () => {
	const contextOptions = { viewport: { width: 414, height: 736 } }
	await withMiniProgram({ ...desktopOptions, projectRoot: fixedViewportProject, contextOptions }, async ({ page, currentPage }) => {
		await currentPage().getByRole('button', { name: 'Inspect grid' }).waitFor()
		const original = page.workers()[0]
		const replaced = original.waitForEvent('close')
		await original.evaluate(() => { wx.restartMiniProgram({ path: '/pages/fit/index' }) })
		await replaced
		await readReport(currentPage(), '#report', /"viewport":/)
		for (const height of [850, 910]) {
			await page.setViewportSize({ width: 414, height })
			const report = await readReport(currentPage(), '#report', new RegExp(`"screenHeight":${height},`))
			const size = { windowWidth: 414, windowHeight: height - 64 }
			assert.equal(report.windowHeight, size.windowHeight)
			assert.deepEqual(report.size, size)
			assert.deepEqual(await readReport(currentPage(), '#window-resize', new RegExp(`"windowHeight":${size.windowHeight}\\b`)), size)
			assert.equal(await page.workers()[0].evaluate(() => wx.getWindowInfo().windowHeight), size.windowHeight)
		}
	})
})

test('drops unloaded page listeners and honors offWindowResize in onUnload while preserving app listeners', async () => {
	await withMiniProgram({ ...desktopOptions, projectRoot: geometryProject }, async ({ page, currentPage }) => {
		const open = currentPage().getByRole('button', { name: 'Open detail' })
		await open.waitFor()
		const worker = page.workers()[0]
		assert.equal(await worker.evaluate(() => typeof wx.offWindowResize), 'function')
		for (const width of [410, 420]) {
			await open.click()
			await currentPage().locator('#window-resize-geometry').filter({ hasText: /^ready$/ }).waitFor()
			await page.setViewportSize({ width, height: 710 })
			await readReport(currentPage(), '#window-resize-geometry', new RegExp(`"windowWidth":${width}`))
			await page.locator('.dimina-native-webview__navigation-left-btn:visible').click()
			await open.waitFor()
			await page.setViewportSize({ width: width + 1, height: 700 })
			await readReport(currentPage(), '#resize-geometry', new RegExp(`"windowWidth":${width + 1}`))
		}
		assert.deepEqual(await worker.evaluate(() => getApp().resizeWidths), {
			app: [410, 411, 420, 421],
			temporary: [410],
			detail: [410, 420],
		})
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
