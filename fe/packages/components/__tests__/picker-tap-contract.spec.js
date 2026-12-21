/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, provide, reactive } from 'vue'
import Picker from '../src/component/picker/Picker.vue'

let app, host, portal

function fire(target, type, props = {}) {
	const event = new Event(type, { bubbles: true, cancelable: true })
	Object.assign(event, props)
	target.dispatchEvent(event)
	return event
}

async function flush() {
	await Promise.resolve()
	await nextTick()
}

async function touch(target, { moved = false, cancelled = false } = {}) {
	const point = { identifier: 1, clientX: 30, clientY: 40, pageX: 30, pageY: 40 }
	fire(target, 'touchstart', { touches: [point], changedTouches: [point] })
	if (moved) {
		point.clientY = point.pageY = 80
		fire(target, 'touchmove', { touches: [point], changedTouches: [point] })
	}
	fire(target, cancelled ? 'touchcancel' : 'touchend', { touches: [], changedTouches: [point] })
	await flush()
}

async function mouse(target) {
	const point = { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 30, clientY: 40, pageX: 30, pageY: 40 }
	fire(target, 'pointerdown', point)
	fire(document, 'pointerup', point)
	await flush()
}

function compatibilityClick(target) {
	for (const type of ['mousedown', 'mouseup', 'click']) fire(target, type, { detail: 1 })
}

function mount(props = {}, registerFormControl) {
	host = document.createElement('div')
	const root = document.createElement('div')
	portal = document.createElement('div')
	host.append(root, portal)
	document.body.append(host)
	app = createApp({
		setup() {
			provide('bridgeId', 'picker-page')
			provide('path', 'index')
			provide('index', { id: 'page-module' })
			provide('dimina-portal', { getTarget: () => portal })
			if (registerFormControl) provide('registerFormControl', registerFormControl)
			return () => h(Picker, {
				range: ['A', 'B', 'C'], bindtap: 'onTap', bindcancel: 'onCancel', bindchange: 'onChange', ...props,
			}, { default: () => h('span', { class: 'trigger' }, '选择') })
		},
	})
	app.mount(root)
	return host.querySelector('.trigger')
}

function sent(method) {
	return window.__message.send.mock.calls.map(([message]) => message.body).filter(body => body.methodName === method)
}

beforeEach(() => {
	window.__message = { send: vi.fn(), invoke: vi.fn(), on: vi.fn(), off: vi.fn() }
})

afterEach(() => {
	app?.unmount()
	document.body.innerHTML = ''
	vi.useRealTimers()
})

