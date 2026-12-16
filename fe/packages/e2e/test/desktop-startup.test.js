import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { withMiniProgram } from '@dimina/e2e'

const desktop = {
	desktop: true,
	projectRoot: fileURLToPath(new URL('./fixtures/startup/', import.meta.url)),
	browserLaunchOptions: { executablePath: process.env.DIMINA_CHROME_PATH },
}

test('opens a page that destructures wx.worklet without using it', async () => {
	await withMiniProgram(desktop, async ({ currentPage }) => {
		await currentPage().getByText('undefined', { exact: true }).waitFor()
	})
})

test('returns the failing module and exception to the desktop host on startup', async () => {
	await assert.rejects(
		withMiniProgram({ ...desktop, pagePath: 'pages/broken' }, () => assert.fail('unexpected startup success')),
		/pages\/broken.*utils\/startup.*TypeError: bad option/,
	)
})
