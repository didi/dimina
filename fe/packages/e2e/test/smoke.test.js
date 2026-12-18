import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { withMiniProgram } from '@dimina/e2e'

const projectRoot = fileURLToPath(new URL('./fixtures/smoke/', import.meta.url))

test('WXSS preserves view.counter > .counter > view across app and page styles (#452)', async () => {
	await withMiniProgram({
		projectRoot,
		browserLaunchOptions: { executablePath: process.env.DIMINA_CHROME_PATH },
	}, async ({ currentPage }) => {
		const styles = await currentPage().locator('.counter').evaluate((element) => {
			const { display, flexDirection, alignItems, justifyContent } = getComputedStyle(element)
			return { display, flexDirection, alignItems, justifyContent }
		})
		assert.deepEqual(styles, {
			display: 'flex',
			flexDirection: 'column',
			alignItems: 'center',
			justifyContent: 'center',
		})
	})
})

test('canvas touch bindings and native scrolling coexist unless the gesture is captured (#447)', async () => {
	await withMiniProgram({
		projectRoot,
		pagePath: 'pages/charts/index',
		browserLaunchOptions: { executablePath: process.env.DIMINA_CHROME_PATH },
		contextOptions: { hasTouch: true },
	}, async ({ page, currentPage }) => {
		const frame = currentPage()
		const charts = frame.locator('#charts')
		await charts.waitFor()
		const box = await charts.boundingBox()
		// Synthetic DOM touch events bypass Chromium's scroll handling.
		const input = await page.context().newCDPSession(page)
		async function drag(selector, vertical = false) {
			const canvas = await frame.locator(selector).boundingBox()
			for (let step = 0; step <= 8; step++) {
				const x = box.x + box.width * (vertical ? 0.5 : 0.8 - step * 0.075)
				const y = canvas.y + canvas.height / 2 - (vertical ? step * 12 : 0)
				await input.send('Input.dispatchTouchEvent', {
					type: step === 0 ? 'touchStart' : 'touchMove',
					touchPoints: [{ x, y }],
				})
			}
			await input.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
		}
		for (const id of ['plain', 'second', 'caught']) {
			await drag(`#${id}`)
			const result = frame.locator('#result').filter({ hasText: `${id}:` })
			const [, distance, clientDistance] = (await result.textContent()).split(':').map(Number)
			assert.ok(distance > box.width * 0.4, `${id} received only ${distance}px`)
			assert.equal(distance, clientDistance)
			assert.equal(await charts.evaluate(el => el.scrollLeft), 0)
		}

		await drag('#native')
		const result = frame.locator('#result').filter({ hasText: 'native:' })
		const [, distance, clientDistance] = (await result.textContent()).split(':').map(Number)
		assert.ok(clientDistance > box.width * 0.4)
		assert.ok(await frame.locator('#overflow').evaluate(el => el.scrollLeft > 0))
		assert.ok(distance < clientDistance, 'relative x follows the scrolling canvas')

		await frame.locator('#tap-only').tap({ position: { x: 40, y: 40 } })
		await frame.getByText('tap', { exact: true }).waitFor()
		await drag('#tap-only')
		assert.ok(await charts.evaluate(el => el.scrollLeft > 0))

		await drag('#plain', true)
		assert.ok(await frame.locator('#vertical').evaluate(el => el.scrollTop > 0))
	})
})

test('compiles, renders, updates through import() and navigates a mini program in Chromium', async () => {
	await withMiniProgram({
		projectRoot,
		browserLaunchOptions: { executablePath: process.env.DIMINA_CHROME_PATH },
	}, async ({ page, currentPage }) => {
		await currentPage().getByText('Count: 0', { exact: true }).waitFor()
		assert.equal(page.workers().length, 1)

		await currentPage().getByText('Increment', { exact: true }).click()
		await currentPage().getByText('Count: 1', { exact: true }).waitFor()
		await currentPage().getByText('Open details', { exact: true }).click()
		await currentPage().getByText('Details for count 1', { exact: true }).waitFor()

		await currentPage().getByText('Go back', { exact: true }).click()
		await currentPage().getByText('Count: 1', { exact: true }).waitFor()
	})
})

test('opens and reopens a picker without resending unchanged rows during the transition', async () => {
	await withMiniProgram({
		projectRoot,
		pagePath: 'pages/popup/index',
		browserLaunchOptions: { executablePath: process.env.DIMINA_CHROME_PATH },
	}, async ({ page, currentPage }) => {
		const frame = currentPage()
		const open = frame.getByText('Open choices', { exact: true })
		const serviceRowCount = () => page.workers()[0].evaluate(() => getCurrentPages().at(-1).selectAllComponents('.option').length)
		await open.evaluate(() => {
			const bridge = window.DiminaRenderBridge
			const publish = bridge.publish
			window.treeUpdates = []
			bridge.publish = (raw) => {
				const { type, body } = JSON.parse(raw)
				if (type === 'mW') window.treeUpdates.push(body)
				return publish.call(bridge, raw)
			}
		})

		for (const value of [3, 6]) {
			await open.click()
			await frame.locator('#sheet.active').waitFor()
			assert.equal(await serviceRowCount(), 80)
			await frame.locator('.option').nth(2).click()
			await frame.getByText(`Selected: ${value}`, { exact: true }).waitFor()
			assert.equal(await frame.locator('.popup').count(), 0)
			assert.equal(await serviceRowCount(), 0)

			const updates = await open.evaluate(() => window.treeUpdates.splice(0))
			const nodes = updates.flatMap(update => update.changes ?? update.nodes)
			assert.equal(nodes.filter(node => node.class === 'option').length, 80)
			const transitions = updates.filter(update => !update.order && !update.nodes)
			assert.deepEqual(transitions.map(update => update.changes.map(node => node.id).sort()), [['mask', 'sheet']])
		}
	})
})
