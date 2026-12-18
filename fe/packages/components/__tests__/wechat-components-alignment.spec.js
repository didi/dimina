/** @vitest-environment jsdom */

import fs from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, provide, ref, resolveDirective, withDirectives } from 'vue'
import { Components } from '../index.js'
import Button from '../src/component/button/Button.vue'
import Form from '../src/component/form/Form.vue'
import Input from '../src/component/input/Input.vue'
import Navigator from '../src/component/navigator/Navigator.vue'
import ScrollView from '../src/component/scroll-view/ScrollView.vue'
import Swiper from '../src/component/swiper/Swiper.vue'
import Text from '../src/component/text/Text.vue'
import Textarea from '../src/component/textarea/Textarea.vue'
import View from '../src/component/view/View.vue'

const mounts = []

function mountTree(render, { path = 'pages/home/index', pagePath = path, moduleId = 'mod-1' } = {}) {
	const host = document.createElement('div')
	document.body.appendChild(host)
	const app = createApp({
		setup() {
			provide('bridgeId', 'bridge-1')
			provide('pagePath', pagePath)
			provide('path', path)
			provide(path, { id: moduleId })
			return render
		},
	})
	app.use(Components)
	app.mount(host)
	mounts.push({ app, host })
	return host
}

function fire(target, type, props = {}) {
	const event = new Event(type, { bubbles: true, cancelable: true, composed: true })
	Object.assign(event, props)
	target.dispatchEvent(event)
	return event
}

async function flush() {
	await Promise.resolve()
	await Promise.resolve()
}

async function tapElement(element) {
	const point = { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 12, clientY: 12, pageX: 12, pageY: 12 }
	fire(element, 'pointerdown', point)
	fire(document, 'pointerup', point)
	await flush()
	fire(element, 'click', { ...point, detail: 1 })
	await flush()
}

beforeEach(() => {
	const callbacks = new Map()
	let seq = 0
	window.__message = {
		invoke: vi.fn(),
		off: vi.fn(),
		on: vi.fn(),
		send: vi.fn(),
	}
	window.__callback = {
		callbacks,
		remove: vi.fn(id => callbacks.delete(id)),
		store: vi.fn((fn) => {
			const id = `cb-${++seq}`
			callbacks.set(id, fn)
			return id
		}),
	}
	window.ResizeObserver = class {
		disconnect() {}
		observe() {}
	}
})

afterEach(() => {
	while (mounts.length) {
		const { app, host } = mounts.pop()
		app.unmount()
		host.remove()
	}
	vi.restoreAllMocks()
})

