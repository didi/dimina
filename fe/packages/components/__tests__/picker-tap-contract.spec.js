/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, provide, reactive } from 'vue'
import Picker from '../src/component/picker/Picker.vue'

let app, host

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
	document.body.append(host)
	app = createApp({
		setup() {
			provide('bridgeId', 'picker-page')
			provide('path', 'index')
			provide('index', { id: 'page-module' })
			if (registerFormControl) provide('registerFormControl', registerFormControl)
			return () => h(Picker, {
				range: ['A', 'B', 'C'], bindtap: 'onTap', bindcancel: 'onCancel', bindchange: 'onChange', ...props,
			}, { default: () => h('span', { class: 'trigger' }, '选择') })
		},
	})
	app.mount(host)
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
		app.unmount()
		app = null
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
