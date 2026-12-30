/** @vitest-environment jsdom */

import { createApp, h, nextTick, provide, reactive } from 'vue'
import Input from '../src/component/input/Input.vue'
import Textarea from '../src/component/textarea/Textarea.vue'

const mounts = []

function mount(component, props) {
	const host = document.createElement('div')
	document.body.appendChild(host)
	const app = createApp({
		setup() {
			provide('bridgeId', 'focus-bridge')
			provide('path', 'focus-page')
			provide('focus-page', { id: 'focus-module' })
			return () => h(component, props)
		},
	})
	app.mount(host)
	mounts.push({ app, host })
	return host.querySelector('input, textarea')
}

beforeEach(() => {
	window.__message = { invoke: vi.fn(), send: vi.fn(), on: vi.fn(), off: vi.fn() }
	window.__callback = { store: vi.fn(), remove: vi.fn() }
})

afterEach(() => {
	for (const { app, host } of mounts.splice(0)) {
		app.unmount()
		host.remove()
	}
	delete window.__message
	delete window.__callback
})

describe('input confirm-type 属性', () => {
	it.each(['search', 'send', 'next', 'go', 'done'])('将 %s 传给原生输入框的 enterkeyhint', (action) => {
		const el = mount(Input, { 'confirm-type': action })
		expect(el.getAttribute('enterkeyhint')).toBe(action)
	})

	it('默认显示完成，动态更新确认键，切换到数字键盘后移除提示', async () => {
		const props = reactive({ type: 'text' })
		const el = mount(Input, props)
		expect(el.getAttribute('enterkeyhint')).toBe('done')

		props.confirmType = 'search'
		await nextTick()
		expect(el.getAttribute('enterkeyhint')).toBe('search')

		props.type = 'number'
		await nextTick()
		expect(el.hasAttribute('enterkeyhint')).toBe(false)
		expect(el.getAttribute('inputmode')).toBe('numeric')
	})
})

for (const [name, component] of [['input', Input], ['textarea', Textarea]]) {
	describe(`${name} focus 属性`, () => {
		it.each([{ focus: '' }, { focus: true }, { autoFocus: '' }])('挂载时聚焦：%j', (props) => {
			const el = mount(component, props)
			expect(document.activeElement).toBe(el)
		})

		it('未指定 focus 时不聚焦，更新为 true 后聚焦', async () => {
			const props = reactive({ focus: false })
			const el = mount(component, props)
			expect(document.activeElement).not.toBe(el)
			props.focus = true
			await nextTick()
			expect(document.activeElement).toBe(el)
		})

		it('disabled 时不聚焦', () => {
			const el = mount(component, { focus: true, disabled: true })
			expect(document.activeElement).not.toBe(el)
		})
	})
}