describe('picker popup touch boundary', () => {
	for (const selector of ['.dd-picker-overlay', '.dd-picker-cancel', '.dd-picker-confirm']) {
		it(`stays open when the opening touch is followed by a retargeted click on ${selector}`, async () => {
			await touch(mount())
			expect(host.querySelector('.dd-picker-overlay')).not.toBeNull()
			compatibilityClick(host.querySelector(selector))
			await flush()
			expect(host.querySelector('.dd-picker-overlay')).not.toBeNull()
			expect(sent('onTap')).toHaveLength(1)
			expect(sent('onCancel')).toHaveLength(0)
			expect(sent('onChange')).toHaveLength(0)
		})
	}

	for (const [selector, method] of [
		['.dd-picker-overlay', 'onCancel'], ['.dd-picker-cancel', 'onCancel'], ['.dd-picker-confirm', 'onChange'],
	]) {
		it(`handles a separate tap on ${selector} once, including its following compatibility click`, async () => {
			const trigger = mount()
			await touch(trigger)
			await touch(host.querySelector(selector))
			expect(host.querySelector('.dd-picker-overlay')).toBeNull()
			// The close removed the overlay; the browser can retarget its click to the trigger underneath.
			compatibilityClick(trigger)
			await flush()
			expect(host.querySelector('.dd-picker-overlay')).toBeNull()
			expect(sent(method)).toHaveLength(1)
			expect(sent('onTap')).toHaveLength(1)
		})
	}

	it('keeps a column drag and taps inside the panel from cancelling the picker', async () => {
		await touch(mount())
		await touch(host.querySelector('.dd-picker-column-content'), { moved: true })
		await touch(host.querySelector('.dd-picker-title'))
		expect(host.querySelector('.dd-picker-overlay')).not.toBeNull()
		expect(sent('onCancel')).toHaveLength(0)
		expect(sent('onChange')).toHaveLength(0)
	})

	it('keeps dragged and cancelled gestures from opening or dismissing the picker', async () => {
		const trigger = mount()
		await touch(trigger, { moved: true })
		await touch(trigger, { cancelled: true })
		expect(host.querySelector('.dd-picker-overlay')).toBeNull()
		await touch(trigger)
		await touch(host.querySelector('.dd-picker-overlay'), { moved: true })
		await touch(host.querySelector('.dd-picker-cancel'), { cancelled: true })
		expect(host.querySelector('.dd-picker-overlay')).not.toBeNull()
		expect(sent('onCancel')).toHaveLength(0)
	})

	it('opens with a mouse and ignores the retargeted opening click', async () => {
		await mouse(mount())
		compatibilityClick(host.querySelector('.dd-picker-overlay'))
		await flush()
		expect(host.querySelector('.dd-picker-overlay')).not.toBeNull()
		await mouse(host.querySelector('.dd-picker-cancel'))
		expect(sent('onCancel')).toHaveLength(1)
		expect(host.querySelector('.dd-picker-overlay')).toBeNull()
	})

	it('supports programmatic or accessibility clicks without a pointer sequence', async () => {
		mount().click()
		await flush()
		host.querySelector('.dd-picker-confirm').click()
		await flush()
		expect(sent('onChange')).toHaveLength(1)
		expect(sent('onChange')[0].event.detail.value).toBe('0')
		expect(host.querySelector('.dd-picker-overlay')).toBeNull()
	})

	for (const mode of ['selector', 'multiSelector', 'time', 'date']) {
		it(`opens ${mode} on the first short tap`, async () => {
			const range = mode === 'multiSelector' ? [['A', 'B'], ['C', 'D']] : ['A', 'B']
			await touch(mount({ mode, range }))
			expect(host.querySelector('.dd-picker-overlay')).not.toBeNull()
		})
	}

	it('does not open a disabled picker', async () => {
		await touch(mount({ disabled: true }))
		expect(host.querySelector('.dd-picker-overlay')).toBeNull()
		expect(sent('onChange')).toHaveLength(0)
	})

	it('detaches old popup actions after closing and unmounting', async () => {
		const trigger = mount()
		for (let count = 0; count < 3; count++) {
			await touch(trigger)
			const confirm = host.querySelector('.dd-picker-confirm')
			await touch(confirm)
			await touch(confirm)
			expect(sent('onChange')).toHaveLength(count + 1)
		}
		await touch(trigger)
		const confirm = host.querySelector('.dd-picker-confirm')
		expect(portal.contains(confirm)).toBe(true)
		app.unmount()
		app = null
		expect(portal.childNodes).toHaveLength(0)
		await touch(confirm)
		expect(sent('onChange')).toHaveLength(3)
	})
})

function options(index) {
	const column = host.querySelectorAll('.dd-picker-column')[index]
	return Array.from(column.querySelectorAll('.dd-picker-column-item'), el => el.textContent)
}

function selected(separator = '-') {
	return Array.from(host.querySelectorAll('.dd-picker-column-item-selected'), el => el.textContent).join(separator)
}

async function drag(index, rows) {
	const column = host.querySelectorAll('.dd-picker-column-content')[index]
	fire(column, 'touchstart', { touches: [{ clientY: 100 }] })
	fire(column, 'touchmove', { touches: [{ clientY: 100 - rows * 44 }] })
	fire(column, 'touchend', { touches: [] })
	await flush()
}

async function confirm(expected) {
	await touch(host.querySelector('.dd-picker-confirm'))
	expect(sent('onChange').map(body => body.event.detail.value)).toEqual([expected])
}

