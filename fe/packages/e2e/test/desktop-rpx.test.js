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
		const classStyles = className => getComputedStyle(document.querySelector(`.${className}`))
		const sheet = styles('stylesheet')
		const slides = classStyles('dd-swiper-slides')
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
			inputPlaceholderSize: classStyles('dd-input-placeholder').fontSize,
			textareaPlaceholderSize: classStyles('dd-textarea-placeholder').fontSize,
			swiperMargins: [slides.left, slides.right],
			calcWidth: styles('calc').width,
			pageRadius: classStyles('dd-page').borderTopLeftRadius,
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
			inputPlaceholderSize: '15px',
			textareaPlaceholderSize: '11px',
			swiperMargins: ['11px', '13px'],
			calcWidth: '269px',
			pageRadius: '13px',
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
		assert.equal(resized.inputPlaceholderSize, '18px')
		assert.equal(resized.textareaPlaceholderSize, '13px')
		assert.deepEqual(resized.swiperMargins, ['13px', '16px'])
		assert.equal(resized.calcWidth, '267px')
		assert.equal(resized.pageRadius, '16px')
		assert.equal(resized.rootFontSize, '16px')
	})
})

test('restores a WXS shorthand after the bound inline override is removed', async () => {
	await withResizableMiniProgram(async ({ page, currentPage }) => {
		const frame = currentPage()
		const probe = frame.locator('#wxs-probe')
		const readMargins = () => probe.evaluate((element) => {
			const style = getComputedStyle(element)
			return [style.marginTop, style.marginRight, style.marginBottom, style.marginLeft]
		})

		await frame.getByRole('button', { name: 'Set WXS margin' }).click()
		const allMargins = ['13px', '13px', '13px', '13px']
		assert.deepEqual(await readMargins(), allMargins)
		await frame.getByRole('button', { name: 'Override left margin' }).click()
		await frame.locator('#wxs-step').filter({ hasText: /^override$/ }).waitFor()
		assert.deepEqual(await readMargins(), ['13px', '13px', '13px', '20px'])
		await frame.getByRole('button', { name: 'Clear left margin' }).click()
		await frame.locator('#wxs-step').filter({ hasText: /^clear$/ }).waitFor()
		assert.deepEqual(await readMargins(), allMargins)
		assert.equal(await probe.evaluate(element => getComputedStyle(element).width), '20px')

		await page.setViewportSize({ width: 500, height: 900 })
		await frame.locator('#window-width').filter({ hasText: /^500$/ }).waitFor()
		assert.deepEqual(await readMargins(), ['16px', '16px', '16px', '16px'])

		await frame.getByRole('button', { name: 'Set WXS left margin' }).click()
		assert.deepEqual(await readMargins(), ['16px', '16px', '16px', '20px'])
		await page.setViewportSize({ width: 414, height: 736 })
		await frame.locator('#window-width').filter({ hasText: /^414$/ }).waitFor()
		assert.deepEqual(await readMargins(), ['13px', '13px', '13px', '20px'])
	})
})

test('applies distinct WXS dimension values without retaining them on the root', async () => {
	await withMiniProgram(desktopOptions, async ({ currentPage }) => {
		const frame = currentPage()
		const readValue = () => frame.locator('#wxs-value').evaluate(element => ({
			width: getComputedStyle(element).width,
			rootValues: Array.from(document.documentElement.style).filter(name => name.startsWith('--dimina-rpx-value-')).length,
		}))

		const initial = await readValue()
		await frame.getByRole('button', { name: 'Apply WXS widths' }).click()
		assert.deepEqual(await readValue(), { width: '90px', rootValues: initial.rootValues })
	})
})

test('preserves WXS shorthand margins with CSS variables on resize', async () => {
	await withResizableMiniProgram(async ({ page, currentPage }) => {
		const frame = currentPage()
		const readStyles = () => frame.locator('#wxs-variable-string').evaluate((element) => {
			const stringStyle = getComputedStyle(element)
			const objectStyle = getComputedStyle(document.getElementById('wxs-variable-object'))
			return {
				stringMargin: stringStyle.marginTop,
				stringWidth: stringStyle.width,
				objectMargin: objectStyle.marginTop,
				objectLeft: objectStyle.marginLeft,
			}
		})

		await frame.getByRole('button', { name: 'Set variable margins' }).click()
		const initial = { stringMargin: '7px', stringWidth: '13px', objectMargin: '12px', objectLeft: '12px' }
		assert.deepEqual(await readStyles(), initial)
		await frame.getByRole('button', { name: 'Override left margin' }).click()
		await frame.locator('#wxs-step').filter({ hasText: /^override$/ }).waitFor()
		assert.deepEqual(await readStyles(), { ...initial, objectLeft: '20px' })
		await page.setViewportSize({ width: 500, height: 900 })
		await frame.locator('#window-width').filter({ hasText: /^500$/ }).waitFor()
		const resized = { stringMargin: '7px', stringWidth: '16px', objectMargin: '13px', objectLeft: '20px' }
		assert.deepEqual(await readStyles(), resized)

		await frame.getByRole('button', { name: 'Clear left margin' }).click()
		await frame.locator('#wxs-step').filter({ hasText: /^clear$/ }).waitFor()
		assert.deepEqual(await readStyles(), { ...resized, objectLeft: '13px' })

		await frame.getByRole('button', { name: 'Set variable left margin' }).click()
		await page.setViewportSize({ width: 414, height: 736 })
		await frame.locator('#window-width').filter({ hasText: /^414$/ }).waitFor()
		assert.deepEqual(await readStyles(), { ...initial, objectLeft: '20px' })
	})
})

test('preserves logical and physical inline margin cascade on resize', async () => {
	await withResizableMiniProgram(async ({ page, currentPage }) => {
		const frame = currentPage()
		const readMargins = () => frame.locator('#wxs-logical-later').evaluate((element) => {
			const marginLeft = id => getComputedStyle(document.getElementById(id)).marginLeft
			return {
				laterLogical: getComputedStyle(element).marginLeft,
				laterPhysical: marginLeft('wxs-logical-first'),
				importantPhysical: marginLeft('wxs-logical-important'),
			}
		})

		await frame.getByRole('button', { name: 'Set early logical margin' }).click()
		assert.deepEqual(await readMargins(), { laterLogical: '11px', laterPhysical: '16px', importantPhysical: '11px' })
		await frame.getByRole('button', { name: 'Set later physical margin' }).click()
		await frame.locator('#wxs-step').filter({ hasText: /^physical$/ }).waitFor()
		await frame.getByRole('button', { name: 'Set later logical margins' }).click()
		assert.deepEqual(await readMargins(), { laterLogical: '16px', laterPhysical: '11px', importantPhysical: '11px' })
		await page.setViewportSize({ width: 500, height: 900 })
		await frame.locator('#window-width').filter({ hasText: /^500$/ }).waitFor()
		assert.deepEqual(await readMargins(), { laterLogical: '20px', laterPhysical: '13px', importantPhysical: '13px' })
	})
})
