import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { withMiniProgram } from '@dimina/e2e'

const projectRoot = fileURLToPath(new URL('./fixtures/smoke/', import.meta.url))

test('custom event cancellation and memory warnings drop replies queued before the worker resubscribes', async () => {
	await withMiniProgram({
		projectRoot,
		browserLaunchOptions: { executablePath: process.env.DIMINA_CHROME_PATH },
		preparePage: page => page.addInitScript(() => {
			const active = new Set()
			let count = 0
			window.testApis = {
				onCustomChanged({ success }) {
					active.add(success)
					this.createCallbackFunction(success)({ sequence: ++count })
				},
				offCustomChanged(params) {
					if (params !== undefined) active.delete(params.success)
					else {
						active.clear()
						count = 0
					}
				},
				getActiveListeners({ success }) {
					this.createCallbackFunction(success)({ size: active.size })
				},
			}
			window.testApis.onMemoryWarning = window.testApis.onCustomChanged
			window.testApis.offMemoryWarning = window.testApis.offCustomChanged
		}),
	}, async ({ page }) => {
		for (const event of ['CustomChanged', 'MemoryWarning']) {
			const result = await page.workers()[0].evaluate(async (name) => {
				const received = []
				const listener = value => received.push(value.sequence)
				const on = wx[`on${name}`], off = wx[`off${name}`]
				on(listener)
				off(listener)
				on(listener)
				// This reply is queued after both subscription messages.
				const active = await wx.getActiveListeners()
				off()
				const cleared = await wx.getActiveListeners()
				return { received, active: active.size, cleared: cleared.size }
			}, event)
			assert.deepEqual(result, { received: [2], active: 1, cleared: 0 }, event)
		}
	})
})

test('extOffBridge stops the host subscription from inside a callback and allows subscribing again', async () => {
	await withMiniProgram({
		projectRoot,
		browserLaunchOptions: { executablePath: process.env.DIMINA_CHROME_PATH },
		preparePage: page => page.addInitScript(() => {
			let listener
			let cancelled = 0
			window.testExtModules = {
				UserModule({ event, data, success }) {
					if (event === 'onStatusChange') {
						listener = success
						return () => {
							listener = undefined
							cancelled++
						}
					}
					listener?.({ status: data.status })
					success({ cancelled })
				},
			}
		}),
	}, async ({ page }) => {
		const result = await page.workers()[0].evaluate(async () => {
			const received = []
			const key = { module: 'UserModule', event: 'onStatusChange' }
			const subscribe = () => wx.extOnBridge({
				...key,
				callBack({ status }) {
					received.push(status)
					wx.extOffBridge(key)
				},
			})
			// The host sends the event before acknowledging the one-shot call.
			const emit = status => wx.extBridge({ module: key.module, event: 'emit', data: { status, isSustain: false } })
			subscribe()
			await emit(1)
			const first = await emit(2)
			subscribe()
			await emit(3)
			const second = await emit(4)
			return { received, cancellations: [first.cancelled, second.cancelled] }
		})
		assert.deepEqual(result, { received: [1, 3], cancellations: [1, 2] })
	})
})

test('a strict uni-app style entry renders and dispatches events through its registration helper (#59)', async () => {
	await withMiniProgram({
		projectRoot,
		pagePath: 'pages/uni-app/index',
		browserLaunchOptions: { executablePath: process.env.DIMINA_CHROME_PATH },
	}, async ({ currentPage }) => {
		const button = currentPage().locator('#uni-button')
		await button.filter({ hasText: 'Count 0' }).click()
		await button.filter({ hasText: 'Count 1' }).waitFor()
	})
})

test('picker defaults survive a form submit and change only on confirmation (#47)', async () => {
	await withMiniProgram({
		projectRoot,
		pagePath: 'pages/forms/index',
		browserLaunchOptions: { executablePath: process.env.DIMINA_CHROME_PATH },
		contextOptions: { timezoneId: 'Asia/Shanghai' },
		preparePage: page => page.clock.setFixedTime(new Date('2024-02-28T16:35:00Z')),
	}, async ({ currentPage }) => {
		const frame = currentPage()
		const submit = async marker => {
			await frame.locator('#submit').click()
			const values = frame.locator('#values').filter({ hasText: marker })
			return JSON.parse(await values.textContent())
		}
		const initial = { single: 0, multi: [], time: '', date: '2024-02-29', region: [] }
		assert.deepEqual(await submit('2024-02-29'), initial)
		const selected = frame.locator('.dd-picker-column-item-selected')
		await frame.locator('#default-time').click()
		await selected.nth(1).waitFor()
		assert.deepEqual(await selected.allTextContents(), ['00', '00'])
		await frame.locator('.dd-picker-cancel').click()
		await frame.locator('#default-region').click()
		await selected.nth(2).waitFor()
		const region = ['北京市', '北京市', '东城区']
		assert.deepEqual(await selected.allTextContents(), region)
		await frame.locator('.dd-picker-confirm').click()
		assert.deepEqual(await submit('东城区'), { ...initial, region })
	})
})

