import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { withMiniProgram } from '@dimina/e2e'

const projectRoot = fileURLToPath(new URL('./fixtures/smoke/', import.meta.url))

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
