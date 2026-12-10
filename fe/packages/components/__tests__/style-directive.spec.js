/** @vitest-environment jsdom */

import { disableRpxPixelConversion, enableRpxPixelConversion } from '@dimina/common'
import { createApp, h, nextTick, ref, resolveDirective, withDirectives } from 'vue'
import { Components } from '../index.js'
import { createComponentDescriptor } from '../src/common/wxsDescriptor.js'

describe('WXML style directive', () => {
	it('registers ComponentHost and keeps the legacy compiled tag as an alias', () => {
		const app = createApp({ render: () => null })
		Components(app)

		expect(app.component('dd-component-host')).toBeDefined()
		expect(app.component('dd-wrapper')).toBe(app.component('dd-component-host'))
	})

	it('updates WXML declarations without erasing component-owned inline styles', async () => {
		const host = document.createElement('div')
		document.body.appendChild(host)
		const externalStyle = ref('color: red; margin: 1rpx')
		const imageUrl = ref('/first.png')

		const app = createApp({
			setup() {
				return () => withDirectives(h('div', {
					style: {
						backgroundImage: `url(${imageUrl.value})`,
						backgroundSize: 'cover',
					},
				}), [[resolveDirective('c-style'), externalStyle.value]])
			},
		})
		Components(app)
		app.mount(host)
		const element = host.firstElementChild

		expect(element.style.backgroundImage).toContain('/first.png')
		expect(element.style.backgroundSize).toBe('cover')
		expect(element.style.color).toBe('red')
		expect(element.style.margin).toBe('0.133333vw')

		imageUrl.value = '/second.png'
		externalStyle.value = 'color: blue'
		await nextTick()
		expect(element.style.backgroundImage).toContain('/second.png')
		expect(element.style.backgroundSize).toBe('cover')
		expect(element.style.color).toBe('blue')
		expect(element.style.margin).toBe('')

		externalStyle.value = ''
		await nextTick()
		expect(element.style.backgroundImage).toContain('/second.png')
		expect(element.style.backgroundSize).toBe('cover')
		expect(element.style.color).toBe('')

		app.unmount()
		host.remove()
	})

	it('restores the current scripted shorthand after clearing a responsive WXML override', async () => {
		const viewport = vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(414)
		const host = document.body.appendChild(document.createElement('div'))
		const externalStyle = ref('')
		const app = createApp({
			setup: () => () => withDirectives(h('div'), [[resolveDirective('c-style'), externalStyle.value]]),
		})
		Components(app)
		enableRpxPixelConversion()
		app.mount(host)

		try {
			const element = host.firstElementChild
			const script = createComponentDescriptor(element)
			script.setStyle('margin:24rpx; padding:20rpx')
			expect(element.style.margin).toBe('13px')

			externalStyle.value = 'margin:16rpx'
			await nextTick()
			expect(element.style.margin).toBe('8px')

			viewport.mockReturnValue(500)
			window.dispatchEvent(new Event('resize'))
			expect(element.style.margin).toBe('10px')
			expect(element.style.padding).toBe('13px')

			externalStyle.value = ''
			await nextTick()
			expect(element.style.margin).toBe('16px')

			script.setStyle({ margin: '7px' })
			viewport.mockReturnValue(375)
			window.dispatchEvent(new Event('resize'))
			expect(element.style.margin).toBe('7px')
			expect(element.style.padding).toBe('10px')

			externalStyle.value = 'width:20rpx'
			await nextTick()
			script.setStyle({ width: '30rpx' })
			expect(element.style.width).toBe('15px')

			viewport.mockReturnValue(500)
			window.dispatchEvent(new Event('resize'))
			expect(element.style.width).toBe('20px')
			viewport.mockReturnValue(600)
			window.dispatchEvent(new Event('resize'))
			expect(element.style.width).toBe('24px')

			externalStyle.value = 'width:10rpx'
			await nextTick()
			expect(element.style.width).toBe('8px')
			externalStyle.value = ''
			await nextTick()
			expect(element.style.width).toBe('24px')

			externalStyle.value = 'width:20rpx'
			await nextTick()
			script.setStyle({ width: '21rpx' })
			expect(element.style.width).toBe('16px')
			viewport.mockReturnValue(750)
			window.dispatchEvent(new Event('resize'))
			expect(element.style.width).toBe('21px')
		}
		finally {
			app.unmount()
			host.remove()
			disableRpxPixelConversion()
			viewport.mockRestore()
		}
	})
})
