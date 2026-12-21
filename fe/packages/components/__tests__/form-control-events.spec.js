/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, provide, ref } from 'vue'
import Input from '../src/component/input/Input.vue'
import Picker from '../src/component/picker/Picker.vue'
import Textarea from '../src/component/textarea/Textarea.vue'

let app
let host

beforeEach(() => {
	window.__message = { invoke: vi.fn(), off: vi.fn(), on: vi.fn(), send: vi.fn() }
	window.__callback = { remove: vi.fn(), store: vi.fn() }
})

afterEach(() => {
	app?.unmount()
	host?.remove()
	vi.unstubAllGlobals()
})

function mount(render) {
	const path = '/pages/index/index'
	host = document.createElement('div')
	document.body.append(host)
	app = createApp({
		setup() {
			provide('bridgeId', 'form-page')
			provide('path', path)
			provide(path, { id: 'page-module' })
			return render
		},
	})
	app.mount(host)
}

function fire(target, type, props = {}) {
	const event = new Event(type, { bubbles: true, cancelable: true })
	Object.assign(event, props)
	target.dispatchEvent(event)
}

async function tap(target) {
	const point = { identifier: 1, clientX: 30, clientY: 40, pageX: 30, pageY: 40 }
	fire(target, 'touchstart', { touches: [point], changedTouches: [point] })
	fire(target, 'touchend', { touches: [], changedTouches: [point] })
	await Promise.resolve()
	await nextTick()
}

function sentEvents(methodName) {
	return window.__message.send.mock.calls
		.map(([message]) => message.body)
		.filter(body => body.methodName === methodName)
		.map(body => body.event)
}

function sentEvent(methodName) {
	const events = sentEvents(methodName)
	expect(events).toHaveLength(1)
	return events[0]
}

const fieldAttrs = { id: 'field', 'data-key': 'message', 'data-count': 3 }
const fieldTarget = { id: 'field', dataset: { key: 'message', count: 3 } }

describe.each([['input', Input], ['textarea', Textarea]])('%s event currentTarget', (tag, component) => {
	it('combines the control id and typed wrapper dataset for native editing events', () => {
		mount(() => h(component, {
			...fieldAttrs, confirmHold: true, adjustPosition: false,
			bindinput: 'onInput', bindfocus: 'onFocus', bindblur: 'onBlur', bindconfirm: 'onConfirm', bindchange: 'onChange',
		}))
		const control = host.querySelector(`${tag}#field`)
		control.parentElement._ds = { count: 3 }
		control.value = 'text'
		control.focus()
		fire(control, 'input')
		fire(control, 'change')
		fire(control, 'keydown', { keyCode: 13 })
		control.blur()

		for (const handler of ['onInput', 'onFocus', 'onBlur', 'onConfirm', 'onChange']) {
			expect(sentEvent(handler)).toMatchObject({ currentTarget: fieldTarget, detail: { value: 'text' } })
		}
		expect(sentEvent('onFocus')).toMatchObject({ target: fieldTarget, detail: { height: 0 } })
	})

	it('keeps the control metadata when the keyboard changes height and closes', async () => {
		const viewport = new EventTarget()
		viewport.height = window.innerHeight
		viewport.offsetTop = 0
		vi.stubGlobal('visualViewport', viewport)
		mount(() => h(component, { ...fieldAttrs, adjustPosition: false, bindkeyboardheightchange: 'onKeyboard' }))
		const control = host.querySelector(`${tag}#field`)
		control.parentElement._ds = { count: 3 }
		control.focus()
		await nextTick()
		viewport.height -= 160
		viewport.dispatchEvent(new Event('resize'))
		control.blur()
		await nextTick()

		expect(sentEvents('onKeyboard')).toMatchObject([
			{ target: fieldTarget, currentTarget: fieldTarget, detail: { height: 160, duration: 0 } },
			{ target: fieldTarget, currentTarget: fieldTarget, detail: { height: 0, duration: 0 } },
		])
	})

	it('reports the latest WXML metadata when an update also focuses the control', async () => {
		const viewport = new EventTarget()
		viewport.height = window.innerHeight
		viewport.offsetTop = 0
		vi.stubGlobal('visualViewport', viewport)
		const focused = ref(false)
		mount(() => h(component, {
			'id': focused.value ? 'after' : 'before',
			'data-count': focused.value ? 3 : 1,
			'focus': focused.value,
			'adjustPosition': false,
			'bindfocus': 'onFocus',
			'bindkeyboardheightchange': 'onKeyboard',
		}))

		viewport.height -= 160
		focused.value = true
		await nextTick()

		expect(host.querySelector(tag).id).toBe('after')
		const currentTarget = { id: 'after', dataset: { count: 3 } }
		expect(sentEvent('onFocus')).toMatchObject({ currentTarget, target: currentTarget, detail: { height: 160 } })
		expect(sentEvent('onKeyboard')).toMatchObject({ currentTarget, target: currentTarget, detail: { height: 160, duration: 0 } })
	})

	it('measures focus height without requiring a keyboardheightchange listener', () => {
		const viewport = { height: window.innerHeight, offsetTop: 0 }
		vi.stubGlobal('visualViewport', viewport)
		mount(() => h(component, { ...fieldAttrs, adjustPosition: false, bindfocus: 'onFocus' }))

		viewport.height -= 192
		host.querySelector(`${tag}#field`).focus()

		expect(sentEvent('onFocus').detail.height).toBe(192)
	})
})