describe('picker defaults without a value', () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'] })
		vi.setSystemTime(new Date(2024, 1, 29, 16, 35))
	})

	it.each([
		[{}, 0, 'A', '0'],
		[{ mode: 'multiSelector', range: [['A', 'B'], ['C', 'D']] }, [], 'A-C', [0, 0]],
		[{ mode: 'time' }, '', '00-00', '00:00'],
		[{ mode: 'time', start: '09:15' }, '', '09-15', '09:15'],
		[{ mode: 'date' }, '2024-02-29', '2024-02-29', '2024-02-29'],
		[{ mode: 'date', fields: 'month' }, '2024-02', '2024-02', '2024-02'],
		[{ mode: 'date', end: '2024-02-10' }, '2024-02-10', '2024-02-10', '2024-02-10'],
		[{ mode: 'region' }, [], '北京市-北京市-东城区', ['北京市', '北京市', '东城区']],
		[{ mode: 'region', customItem: '全部' }, [], '全部-全部-全部', ['全部', '全部', '全部']],
	])('separates the initial form value from the first visible options for %o', async (props, initial, visible, confirmed) => {
		let control
		const trigger = mount(props, field => { control = field })
		expect(control.getValue()).toEqual(initial)
		await touch(trigger)
		await vi.dynamicImportSettled()
		expect(selected()).toBe(visible)
		await touch(host.querySelector('.dd-picker-cancel'))
		expect(control.getValue()).toEqual(initial)
		await touch(trigger)
		await confirm(confirmed)
	})

	it('uses the new mode default after changing mode or removing an explicit value', async () => {
		const props = reactive({ mode: 'selector' })
		let control
		mount(props, field => { control = field })
		for (const [mode, expected] of [['selector', 0], ['region', []], ['date', '2024-02-29'], ['time', ''], ['multiSelector', []]]) {
			props.mode = mode
			await flush()
			expect(control.getValue()).toEqual(expected)
		}
		Object.assign(props, { mode: 'date', value: '2020-01-01' })
		await flush()
		expect(control.getValue()).toBe('2020-01-01')
		delete props.value
		await flush()
		expect(control.getValue()).toBe('2024-02-29')
	})

	it('positions a reset date at today without committing it to the form', async () => {
		let control
		const trigger = mount({ mode: 'date', value: '2022-03-15' }, field => { control = field })
		control.reset()
		await touch(trigger)
		expect(control.getValue()).toBe('')
		expect(selected()).toBe('2024-02-29')
		await confirm('2024-02-29')
	})
})