test('region picker loads offline data on demand and slider accepts numeric WXML strings (#47, #58)', async () => {
	const requests = []
	await withMiniProgram({
		projectRoot,
		pagePath: 'pages/forms/index',
		browserLaunchOptions: { executablePath: process.env.DIMINA_CHROME_PATH },
		preparePage(page) {
			page.on('request', request => {
				const match = request.url().match(/\/region-(data|streets)-/)
				if (match) requests.push(match[1])
			})
		},
	}, async ({ currentPage }) => {
		const frame = currentPage()
		const track = frame.locator('.dd-slider-tap-area')
		const { width, height } = await track.boundingBox()
		await track.click({ position: { x: width * 0.8, y: height / 2 } })
		await frame.locator('#duration').filter({ hasText: 'number 1700' }).waitFor()
		assert.deepEqual(requests, [])
		await frame.locator('#region').click()
		const selected = frame.locator('.dd-picker-column-item-selected')
		await selected.nth(2).waitFor()
		assert.deepEqual(await selected.allTextContents(), ['广东省', '广州市', '海珠区'])
		assert.deepEqual(requests, ['data'])
		await frame.locator('.dd-picker-confirm').click()
		await frame.locator('#result').filter({ hasText: '广东省/广州市/海珠区 440000/440100/440105' }).waitFor()
		await frame.locator('#street').click()
		await selected.nth(3).waitFor()
		assert.equal(await selected.nth(3).textContent(), '全部')
		assert.deepEqual(requests, ['data', 'streets'])
		await frame.locator('.dd-picker-cancel').click()
		await frame.locator('.dd-picker-overlay').waitFor({ state: 'detached' })
	})
})

test('movable-view follows fast mouse moves outside its bounds until release (#456)', async () => {
	await withMiniProgram({
		projectRoot,
		pagePath: 'pages/drag/index',
		browserLaunchOptions: { executablePath: process.env.DIMINA_CHROME_PATH },
	}, async ({ page, currentPage }) => {
		const box = currentPage().locator('.dd-movable-view-content').first()
		const { x, y } = await box.boundingBox()
		const offset = async () => {
			const rect = await box.boundingBox()
			return [rect.x - x, rect.y - y]
		}
		await page.mouse.move(x + 25, y + 25)
		await page.mouse.down()
		await page.mouse.move(x + 28, y + 28)
		await page.mouse.up()
		assert.deepEqual(await offset(), [0, 0])
		await page.mouse.move(x + 25, y + 25)
		await page.mouse.down()
		await page.mouse.move(x + 125, y + 125, { steps: 4 })
		await page.mouse.up()
		assert.deepEqual(await offset(), [100, 100])
		await page.mouse.move(x + 145, y + 145)
		assert.deepEqual(await offset(), [100, 100])
	})
})

test('swiper keeps a mouse drag that leaves the wrapper in one step (#456)', async () => {
	await withMiniProgram({
		projectRoot,
		pagePath: 'pages/drag/index',
		browserLaunchOptions: { executablePath: process.env.DIMINA_CHROME_PATH },
	}, async ({ page, currentPage }) => {
		const frame = currentPage()
		const { x } = await frame.locator('.dd-swiper-wrapper').boundingBox()
		const child = frame.locator('.dd-swiper-wrapper .dd-movable-view-content')
		const childTop = (await child.boundingBox()).y
		await page.mouse.move(x + 25, childTop + 25)
		await page.mouse.down()
		await page.mouse.move(x - 75, childTop + 45)
		await page.mouse.up()
		assert.equal((await child.boundingBox()).y, childTop)
		assert.equal(await frame.locator('.dd-swiper-slide-frame').evaluate(el => el.style.transform), 'translateX(-100%)')
		await frame.locator('#current').filter({ hasText: 'slide 1' }).waitFor()
	})
})