it('keeps textarea metadata for both initial and input-driven line measurements', async () => {
	mount(() => h(Textarea, { ...fieldAttrs, bindlinechange: 'onLine' }))
	const control = host.querySelector('textarea#field')
	control.parentElement._ds = { count: 3 }
	await nextTick()
	control.style.lineHeight = '20px'
	Object.defineProperty(control, 'scrollHeight', { value: 45 })
	control.value = 'first\nsecond'
	fire(control, 'input')

	expect(sentEvents('onLine')).toMatchObject([
		{ target: fieldTarget, currentTarget: fieldTarget, detail: { lineCount: 1 } },
		{ target: fieldTarget, currentTarget: fieldTarget, detail: { lineCount: 2 } },
	])
})

describe('picker event currentTarget', () => {
	const pickerTarget = { id: 'picker', dataset: { key: 'choice' } }

	function mountPicker(props) {
		mount(() => h(Picker, { id: 'picker', 'data-key': 'choice', ...props }, {
			default: () => h('span', { class: 'trigger' }, 'Open'),
		}))
		return host.querySelector('.trigger')
	}

	it('reports the picker for popup confirmation and cancellation', async () => {
		const trigger = mountPicker({ range: ['a', 'b'], bindtap: 'onTap', bindchange: 'onChange', bindcancel: 'onCancel' })
		await tap(trigger)
		await tap(document.querySelector('.dd-picker-confirm'))
		await tap(trigger)
		await tap(document.querySelector('.dd-picker-cancel'))

		expect(sentEvents('onTap')).toMatchObject([{ currentTarget: pickerTarget }, { currentTarget: pickerTarget }])
		const changeEvent = sentEvent('onChange')
		const cancelEvent = sentEvent('onCancel')
		expect(changeEvent).toMatchObject({ target: pickerTarget, currentTarget: pickerTarget })
		expect(changeEvent.detail).toEqual({ value: '0' })
		expect(cancelEvent).toMatchObject({ target: pickerTarget, currentTarget: pickerTarget })
		expect(cancelEvent.detail).toEqual({})
	})

	it('reports the picker and matching region codes on confirmation', async () => {
		const value = ['广东省', '广州市', '海珠区']
		await tap(mountPicker({ mode: 'region', value, bindchange: 'onChange', binderror: 'onError' }))
		await vi.dynamicImportSettled()
		await tap(document.querySelector('.dd-picker-confirm'))

		expect(sentEvents('onError')).toEqual([])
		expect(sentEvent('onChange')).toMatchObject({
			target: pickerTarget,
			currentTarget: pickerTarget,
			detail: { value, code: ['440000', '440100', '440105'], postcode: '' },
		})
	})

	it.each(['touch', 'mouse'])('reports the picker for a %s column change', async (pointer) => {
		await tap(mountPicker({ mode: 'multiSelector', range: [['a', 'b'], ['c', 'd']], bindcolumnchange: 'onColumn' }))
		const column = document.querySelector('.dd-picker-column-content')
		if (pointer === 'touch') {
			fire(column, 'touchstart', { touches: [{ clientY: 60 }] })
			fire(column, 'touchmove', { touches: [{ clientY: 16 }] })
			fire(column, 'touchend', { touches: [] })
		} else {
			fire(column, 'mousedown', { clientY: 60 })
			fire(document, 'mousemove', { clientY: 16 })
			fire(document, 'mouseup', { clientY: 16 })
		}

		expect(sentEvent('onColumn')).toMatchObject({ target: pickerTarget, currentTarget: pickerTarget, detail: { column: 0, value: 1 } })
	})
})