describe('picker region columns', () => {
	const guangzhou = ['广东省', '广州市', '海珠区']

	async function open(trigger) {
		await touch(trigger)
		await vi.dynamicImportSettled()
		await flush()
	}

	it.each([false, true])('only reports a data load error for a still-open picker (cancelled: %s)', async cancelled => {
		const { promise, resolve } = Promise.withResolvers()
		vi.doMock('../src/component/picker/region-data.js', async () => {
			await promise
			throw new Error('missing region file')
		})
		try {
			await touch(mount({ mode: 'region', binderror: 'onError' }))
			await touch(host.querySelector('.dd-picker-confirm'))
			expect(host.querySelector('.dd-picker-loading')).not.toBeNull()
			if (cancelled) await touch(host.querySelector('.dd-picker-cancel'))
			resolve()
			await vi.dynamicImportSettled()
			await flush()
			expect(host.querySelector('.dd-picker-overlay')).toBeNull()
			expect(sent('onError')).toHaveLength(cancelled ? 0 : 1)
			expect(sent('onChange')).toHaveLength(0)
		} finally {
			vi.doUnmock('../src/component/picker/region-data.js')
		}
	})

	it('resets descendants on a change, and only commits the confirmed names to the form', async () => {
		let control
		const trigger = mount({ mode: 'region', value: guangzhou, bindcolumnchange: 'onColumn' }, field => { control = field })
		await open(trigger)
		expect(selected()).toBe('广东省-广州市-海珠区')
		await drag(1, 1)
		expect(selected()).toBe('广东省-韶关市-武江区')
		expect(options(2)).not.toContain('海珠区')
		expect(control.getValue()).toEqual(guangzhou)
		await touch(host.querySelector('.dd-picker-cancel'))
		expect(sent('onCancel')).toHaveLength(1)
		expect(sent('onChange')).toHaveLength(0)
		await open(trigger)
		expect(selected()).toBe('广东省-广州市-海珠区')
		await drag(0, -100)
		const beijing = ['北京市', '北京市', '东城区']
		expect(selected()).toBe(beijing.join('-'))
		await confirm(beijing)
		expect(sent('onColumn')).toHaveLength(0)
		expect(sent('onChange')[0].event.detail).toEqual({ value: beijing, code: ['110000', '110100', '110101'], postcode: '' })
		expect(control.getValue()).toEqual(beijing)
		expect(guangzhou).toEqual(['广东省', '广州市', '海珠区'])
		control.reset()
		expect(control.getValue()).toBe('')
	})

	it('respects custom items and clears codes below the selected level', async () => {
		await open(mount({ mode: 'region', customItem: '全部', value: guangzhou }))
		expect([0, 1, 2].map(i => options(i)[0])).toEqual(['全部', '全部', '全部'])
		await drag(1, -1)
		expect(options(2)).toEqual(['全部'])
		await confirm(['广东省', '全部', '全部'])
		expect(sent('onChange')[0].event.detail).toMatchObject({ code: ['440000', '', ''], postcode: '' })
	})

	it('tracks external levels and values, including the fourth street column', async () => {
		const props = reactive({ mode: 'region', level: 'province', value: guangzhou })
		await open(mount(props))
		expect(selected()).toBe('广东省')
		props.level = 'city'
		props.value = ['浙江省', '杭州市']
		await flush()
		expect(selected()).toBe('浙江省-杭州市')
		props.level = 'sub-district'
		props.value = [...guangzhou, '赤岗街道']
		await flush()
		await vi.dynamicImportSettled()
		expect(selected()).toBe('广东省-广州市-海珠区-赤岗街道')
		await drag(3, 1)
		await confirm([...guangzhou, '新港街道'])
		expect(sent('onChange')[0].event.detail).toMatchObject({ code: ['440000', '440100', '440105', '440105002'], postcode: '' })
	})

	it.each([
		[['新疆维吾尔自治区', '自治区直辖县级行政区划', '石河子市', '北泉镇'], ['650000', '659000', '659001', '659001100']],
		[['湖北省', '省直辖县级行政区划', '仙桃市'], ['420000', '429000', '429004']],
	])('uses the direct administration group for %j without repeating the province', async (value, code) => {
		await open(mount({ mode: 'region', level: value.length === 4 ? 'sub-district' : 'region', value }))
		expect(selected()).toBe(value.join('-'))
		await confirm(value)
		expect(sent('onChange')[0].event.detail).toEqual({ value, code, postcode: '' })
	})

	it.each([
		[['广东省', '东莞市'], ['440000', '441900']],
		[['香港特别行政区', '中西区'], ['810000', '810001']],
		[['台湾省'], ['710000']],
	])('stops at the available depth for %j', async (value, code) => {
		await open(mount({ mode: 'region', level: 'sub-district', customItem: '全部', value: [...value, '不存在'] }))
		expect(selected()).toBe(value.join('-'))
		await confirm(value)
		expect(sent('onChange')[0].event.detail).toEqual({ value, code, postcode: '' })
	})
})

