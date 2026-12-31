/** @vitest-environment jsdom */

import { createPackageAssetResolver, disableRpxPixelConversion, enableRpxPixelConversion, PACKAGE_ASSET_RESOLVER } from '@dimina/common'
import { createApp, h, nextTick, ref, resolveDirective, withDirectives } from 'vue'
import { Components } from '../index.js'
import { inlineStyleDirective } from '../src/common/inlineStyle.js'
import { createComponentDescriptor } from '../src/common/wxsDescriptor.js'

describe('WXML style directive', () => {
	it('resolves image URLs on both template updates and WXS overrides', () => {
		const element = document.createElement('div')
		const base = 'https://example.org/session/packages/'
		document[PACKAGE_ASSET_RESOLVER] = createPackageAssetResolver('app', base)
		try {
			inlineStyleDirective.mounted(element, { value: 'background-image:url(/app/main/static/a.png)' })
			expect(element.style.backgroundImage).toContain(`${base}app/main/static/a.png`)
			const script = createComponentDescriptor(element)
			script.setStyle({ backgroundImage: 'url(app/main/static/b.png)' })
			expect(element.style.backgroundImage).toContain(`${base}app/main/static/b.png`)
			script.setStyle('background-image:url(/app/main/static/c.png)')
			expect(element.style.backgroundImage).toContain(`${base}app/main/static/c.png`)
		}
		finally {
			inlineStyleDirective.unmounted(element)
			delete document[PACKAGE_ASSET_RESOLVER]
		}
	})

	it('parses each plain popup option style only once, on the target element', () => {
		const options = Array.from({ length: 80 }, () => document.createElement('div'))
		const writes = vi.spyOn(CSSStyleDeclaration.prototype, 'cssText', 'set')
		try {
			for (const element of options) {
				inlineStyleDirective.mounted(element, { value: 'color: red !important; padding: 8px' })
			}
			expect(writes).toHaveBeenCalledTimes(options.length)
			expect(options[0].style.getPropertyPriority('color')).toBe('important')
			expect(options[0].style.padding).toBe('8px')
		}
		finally {
			writes.mockRestore()
			for (const element of options) inlineStyleDirective.unmounted(element)
		}
	})

	it('keeps later WXS writes when updating and removing a plain template style', async () => {
		const host = document.createElement('div')
		const externalStyle = ref('width: 20px; color: red; margin: 8px; padding: var(--pad); padding-right: 2px')
		const app = createApp({
			setup: () => () => withDirectives(h('div'), [[resolveDirective('c-style'), externalStyle.value]]),
		})
		Components(app)
		app.mount(host)
		try {
			const element = host.firstElementChild
			const script = createComponentDescriptor(element)
			script.setStyle({ width: '20px', color: 'blue !important', marginLeft: '3px' })
			externalStyle.value = 'height: 30px'
			await nextTick()
			expect(element.style.height).toBe('30px')
			expect(Array.from(element.style).some(name => name.startsWith('padding'))).toBe(false)
			expect(element.style.marginTop).toBe('')
			expect(element.style.marginLeft).toBe('3px')
			externalStyle.value = ''
			await nextTick()
			expect(element.style.height).toBe('')
			expect(element.style.width).toBe('20px')
			expect(element.style.color).toBe('blue')
			expect(element.style.getPropertyPriority('color')).toBe('important')
		}
		finally {
			app.unmount()
		}
	})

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

	it('preserves WXS setStyle overrides when an unrelated Vue :style binding updates', async () => {
		const viewport = vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(414)
		const host = document.body.appendChild(document.createElement('div'))
		const imageUrl = ref('/a.png')
		const app = createApp({
			setup: () => () => withDirectives(h('div', {
				style: { backgroundImage: `url(${imageUrl.value})` },
			}), [[resolveDirective('c-style'), 'width: 20rpx']]),
		})
		Components(app)
		enableRpxPixelConversion()
		app.mount(host)

		try {
			const element = host.firstElementChild
			expect(element.style.width).toBe('11px')
			createComponentDescriptor(element).setStyle({ width: '60rpx' })
			expect(element.style.width).toBe('33px')

			imageUrl.value = '/b.png'
			await nextTick()
			expect(element.style.backgroundImage).toContain('/b.png')
			expect(element.style.width).toBe('33px')
		}
		finally {
			app.unmount()
			host.remove()
			disableRpxPixelConversion()
			viewport.mockRestore()
		}
	})

	it('does not resurrect a stale WXS longhand when a newer var() shorthand is split and resized', async () => {
		const viewport = vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(414)
		const host = document.body.appendChild(document.createElement('div'))
		const app = createApp({
			setup: () => () => withDirectives(h('div'), [[resolveDirective('c-style'), '']]),
		})
		Components(app)
		enableRpxPixelConversion()
		app.mount(host)

		try {
			const element = host.firstElementChild
			const script = createComponentDescriptor(element)
			script.setStyle({ marginLeft: '24rpx' })
			expect(element.style.marginLeft).toBe('13px')
			script.setStyle({ margin: 'var(--gap)' })
			script.setStyle({ marginTop: '5px' })

			viewport.mockReturnValue(500)
			window.dispatchEvent(new Event('resize'))
			expect(element.style.getPropertyValue('margin-left')).toBe('')
			expect(element.style.marginTop).toBe('5px')
		}
		finally {
			app.unmount()
			host.remove()
			disableRpxPixelConversion()
			viewport.mockRestore()
		}
	})

	it('clears and resizes split var() shorthands in WXML v-c-style without leaking pending longhands', async () => {
		const viewport = vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(414)
		const host = document.body.appendChild(document.createElement('div'))
		const externalStyle = ref('margin: calc(var(--gap) + 10rpx); margin-left: 20px')
		const app = createApp({
			setup: () => () => withDirectives(h('div'), [[resolveDirective('c-style'), externalStyle.value]]),
		})
		Components(app)
		enableRpxPixelConversion()
		app.mount(host)

		try {
			const element = host.firstElementChild
			externalStyle.value = ''
			await nextTick()
			expect(Array.from(element.style)).toEqual([])

			externalStyle.value = 'margin: calc(var(--gap) + 10rpx)'
			await nextTick()
			createComponentDescriptor(element).setStyle({ marginLeft: '20px' })
			externalStyle.value = ''
			await nextTick()
			expect(Array.from(element.style)).toEqual(['margin-left'])
			expect(element.style.marginLeft).toBe('20px')
		}
		finally {
			app.unmount()
			host.remove()
			disableRpxPixelConversion()
			viewport.mockRestore()
		}
	})

	it('supports !important and empty-string clear in object-form WXS setStyle', async () => {
		const viewport = vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(414)
		const host = document.body.appendChild(document.createElement('div'))
		const app = createApp({
			setup: () => () => withDirectives(h('div'), [[resolveDirective('c-style'), '']]),
		})
		Components(app)
		enableRpxPixelConversion()
		app.mount(host)

		try {
			const element = host.firstElementChild
			const script = createComponentDescriptor(element)
			script.setStyle({ width: '20rpx !important' })
			expect(element.style.getPropertyValue('width')).toBe('11px')
			expect(element.style.getPropertyPriority('width')).toBe('important')

			viewport.mockReturnValue(750)
			window.dispatchEvent(new Event('resize'))
			expect(element.style.getPropertyValue('width')).toBe('20px')
			expect(element.style.getPropertyPriority('width')).toBe('important')

			script.setStyle({ width: '' })
			expect(element.style.getPropertyValue('width')).toBe('')
			viewport.mockReturnValue(375)
			window.dispatchEvent(new Event('resize'))
			expect(element.style.getPropertyValue('width')).toBe('')
		}
		finally {
			app.unmount()
			host.remove()
			disableRpxPixelConversion()
			viewport.mockRestore()
		}
	})

	it('keeps temporarily detached v-c-style elements responsive after re-attachment', async () => {
		const viewport = vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(414)
		const detachedHost = document.createElement('div')
		const sibling = document.body.appendChild(document.createElement('div'))
		const app = createApp({
			setup: () => () => withDirectives(h('div'), [[resolveDirective('c-style'), 'width: 20rpx']]),
		})
		Components(app)
		enableRpxPixelConversion()
		app.mount(detachedHost)

		try {
			const element = detachedHost.firstElementChild
			expect(element.style.width).toBe('11px')

			// Unrelated DOM removal while detachedHost is not yet connected must not permanently untrack element.
			sibling.remove()
			await Promise.resolve()

			document.body.appendChild(detachedHost)
			viewport.mockReturnValue(750)
			window.dispatchEvent(new Event('resize'))
			expect(element.style.width).toBe('20px')
		}
		finally {
			app.unmount()
			detachedHost.remove()
			disableRpxPixelConversion()
			viewport.mockRestore()
		}
	})

	it('clears initial display: none even when updated runs without a prior restoreTemplate', () => {
		const element = document.createElement('div')
		const initial = 'z-index: 2000; transition-duration: 0.3s; display: none;'
		const visible = 'z-index: 2001; transition-duration: 0.3s;'

		try {
			// Simulate Vue Suspense retry hook ordering: beforeUpdate runs before mounted,
			// then mounted applies the initial template, then updated fires with a new
			// style object reference while binding.value === binding.oldValue.
			inlineStyleDirective.beforeUpdate(
				element,
				{ value: initial, oldValue: initial },
				{ props: { style: {} } },
				{ props: { style: {} } },
			)
			inlineStyleDirective.mounted(element, { value: initial })
			expect(element.style.display).toBe('none')

			inlineStyleDirective.updated(
				element,
				{ value: initial, oldValue: initial },
				{ props: { style: {} } },
				{ props: { style: {} } },
			)
			expect(element.style.display).toBe('none')

			// Subsequent update removes display: none; it must not stick as a previous style.
			inlineStyleDirective.beforeUpdate(
				element,
				{ value: visible, oldValue: initial },
				{ props: { style: {} } },
				{ props: { style: {} } },
			)
			inlineStyleDirective.updated(
				element,
				{ value: visible, oldValue: initial },
				{ props: { style: {} } },
				{ props: { style: {} } },
			)
			expect(element.style.display).toBe('')
			expect(element.style.zIndex).toBe('2001')
		}
		finally {
			inlineStyleDirective.unmounted(element)
		}
	})
})
