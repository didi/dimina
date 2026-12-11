import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { withMiniProgram } from '@dimina/e2e'

const projectRoot = fileURLToPath(new URL('./fixtures/tab-page-stack/', import.meta.url))

async function switchTab(currentPage, tab, visits) {
	await currentPage().getByRole('button', { name: `Go ${tab}`, exact: true }).click()
	const frame = currentPage()
	const target = frame.getByText(`Tab ${tab}`, { exact: true })
	await target.or(frame.getByText(`Skipped ${tab}`, { exact: true })).waitFor()
	assert.ok(await target.isVisible(), `the getCurrentPages() guard blocked switching to tab ${tab}`)
	await frame.getByText(`Visits: ${visits}`, { exact: true }).waitFor()
	return JSON.parse(await frame.locator('#shown-stack').textContent())
}

for (const desktop of [false, true]) {
	test(`switchTab keeps only the current tab on the ${desktop ? 'desktop' : 'Web'} navigation stack`, async () => {
		await withMiniProgram({
			projectRoot,
			desktop,
			browserLaunchOptions: { executablePath: process.env.DIMINA_CHROME_PATH },
		}, async ({ currentPage }) => {
			await currentPage().getByText('Visits: 1', { exact: true }).waitFor()
			const reports = [JSON.parse(await currentPage().locator('#shown-stack').textContent())]

			reports.push(await switchTab(currentPage, 'B', 1))
			await currentPage().getByRole('button', { name: 'Increment', exact: true }).click()
			await currentPage().getByText('Count: 1', { exact: true }).waitFor()
			for (const [tab, visits] of [['C', 1], ['A', 2], ['B', 2], ['C', 2], ['A', 3], ['C', 3]]) {
				reports.push(await switchTab(currentPage, tab, visits))
			}

			assert.deepEqual(reports, ['a', 'b', 'c', 'a', 'b', 'c', 'a', 'c'].map(tab => [`pages/${tab}/index`]))
			await currentPage().getByText('7:["pages/c/index"]', { exact: true }).waitFor()

			await switchTab(currentPage, 'B', 3)
			await currentPage().getByText('Count: 1', { exact: true }).waitFor()
			await currentPage().getByRole('button', { name: 'Open detail', exact: true }).click()
			await currentPage().getByText('Detail', { exact: true }).waitFor()
			await currentPage().getByText('Visits: 1', { exact: true }).waitFor()
			assert.deepEqual(JSON.parse(await currentPage().locator('#shown-stack').textContent()), [
				'pages/b/index',
				'pages/detail/index',
			])

			assert.deepEqual(await switchTab(currentPage, 'C', 4), ['pages/c/index'])
		})
	})

	test(`a late reLaunch tab stays out of the ${desktop ? 'desktop' : 'Web'} navigation stack`, async () => {
		const tabAScript = '**/main/pages_a_index.js*'
		const release = Promise.withResolvers()
		let delayTabA = false
		await withMiniProgram({
			projectRoot,
			desktop,
			browserLaunchOptions: { executablePath: process.env.DIMINA_CHROME_PATH },
			preparePage: page => page.route(tabAScript, async (route) => {
				if (delayTabA) await release.promise
				await route.continue()
			}),
		}, async ({ page, currentPage }) => {
			try {
				await currentPage().getByText('Visits: 1', { exact: true }).waitFor()
				delayTabA = true
				await Promise.all([
					page.waitForRequest(tabAScript),
					currentPage().getByRole('button', { name: 'Restart', exact: true }).click(),
				])

				// The host tab bar already exists while the reLaunched tab's script is pending.
				await page.locator('.dimina-tabbar-item[data-path="pages/b/index"]').click()
				await currentPage().getByText('Tab B', { exact: true }).waitFor()
				await currentPage().getByText('Visits: 1', { exact: true }).waitFor()
				assert.deepEqual(JSON.parse(await currentPage().locator('#shown-stack').textContent()), ['pages/b/index'])

				release.resolve()
				const report = currentPage().locator('#late-page-stack').filter({ hasText: /pages\/b\/index/ })
				await report.waitFor()
				assert.ok(await currentPage().getByText('Tab B', { exact: true }).isVisible())
				assert.deepEqual(JSON.parse(await report.textContent()), ['pages/b/index'])

				await page.locator('.dimina-tabbar-item[data-path="pages/a/index"]').click()
				await currentPage().getByText('Tab A', { exact: true }).waitFor()
				await currentPage().getByText('Visits: 1', { exact: true }).waitFor()
				assert.ok(await currentPage().getByText('Loads: 2', { exact: true }).isVisible())
			}
			finally {
				release.resolve()
			}
		})
	})
}