describe('picker date columns', () => {
	it.each([
		['2023-01-31', '2023-02-28'],
		['2024-01-31', '2024-02-29'],
		['2024-03-31', '2024-04-30'],
	])('limits the day when scrolling from %s to the next month', async (value, expected) => {
		await touch(mount({ mode: 'date', value, start: '2023-01-01', end: '2024-12-31' }))
		await drag(1, 1)
		const days = options(2)
		await confirm(expected)
		expect(days.at(-1)).toBe(expected.slice(-2))
	})

	it('updates the month and day limits when scrolling between boundary years', async () => {
		await touch(mount({ mode: 'date', value: '2024-02-29', start: '2023-11-15', end: '2025-02-12' }))
		await drag(0, -1)
		expect(options(1)).toEqual(['11', '12'])
		expect(options(2)[0]).toBe('15')
		expect(selected()).toBe('2023-11-15')
		await drag(0, 1)
		expect(options(1)).toHaveLength(12)
		expect(options(2)).toHaveLength(30)
		await drag(0, 1)
		expect(options(1)).toEqual(['01', '02'])
		expect(options(2).at(-1)).toBe('12')
		expect(selected()).toBe('2025-02-12')
		await confirm('2025-02-12')
	})

	it('keeps inclusive day limits in one month and discards cancelled changes', async () => {
		const trigger = mount({ mode: 'date', value: '2024-04-30', start: '2024-05-08', end: '2024-05-10' })
		await touch(trigger)
		expect(options(1)).toEqual(['05'])
		expect(options(2)).toEqual(['08', '09', '10'])
		expect(selected()).toBe('2024-05-08')
		await drag(2, 3)
		expect(selected()).toBe('2024-05-10')
		await touch(host.querySelector('.dd-picker-cancel'))
		await touch(trigger)
		await confirm('2024-05-08')
	})

	it('applies day limits only in the matching boundary months', async () => {
		await touch(mount({ mode: 'date', value: '2024-03-15', start: '2024-03-15', end: '2024-05-10' }))
		await drag(1, 1)
		expect(selected()).toBe('2024-04-15')
		expect(options(2)).toHaveLength(30)
		await drag(1, 1)
		expect(options(2)).toHaveLength(10)
		await confirm('2024-05-10')
	})

	it.each([
		['start', '2050-08-15', '2050-08-20'],
		['end', '2000-02-29', '2000-02-20'],
	])('keeps valid dates in a lone %s year outside the default range', async (bound, limit, value) => {
		vi.useFakeTimers({ toFake: ['Date'] })
		vi.setSystemTime(new Date('2024-01-01T12:00:00Z'))
		await touch(mount({ mode: 'date', value, [bound]: limit }))
		expect(selected()).toBe(value)
		await confirm(value)
	})

	it('revalidates an open picker after value and range updates', async () => {
		const props = reactive({ mode: 'date', value: '2024-02-29', start: '2024-02-01', end: '2025-03-05' })
		await touch(mount(props))
		await drag(0, 1)
		expect(selected()).toBe('2025-02-28')
		props.value = '2024-02-31'
		await flush()
		expect(selected()).toBe('2024-02-29')
		props.start = '2024-03-06'
		props.end = '2024-03-06'
		await flush()
		expect(options(2)).toEqual(['06'])
		await confirm('2024-03-06')
	})

	it('keeps form values valid without confirmation and leaves a reset field empty', async () => {
		const props = reactive({ mode: 'date', name: 'date', value: '2024-02-31', start: '2024-01-01', end: '2024-03-10' })
		let control
		const trigger = mount(props, field => { control = field })
		expect(control.getValue()).toBe('2024-02-29')
		props.end = '2024-02-12'
		await flush()
		expect(control.getValue()).toBe('2024-02-12')
		await touch(trigger)
		await drag(2, -1)
		expect(control.getValue()).toBe('2024-02-12')
		await confirm('2024-02-11')
		expect(control.getValue()).toBe('2024-02-11')
		control.reset()
		expect(control.getValue()).toBe('')
	})

	it.each([['year', '2024'], ['month', '2024-05']])('confirms only the visible %s fields without scrolling', async (fields, expected) => {
		await touch(mount({ mode: 'date', fields, value: '2024-08-01', start: '2024-03-12', end: '2024-05-09' }))
		if (fields === 'month') expect(options(1)).toEqual(['03', '04', '05'])
		expect(selected()).toBe(expected)
		await confirm(expected)
	})
})