describe('WeChat built-in component alignment', () => {
	it('Text.vue preserves reactivity across dynamic updates and handles both real \\n and escaped \\\\n', async () => {
		const content = ref('line1\nline2')
		const host = mountTree(() => h(Text, { decode: true, space: 'nbsp' }, { default: () => content.value }))
		await nextTick()

		const span = host.querySelector('.dd-text')
		expect(span.querySelectorAll('br')).toHaveLength(1)
		expect(span.textContent).toBe('line1line2')

		content.value = 'a\\nb\\nc'
		await nextTick()
		expect(span.querySelectorAll('br')).toHaveLength(2)
		expect(span.textContent).toBe('abc')

		content.value = 'single &amp; clean'
		await nextTick()
		expect(span.querySelectorAll('br')).toHaveLength(0)
		expect(span.textContent).toBe('single\u00A0&\u00A0clean')
	})

	it('Input.vue and Textarea.vue ignore undefined/null bindinput returns and apply { value, cursor }', async () => {
		for (const Comp of [Input, Textarea]) {
			window.__message.send.mockClear()
			const host = mountTree(() => h(Comp, { bindinput: 'onInput', value: '' }))
			const field = host.querySelector('input, textarea')
			field.value = 'hello'
			fire(field, 'input')
			await nextTick()

			const sent = window.__message.send.mock.calls.find(([m]) => m.type === 't' && m.body.methodName === 'onInput')
			const cb = window.__callback.callbacks.get(sent[0].body.success)
			expect(() => cb(undefined)).not.toThrow()
			expect(() => cb(null)).not.toThrow()
			expect(field.value).toBe('hello')

			const selectionSpy = vi.spyOn(field, 'setSelectionRange')
			cb({ value: 'world', cursor: 3 })
			await nextTick()
			expect(field.value).toBe('world')
			expect(selectionSpy).toHaveBeenCalledWith(3, 3)
		}
	})

	it('Navigator.vue resolves relative url against pagePath instead of custom component path', async () => {
		const host = mountTree(
			() => h(Navigator, { url: '../detail/index?id=1' }, { default: () => 'go' }),
			{ path: '/components/card/index', pagePath: 'pages/home/index', moduleId: 'comp-1' },
		)
		await tapElement(host.querySelector('.dd-navigator'))

		const apiCall = window.__message.send.mock.calls.find(([m]) => m.type === 'componentInvokeAPI')
		expect(apiCall[0].body.apiName).toBe('navigateTo')
		expect(apiCall[0].body.params.url).toBe('pages/detail/index?id=1')
	})

	it('ScrollView.vue triggers bindtap, parses rpx/px scrollTop, and does not block outer scroll when scroll axes are disabled', async () => {
		const scrollToSpy = vi.fn()
		Object.defineProperty(Element.prototype, 'scrollTo', { configurable: true, writable: true, value: scrollToSpy })
		Object.defineProperty(window, 'innerWidth', { configurable: true, value: 375 })

		mountTree(() => h(ScrollView, { scrollX: true, scrollY: true, scrollTop: '200rpx', scrollLeft: '30px' }))
		expect(scrollToSpy).toHaveBeenCalledWith(expect.objectContaining({ top: 100, left: 30 }))

		const host = mountTree(() => h(ScrollView, { bindtap: 'onScrollTap', scrollTop: '200rpx', scrollLeft: '30px' }))
		expect(scrollToSpy).toHaveBeenCalledTimes(1)
		const el = host.querySelector('.dd-scroll-view')
		await tapElement(el)
		const tapCalls = window.__message.send.mock.calls.filter(([m]) => m.type === 't' && m.body.methodName === 'onScrollTap')
		expect(tapCalls).toHaveLength(1)

		const moveEvent = fire(el, 'touchmove')
		expect(moveEvent.defaultPrevented).toBe(false)
	})

	it('Swiper.vue triggers bindtap on tap', async () => {
		const host = mountTree(() => h(Swiper, { bindtap: 'onSwiperTap' }))
		await tapElement(host.querySelector('.dd-swiper'))

		const tapCalls = window.__message.send.mock.calls.filter(([m]) => m.type === 't' && m.body.methodName === 'onSwiperTap')
		expect(tapCalls).toHaveLength(1)
	})

	it('Form.vue includes submit button target and formId in bindsubmit detail', async () => {
		const host = mountTree(() => h(Form, { id: 'f1', bindsubmit: 'onSubmit' }, {
			default: () => [
				h(Input, { name: 'nick', value: 'ada' }),
				h(Button, { id: 'submit-btn', 'form-type': 'submit', 'data-role': 'primary' }),
			],
		}))
		await tapElement(host.querySelector('#submit-btn'))

		const submitMsg = window.__message.send.mock.calls.find(([m]) => m.type === 't' && m.body.methodName === 'onSubmit')
		expect(submitMsg[0].body.event.detail).toMatchObject({
			value: { nick: 'ada' },
			formId: '',
			target: {
				id: 'submit-btn',
				dataset: { role: 'primary' },
			},
		})
	})

	it('Button.vue open-type="share" triggers pageShareAppMessage with from: button and target', async () => {
		const host = mountTree(() => h(Button, { id: 'share-btn', 'open-type': 'share', 'data-item': '42' }))
		await tapElement(host.querySelector('#share-btn'))

		const shareMsg = window.__message.send.mock.calls.find(([m]) => m.type === 'pageShareAppMessage')
		expect(shareMsg).toBeDefined()
		expect(shareMsg[0].body).toMatchObject({
			bridgeId: 'bridge-1',
			from: 'button',
			target: {
				id: 'share-btn',
				dataset: { item: '42' },
			},
		})
	})

	it('View.vue supports animationstart/animationiteration and ComponentHost enforces hidden display none !important', async () => {
		const host = mountTree(() => h(View, { bindanimationstart: 'onStart', bindanimationiteration: 'onIter' }))
		const el = host.querySelector('.dd-view')
		fire(el, 'animationstart')
		fire(el, 'animationiteration')

		const methods = window.__message.send.mock.calls.filter(([m]) => m.type === 't').map(([m]) => m.body.methodName)
		expect(methods).toEqual(['onStart', 'onIter'])

		const componentHostSource = fs.readFileSync(resolve(process.cwd(), 'src/component/component-host/ComponentHost.vue'), 'utf8')
		expect(componentHostSource).toMatch(/\[hidden\][\s\S]*display:\s*none\s*!important/)
	})

	it('supports capture-bind, capture-catch, and mut-bind on built-in View gesture events', async () => {
		// 1. capture-bind fires ancestor -> child before bubble child -> ancestor
		const host1 = mountTree(() => h(View, { 'capture-bind:tap': 'outerCapture', bindtap: 'outerBubble' }, {
			default: () => h(View, { id: 'inner-1', 'capture-bind:tap': 'innerCapture', bindtap: 'innerBubble' }),
		}))
		await tapElement(host1.querySelector('#inner-1'))
		let methods = window.__message.send.mock.calls.filter(([m]) => m.type === 't').map(([m]) => m.body.methodName)
		expect(methods).toEqual(['outerCapture', 'innerCapture', 'innerBubble', 'outerBubble'])

		// 2. capture-catch stops both inner capture and all bubble handlers
		window.__message.send.mockClear()
		const host2 = mountTree(() => h(View, { 'capture-catch:tap': 'outerCaptureCatch', bindtap: 'outerBubble' }, {
			default: () => h(View, { id: 'inner-2', 'capture-bind:tap': 'innerCapture', bindtap: 'innerBubble' }),
		}))
		await tapElement(host2.querySelector('#inner-2'))
		methods = window.__message.send.mock.calls.filter(([m]) => m.type === 't').map(([m]) => m.body.methodName)
		expect(methods).toEqual(['outerCaptureCatch'])

		// 3. mut-bind fires only the first mut-bind on the path while ordinary bind still fires
		window.__message.send.mockClear()
		const host3 = mountTree(() => h(View, { 'mut-bind:tap': 'outerMut', bindtap: 'outerBind' }, {
			default: () => h(View, { id: 'inner-3', 'mut-bind:tap': 'innerMut' }),
		}))
		await tapElement(host3.querySelector('#inner-3'))
		methods = window.__message.send.mock.calls.filter(([m]) => m.type === 't').map(([m]) => m.body.methodName)
		expect(methods).toEqual(['innerMut', 'outerBind'])
	})

	it('executes WXS render-thread event handlers and change:prop observers with ComponentDescriptor', async () => {
		const observed = []
		const wxsCalls = []
		const progress = ref(10)

		const wxsOnTap = (event, ownerInstance) => {
			wxsCalls.push({
				type: event.type,
				dataset: event.instance.getDataset(),
			})
			const state = event.instance.getState()
			state.count = (state.count || 0) + 1
			event.instance
				.setStyle({ opacity: '0.5', marginLeft: '20rpx' })
				.addClass('active', 'selected')
				.removeClass('selected')
			const sibling = ownerInstance.selectComponent('.sibling-box')
			sibling?.addClass('hit')
			ownerInstance.callMethod('onWxsDone', { count: state.count })
			ownerInstance.triggerEvent('wxsCustom', { ok: true }, { bubbles: true })
			return false
		}

		const wxsOnProp = (newVal, oldVal, ownerInstance, instance) => {
			observed.push({ newVal, oldVal, hasOwner: Boolean(ownerInstance), hasInst: Boolean(instance) })
			instance.setStyle(`opacity: ${newVal / 100};`)
		}

		const host = mountTree(() => {
			const wxsChange = resolveDirective('c-wxs-change')
			return h(View, { id: 'outer', bindtap: 'outerShouldNotFire' }, {
				default: () => [
					withDirectives(
						h(View, {
							id: 'wxs-node',
							'data-role': 'card',
							bindtap: wxsOnTap,
						}),
						wxsChange ? [[wxsChange, [{ prop: 'progress', handler: wxsOnProp, value: progress.value }]]] : [],
					),
					h(View, { class: 'sibling-box' }),
				],
			})
		})

		window.__diminaGetWxsScope = () => host
		const node = host.querySelector('#wxs-node')
		expect(observed).toEqual([{ newVal: 10, oldVal: undefined, hasOwner: true, hasInst: true }])
		expect(node.style.opacity).toBe('0.1')

		progress.value = 80
		await nextTick()
		expect(observed).toHaveLength(2)
		expect(observed[1]).toMatchObject({ newVal: 80, oldVal: 10 })
		expect(node.style.opacity).toBe('0.8')

		await tapElement(node)
		expect(wxsCalls).toHaveLength(1)
		expect(wxsCalls[0]).toMatchObject({ type: 'tap', dataset: { role: 'card' } })
		expect(node.classList.contains('active')).toBe(true)
		expect(node.classList.contains('selected')).toBe(false)
		expect(node.style.opacity).toBe('0.5')
		expect(node.style.marginLeft).toContain('vw')
		expect(host.querySelector('.sibling-box').classList.contains('hit')).toBe(true)

		// Returning false from WXS handler stopped propagation to outerShouldNotFire
		const sentMessages = window.__message.send.mock.calls.map(([m]) => m)
		expect(sentMessages.some(m => m.type === 't' && m.body.methodName === 'outerShouldNotFire')).toBe(false)
		expect(sentMessages.find(m => m.type === 't' && m.body.methodName === 'onWxsDone')?.body.event).toEqual({ count: 1 })
		expect(sentMessages.find(m => m.type === 'wxsTriggerEvent')?.body).toMatchObject({
			name: 'wxsCustom',
			detail: { ok: true },
			options: { bubbles: true },
		})

		delete window.__diminaGetWxsScope
	})
})
