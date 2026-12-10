import assert from 'node:assert/strict'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { withMiniProgram } from '@dimina/e2e'

const projectRoot = fileURLToPath(new URL('./fixtures/desktop-rpx/', import.meta.url))
const desktopOptions = {
	desktop: true,
	projectRoot,
	browserLaunchOptions: { executablePath: process.env.DIMINA_CHROME_PATH },
	contextOptions: { viewport: { width: 414, height: 736 } },
}

async function withResizableMiniProgram(run) {
	const root = await mkdtemp(join(tmpdir(), 'dimina-rpx-fixture-'))
	try {
		await cp(projectRoot, root, { recursive: true })
		const appPath = join(root, 'app.json')
		const app = JSON.parse(await readFile(appPath, 'utf8'))
		await writeFile(appPath, JSON.stringify({ ...app, resizable: true }))
		await withMiniProgram({ ...desktopOptions, projectRoot: root }, run)
	}
	finally {
		await rm(root, { recursive: true, force: true })
	}
}

function inspectStyles(frame) {
	return frame.locator('#inherited-text').evaluate((text) => {
		const styles = id => getComputedStyle(document.getElementById(id))
		const sheet = styles('stylesheet')
		return {
			windowWidth: window.innerWidth,
			fontSize: getComputedStyle(text).fontSize,
			textHeight: text.getBoundingClientRect().height,
			integerTextHeight: document.getElementById('integer-text').getBoundingClientRect().height,
			sheetWidth: sheet.width,
			negativeMargin: sheet.marginLeft,
			minimumPadding: sheet.paddingLeft,
			zeroPadding: sheet.paddingRight,
			staticWidth: styles('static-inline').width,
			dynamicWidth: styles('dynamic-inline').width,
			iconSize: styles('sized-icon').fontSize,
			calcWidth: styles('calc').width,
			rootFontSize: getComputedStyle(document.documentElement).fontSize,
			literal: getComputedStyle(document.getElementById('literal'), '::before').content,
		}
	})
}

test('converts rpx to px by default in a fixed desktop mini program', async () => {
	await withMiniProgram(desktopOptions, async ({ page, currentPage }) => {
		const initial = await inspectStyles(currentPage())
		assert.deepEqual(initial, {
			windowWidth: 414,
			fontSize: '15px',
			textHeight: 48,
			integerTextHeight: 48,
			sheetWidth: '138px',
			negativeMargin: '-8px',
			minimumPadding: '1px',
			zeroPadding: '0px',
			staticWidth: '11px',
			dynamicWidth: '13px',
			iconSize: '15px',
			calcWidth: '269px',
			rootFontSize: '13px',
			literal: '"1rpx"',
		})

		await currentPage().getByRole('button', { name: 'Update style' }).click()
		await currentPage().getByText('Updated style', { exact: true }).waitFor()
		const updated = { ...initial, dynamicWidth: '8px' }
		assert.deepEqual(await inspectStyles(currentPage()), updated)

		await page.setViewportSize({ width: 500, height: 900 })
		await page.waitForFunction(() => Math.abs(document.getElementById('root').getBoundingClientRect().width - 500) < 0.05)
		assert.deepEqual(await inspectStyles(currentPage()), updated)
	})
})

test('updates rpx styles when a resizable desktop mini program grows', async () => {
	await withResizableMiniProgram(async ({ page, currentPage }) => {
		const initial = await inspectStyles(currentPage())
		assert.equal(initial.windowWidth, 414)
		assert.equal(initial.fontSize, '15px')
		assert.equal(initial.sheetWidth, '138px')

		await page.setViewportSize({ width: 500, height: 900 })
		await currentPage().locator('#window-width').filter({ hasText: /^500$/ }).waitFor()
		const resized = await inspectStyles(currentPage())
		assert.equal(resized.windowWidth, 500)
		assert.equal(resized.fontSize, '18px')
		assert.equal(resized.sheetWidth, '166px')
		assert.equal(resized.negativeMargin, '-10px')
		assert.equal(resized.minimumPadding, '1px')
		assert.equal(resized.staticWidth, '13px')
		assert.equal(resized.dynamicWidth, '16px')
		assert.equal(resized.iconSize, '18px')
		assert.equal(resized.calcWidth, '267px')
		assert.equal(resized.rootFontSize, '16px')
	})
})