describe('picker time columns', () => {
	it.each([
		['09:01', -1],
		['21:01', 1],
	])('stops minute scrolling at %s in the example range', async (value, rows) => {
		await touch(mount({ mode: 'time', value, start: '09:01', end: '21:01' }))
		await drag(1, rows)
		await confirm(value)
	})

	it('updates minutes when scrolling into and out of boundary hours', async () => {
		await touch(mount({ mode: 'time', value: '10:05', start: '09:45', end: '11:10' }))
		expect(options(0)).toEqual(['09', '10', '11'])
		await drag(0, -1)
		expect(options(1)[0]).toBe('45')
		expect(selected(':')).toBe('09:45')
		await drag(1, 2)
		await drag(0, 1)
		expect(options(1)).toHaveLength(60)
		expect(selected(':')).toBe('10:47')
		await drag(0, 1)
		expect(options(1).at(-1)).toBe('10')
		expect(selected(':')).toBe('11:10')
		await confirm('11:10')
	})

	it('keeps both bounds within one hour and discards a cancelled scroll', async () => {
		const trigger = mount({ mode: 'time', value: '08:59', start: '09:15', end: '09:17' })
		await touch(trigger)
		expect(options(0)).toEqual(['09'])
		expect(options(1)).toEqual(['15', '16', '17'])
		expect(selected(':')).toBe('09:15')
		await drag(1, 3)
		expect(selected(':')).toBe('09:17')
		await touch(host.querySelector('.dd-picker-cancel'))
		await touch(trigger)
		await confirm('09:15')
	})

	it.each([
		[{ start: '08:30' }, '07:59', '08:30', '23', '59'],
		[{ end: '18:05' }, '19:00', '18:05', '18', '05'],
		[{ start: '12:34', end: '12:34' }, '12:35', '12:34', '12', '34'],
	])('constrains an initial value to %o before confirmation', async (bounds, value, expected, hour, minute) => {
		await touch(mount({ mode: 'time', value, ...bounds }))
		expect(selected(':')).toBe(expected)
		expect(options(0).at(-1)).toBe(hour)
		expect(options(1).at(-1)).toBe(minute)
		await confirm(expected)
	})

	it('revalidates open and committed times independently when props change', async () => {
		const props = reactive({ mode: 'time', name: 'time', value: '08:00', start: '09:15', end: '10:30' })
		let control
		const trigger = mount(props, field => { control = field })
		expect(control.getValue()).toBe('09:15')
		await touch(trigger)
		await drag(0, 1)
		expect(control.getValue()).toBe('09:15')
		props.end = '10:05'
		await flush()
		expect(selected(':')).toBe('10:05')
		props.value = '09:19'
		props.start = '09:20'
		await flush()
		expect(selected(':')).toBe('09:20')
		await drag(1, 1)
		await confirm('09:21')
		expect(control.getValue()).toBe('09:21')
		control.reset()
		expect(control.getValue()).toBe('')
	})

	it.each([
		['touchend', 0, '09:30'],
		['touchend', 1, '09:31'],
		['touchcancel', 1, '09:30'],
	])('keeps the minute aligned when start changes before %s after moving %i rows', async (event, rows, expected) => {
		const props = reactive({ mode: 'time', value: '09:30', start: '09:00', end: '09:59' })
		await touch(mount(props))
		const minutes = host.querySelectorAll('.dd-picker-column-content')[1]
		fire(minutes, 'touchstart', { touches: [{ clientY: 100 }] })
		if (rows) fire(minutes, 'touchmove', { touches: [{ clientY: 100 - rows * 44 }] })
		props.start = '09:15'
		await flush()
		fire(minutes, event, { touches: [] })
		await flush()
		expect(selected(':')).toBe(expected)
		const selectedIndex = options(1).indexOf(expected.slice(-2))
		expect(minutes.style.transform).toBe(`translateY(${-selectedIndex * 44}px)`)
		await confirm(expected)
	})

	it('offers the full day by default', async () => {
		await touch(mount({ mode: 'time', value: '00:00' }))
		expect(options(0)).toHaveLength(24)
		expect(options(1)).toHaveLength(60)
		await drag(0, 23)
		await drag(1, 59)
		await confirm('23:59')
	})
})