test('root-portal inherits page typography and keeps app.wxss styles when toggled (#455)', async () => {
	await withMiniProgram({
		projectRoot,
		pagePath: 'pages/portal/index',
		browserLaunchOptions: { executablePath: process.env.DIMINA_CHROME_PATH },
	}, async ({ currentPage }) => {
		const frame = currentPage()
		const dialog = frame.locator('.portal-dialog')
		const styles = () => dialog.evaluate((el) => {
			const { fontSize, color, padding, backgroundColor } = getComputedStyle(el)
			return [!!el.closest('#origin'), fontSize, color, padding, backgroundColor]
		})
		const portaled = [false, '22px', 'rgb(18, 52, 86)', '20px', 'rgb(255, 255, 255)']
		assert.deepEqual(await styles(), portaled)
		const original = await dialog.elementHandle()
		assert.equal(await dialog.evaluate(el => el.closest('.portal-shell')?.getBoundingClientRect().left), 0)
		await frame.locator('#toggle').click()
		await frame.locator('#origin .portal-dialog').waitFor()
		assert.equal(await dialog.evaluate((el, node) => el === node, original), true)
		assert.deepEqual(await styles(), [true, '12px', 'rgb(101, 67, 33)', '20px', 'rgb(255, 255, 255)'])
		await frame.locator('#toggle').click()
		await frame.locator('#origin .portal-dialog').waitFor({ state: 'detached' })
		assert.deepEqual(await styles(), portaled)
		assert.equal(await dialog.evaluate((el, node) => el === node, original), true)
	})
})

test('picker keeps style and dataset on its trigger and opens outside a transformed page', async () => {
	await withMiniProgram({
		projectRoot,
		pagePath: 'pages/portal/index',
		browserLaunchOptions: { executablePath: process.env.DIMINA_CHROME_PATH },
	}, async ({ page, currentPage }) => {
		const frame = currentPage()
		const picker = frame.locator('#time-picker')
		const viewport = page.viewportSize()
		assert.equal(await picker.evaluate(el => el.offsetWidth), Math.floor(viewport.width * 300 / 750))
		await picker.click()
		const overlay = frame.locator('.dd-picker-overlay')
		await overlay.waitFor()
		assert.deepEqual(await overlay.boundingBox(), { x: 0, y: 0, ...viewport })
		await frame.locator('.dd-picker-confirm').click()
		await overlay.waitFor({ state: 'detached' })
		await picker.filter({ hasText: 'Time start 09:30' }).waitFor()
	})
})

test('keyboard-accessory follows the viewport and keeps current bindings after a tap', async () => {
	await withMiniProgram({
		projectRoot,
		pagePath: 'pages/portal/index',
		contextOptions: { hasTouch: true },
		browserLaunchOptions: { executablePath: process.env.DIMINA_CHROME_PATH },
	}, async ({ page, currentPage }) => {
		const frame = currentPage()
		const toolbar = frame.locator('#toolbar')
		const viewport = page.viewportSize()
		for (const [name, height] of [['start', 48], ['end', 64]]) {
			await frame.locator('#field').focus()
			await toolbar.waitFor()
			assert.deepEqual(await toolbar.boundingBox(), { x: 0, y: viewport.height - height, width: viewport.width, height })
			await toolbar.getByText('Apply').tap()
			await frame.locator('#applied').filter({ hasText: name }).waitFor()
		}
		await frame.locator('#field').blur()
		await toolbar.waitFor({ state: 'hidden' })
		await frame.locator('#toggle').click()
		await toolbar.waitFor({ state: 'detached' })
	})
})

