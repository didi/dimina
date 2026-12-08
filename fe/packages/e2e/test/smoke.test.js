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