describe('picker range updates and mode changes', () => {
	it.each([
		['1992-02-29', {}],
		['1990-01-15', { end: '2025-12-31' }],
		['2054-09-10', { start: '2050-12-15' }],
	])('does not replace a valid %s with the default year window', async (value, bounds) => {
		vi.useFakeTimers({ toFake: ['Date'] })
		vi.setSystemTime(new Date('2024-06-01T12:00:00Z'))
		let control
		const trigger = mount({ mode: 'date', value, ...bounds }, field => { control = field })
		expect(control.getValue()).toBe(value)
		await touch(trigger)
		expect(selected()).toBe(value)
		await confirm(value)
	})

	it.each([
		['date', '2024-04-25', '2024-01-01', '2024-05-10', 1, '2024-05-10', '2024-05-31'],
		['time', '09:45', '09:00', '10:05', 0, '10:05', '10:59'],
	])('keeps the last displayed %s after widening a bound during selection', async (mode, value, start, end, column, expected, later) => {
		const props = reactive({ mode, value, start, end })
		await touch(mount(props))
		await drag(column, 1)
		expect(selected(mode === 'date' ? '-' : ':')).toBe(expected)
		props.end = later
		await flush()
		await confirm(expected)
	})

	it('can reopen a selector using the string index returned by change', async () => {
		const props = reactive({ mode: 'selector', value: 0 })
		const trigger = mount(props)
		await touch(trigger)
		await drag(0, 1)
		await confirm('1')
		props.value = sent('onChange')[0].event.detail.value
		await flush()
		await touch(trigger)
		expect(selected()).toBe('B')
	})

	it('follows a dependent column reset and keeps the other indices on the next drag', async () => {
		const props = reactive({ mode: 'multiSelector', range: [['A', 'B'], ['C', 'D'], ['E', 'F']], value: [0, 1, 0], bindcolumnchange: 'onColumn' })
		await touch(mount(props))
		await drag(0, 1)
		props.range[1] = ['X']
		props.value = [1, 0, 0]
		await flush()
		expect(selected()).toBe('B-X-E')
		await drag(2, 1)
		expect(sent('onColumn').map(body => body.event.detail)).toEqual([{ column: 0, value: 1 }, { column: 2, value: 1 }])
		await confirm([1, 0, 1])
	})

	it('keeps a shortened column in range without an extra columnchange', async () => {
		const props = reactive({ mode: 'multiSelector', range: [['A', 'B'], ['C', 'D']], value: [0, 1], bindcolumnchange: 'onColumn' })
		await touch(mount(props))
		props.range[1] = ['X']
		await flush()
		expect(selected()).toBe('A-X')
		expect(sent('onColumn')).toHaveLength(0)
		await confirm([0, 0])
	})

	it.each(['touch', 'mouse'])('does not carry a %s drag over from time to date or block confirmation', async input => {
		const props = reactive({ mode: 'time', value: '09:05' })
		await touch(mount(props))
		const column = host.querySelector('.dd-picker-column-content')
		const start = { identifier: 7, clientY: 100 }
		const end = { identifier: 7, clientY: 56 }
		if (input === 'touch') {
			fire(column, 'touchstart', { touches: [start], changedTouches: [start] })
			fire(column, 'touchmove', { touches: [end], changedTouches: [end] })
		} else {
			fire(column, 'mousedown', start)
			fire(document, 'mousemove', end)
		}
		Object.assign(props, { mode: 'date', value: '2024-02-29', start: '2023-01-01', end: '2025-12-31' })
		await flush()
		if (input === 'touch') fire(column, 'touchend', { touches: [], changedTouches: [end] })
		else fire(document, 'mouseup', end)
		await flush()
		await confirm('2024-02-29')
	})

	it('discards a pending drag when the browser loses focus', async () => {
		await touch(mount({ mode: 'time', value: '09:30' }))
		fire(host.querySelector('.dd-picker-column-content'), 'mousedown', { clientY: 100 })
		fire(document, 'mousemove', { clientY: 56 })
		fire(window, 'blur')
		fire(document, 'mouseup', { clientY: 56 })
		await flush()
		await confirm('09:30')
	})

	it('ignores secondary mouse buttons', async () => {
		await touch(mount({ mode: 'time', value: '09:30' }))
		fire(host.querySelector('.dd-picker-column-content'), 'mousedown', { button: 2, clientY: 100 })
		fire(document, 'mousemove', { clientY: 56 })
		fire(document, 'mouseup', { button: 2, clientY: 56 })
		await flush()
		await confirm('09:30')
	})

	it('uses the last position when a touch is released without a move event', async () => {
		await touch(mount({ mode: 'time', value: '09:30' }))
		const minutes = host.querySelectorAll('.dd-picker-column-content')[1]
		const point = { identifier: 15, clientY: 100 }
		fire(minutes, 'touchstart', { touches: [point], changedTouches: [point] })
		fire(minutes, 'touchend', { touches: [], changedTouches: [{ ...point, clientY: 56 }] })
		await flush()
		await confirm('09:31')
	})

	it('tracks each touch on its own column', async () => {
		await touch(mount({ mode: 'time', value: '09:30', start: '09:15', end: '11:10' }))
		const [hours, minutes] = host.querySelectorAll('.dd-picker-column-content')
		const left = { identifier: 1, clientY: 110 }
		const right = { identifier: 2, clientY: 92 }
		fire(hours, 'touchstart', { touches: [left], changedTouches: [left] })
		fire(minutes, 'touchstart', { touches: [left, right], changedTouches: [right] })
		right.clientY -= 44
		fire(minutes, 'touchmove', { touches: [left, right], changedTouches: [right] })
		fire(minutes, 'touchend', { touches: [left], changedTouches: [right] })
		fire(hours, 'touchend', { touches: [], changedTouches: [left] })
		await flush()
		await confirm('09:31')
	})

	it.each([{ disabled: true }, { mode: 'region' }])('prevents confirming a stale popup after %o', async patch => {
		const props = reactive({ mode: 'time', value: '09:30' })
		await touch(mount(props))
		Object.assign(props, patch)
		await flush()
		expect(host.querySelector('.dd-picker-overlay')).toBeNull()
		expect(sent('onChange')).toHaveLength(0)
	})
})