test('scroll-into-view measures app.wxss layout before onReady and on later mounts (#453)', async () => {
	await withMiniProgram({
		projectRoot,
		pagePath: 'pages/scroll/index',
		browserLaunchOptions: { executablePath: process.env.DIMINA_CHROME_PATH },
	}, async ({ currentPage }) => {
		const frame = currentPage()
		const ready = frame.locator('#ready-offset').filter({ hasText: /ready: \d+/ })
		assert.equal(await ready.textContent(), 'ready: 150')
		const position = id => frame.locator(id).evaluate(el => [el.clientWidth, el.scrollWidth, el.scrollLeft])
		assert.deepEqual(await position('#initial'), [150, 300, 150])
		const axes = await frame.locator('#positioned').evaluate((el) => {
			const { overflowX, overflowY } = getComputedStyle(el)
			return [overflowX, overflowY, el.scrollLeft, el.scrollTop]
		})
		assert.deepEqual(axes, ['auto', 'auto', 75, 10])

		await frame.locator('#positioned').evaluate(el => { el.scrollLeft = 110 })
		await frame.locator('#toggle').click()
		assert.deepEqual(await position('#inserted'), [150, 300, 140])
		assert.deepEqual(await frame.locator('#positioned').evaluate(el => [el.scrollLeft, el.scrollTop]), [110, 25])
		await frame.locator('#toggle').click()
		await frame.locator('#inserted').waitFor({ state: 'detached' })
		await frame.locator('#toggle').click()
		assert.deepEqual(await position('#inserted'), [150, 300, 140])
	})
})

test('scroll-view only passes flex layout to children when enable-flex is set (#453)', async () => {
	await withMiniProgram({
		projectRoot,
		pagePath: 'pages/scroll/index',
		browserLaunchOptions: { executablePath: process.env.DIMINA_CHROME_PATH },
	}, async ({ currentPage }) => {
		const frame = currentPage()
		const column = frame.locator('#column')
		const layout = await column.evaluate(el => ({
			display: getComputedStyle(el).display,
			heights: [...el.querySelectorAll('.item')].map(item => item.offsetHeight),
			firstTop: el.querySelector('.item').getBoundingClientRect().top - el.getBoundingClientRect().top,
			scrollHeight: el.scrollHeight,
			clientHeight: el.clientHeight,
		}))
		assert.deepEqual(layout, { display: 'flex', heights: [150, 150, 150], firstTop: 0, scrollHeight: 450, clientHeight: 150 })
		assert.equal(await column.getAttribute('type'), null)

		const tileOffsets = id => frame.locator(id).evaluate(el => [...el.querySelectorAll('.tile')].map(tile => (
			tile.getBoundingClientRect().left - el.getBoundingClientRect().left
		)))
		assert.deepEqual(await tileOffsets('#row'), [0, 0])
		assert.deepEqual(await tileOffsets('#block'), [0, 0])
		await frame.locator('#toggle').click()
		await frame.getByText('300/450', { exact: true }).waitFor()
		assert.equal(await column.getAttribute('type'), null)
		assert.deepEqual(await tileOffsets('#row'), [0, 100])
		assert.equal(await frame.locator('#row .tile').first().evaluate(el => el.offsetHeight), 80)
		const horizontal = await frame.locator('#row').evaluate((el) => {
			el.scrollLeft = el.scrollWidth
			return [el.scrollWidth, el.scrollLeft]
		})
		assert.deepEqual(horizontal, [200, 50])
		await frame.locator('#toggle').click()
		await frame.getByText('Enable flex', { exact: true }).waitFor()
		assert.deepEqual(await tileOffsets('#row'), [0, 0])

		const sticky = await frame.locator('#sticky').evaluate((el) => {
			el.scrollTop = 90
			return [el.scrollTop, el.querySelector('#header').getBoundingClientRect().top - el.getBoundingClientRect().top]
		})
		assert.deepEqual(sticky, [90, 0])
	})
})

test('WXSS keeps tag resets below built-in and authored classes across app and page styles (#452)', async () => {
	await withMiniProgram({
		projectRoot,
		browserLaunchOptions: { executablePath: process.env.DIMINA_CHROME_PATH },
	}, async ({ currentPage }) => {
		const frame = currentPage()
		const button = await frame.locator('.counter .dd-button').first().evaluate((element) => {
			const { display, fontSize, lineHeight, flexDirection } = getComputedStyle(element)
			return { display, fontSize, lineHeight: Number.parseFloat(lineHeight), flexDirection, height: element.offsetHeight }
		})
		assert.equal(button.display, 'block')
		assert.equal(button.fontSize, '18px')
		assert.ok(Math.abs(button.lineHeight - 46) < 0.01)
		assert.equal(button.height, 46)
		assert.equal(button.flexDirection, 'column')
		const styles = await frame.locator('.counter').evaluate((element) => {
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
		// Chromium can make the next touch sequence non-cancelable during a native
		// fling. Exercise the gestures that need preventDefault before free panning.
		for (const id of ['second', 'caught', 'plain']) {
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