describe('picker boundary review', () => {
	it.each([
		['start', '2014-01-10', -1, '2013-01-10'],
		['end', '2034-01-10', 1, '2035-01-10'],
	])('does not lose an in-progress date when %s is removed', async (side, value, rows, expected) => {
		vi.useFakeTimers({ toFake: ['Date'] })
		vi.setSystemTime(new Date('2024-06-01T12:00:00Z'))
		const props = reactive({ mode: 'date', value, start: '2000', end: '2040' })
		let control
		await touch(mount(props, field => { control = field }))
		await drag(0, rows)
		expect(selected()).toBe(expected)
		props[side] = ''
		await flush()
		expect(control.getValue()).toBe(value)
		expect(selected()).toBe(expected)
		await confirm(expected)
	})

	it.each([
		['date', '2024-01-31', '2024-03-15', '2024-02-20'],
		['time', '12:34', '23:50', '00:10'],
	])('keeps reversed %s bounds at the start', async (mode, value, start, end) => {
		await touch(mount({ mode, value, start, end }))
		for (const col of host.querySelectorAll('.dd-picker-column')) {
			expect(col.querySelectorAll('.dd-picker-column-item')).toHaveLength(1)
		}
		await confirm(start)
	})

	it.each([
		['0000', '29'], ['1900', '28'], ['2000', '29'], ['2100', '28'],
	])('uses the calendar for February of %s', async (year, last) => {
		await touch(mount({ mode: 'date', value: year + '-02-31', start: year, end: year + '-02' }))
		expect(options(2).at(-1)).toBe(last)
		await confirm(year + '-02-' + last)
	})

	it('keeps a multiSelector in sync after an in-place value update', async () => {
		const props = reactive({ mode: 'multiSelector', range: [['A', 'B'], ['C', 'D']], value: [0, 1] })
		await touch(mount(props))
		await drag(0, 1)
		expect(props.value).toEqual([0, 1])
		props.value[1] = 0
		await flush()
		expect(selected()).toBe('A-C')
		await confirm([0, 0])
	})

	it('does not interpret a stale time as multiSelector indices when the mode changes', async () => {
		const props = reactive({ mode: 'time', value: '13:05' })
		await touch(mount(props))
		Object.assign(props, { mode: 'multiSelector', range: [['A', 'B'], ['C', 'D']] })
		await flush()
		expect(selected()).toBe('A-C')
		await confirm([0, 0])
	})

	it('keeps zero as a range-key label after selector updates', async () => {
		const props = reactive({ mode: 'selector', value: 1, rangeKey: 'id', range: [{ id: 1 }, { id: 0 }] })
		await touch(mount(props))
		expect(selected()).toBe('0')
		props.range = { 0: { id: 0 } }
		await flush()
		expect(selected()).toBe('0')
		await confirm('0')
	})
})
