/** @vitest-environment jsdom */

import { createApp, h, nextTick, provide, ref, withDirectives } from 'vue'
import { inlineStyleDirective } from '../src/common/inlineStyle'
import ScrollView from '../src/component/scroll-view/ScrollView.vue'

// jsdom does not implement Element#scrollTo. Stub it on the prototype before
// mounting so the onMounted initial-position call (which now goes through
// scrollTo instead of a direct property write) has something to call, and so
// the spy also captures that mount-time call.
const originalScrollTo = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTo')
const originalScrollTop = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')
const originalScrollLeft = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollLeft')

const mounted = []

// currentScrollTop/currentScrollLeft let a test set a non-zero "already
// scrolled to" sentinel so the fallback branch (axis not set by props) can be
// asserted to read the element's current position rather than hardcoding 0.
function mountScrollView(getProps, { currentScrollTop = 0, currentScrollLeft = 0, afterStyleSync, slot } = {}) {
	const scrollToSpy = vi.fn()
	Object.defineProperty(Element.prototype, 'scrollTo', {
		configurable: true,
		writable: true,
		value: scrollToSpy,
	})
	Object.defineProperty(Element.prototype, 'scrollTop', {
		configurable: true,
		writable: true,
		value: currentScrollTop,
	})
	Object.defineProperty(Element.prototype, 'scrollLeft', {
		configurable: true,
		writable: true,
		value: currentScrollLeft,
	})

	const host = document.createElement('div')
	document.body.appendChild(host)
	const app = createApp({
		setup() {
			provide('bridgeId', 'bridge-1')
			provide('path', 'page-path')
			provide('page-path', { id: 'module-1' })
			if (afterStyleSync) provide('dimina-after-style-sync', afterStyleSync)
			return () => h(ScrollView, getProps(), slot)
		},
	})
	mounted.push({ app, host })
	app.mount(host)
	const element = host.querySelector('.dd-scroll-view')
	return { app, host, element, scrollToSpy }
}

afterEach(() => {
	let firstCleanupError
	for (const { app, host } of mounted.splice(0)) {
		try {
			app.unmount()
		}
		catch (error) {
			firstCleanupError ??= error
		}
		try {
			host.remove()
		}
		catch (error) {
			firstCleanupError ??= error
		}
	}

	for (const [prop, original] of [['scrollTo', originalScrollTo], ['scrollTop', originalScrollTop], ['scrollLeft', originalScrollLeft]]) {
		if (original) {
			Object.defineProperty(Element.prototype, prop, original)
		}
		else {
			delete Element.prototype[prop]
		}
	}

	if (firstCleanupError) throw firstCleanupError instanceof Error ? firstCleanupError : new Error(String(firstCleanupError))
})

describe('ScrollView programmatic scroll behavior', () => {
	it('jumps instantly instead of animating when scroll-with-animation is not enabled', async () => {
		const scrollTop = ref(0)
		const { scrollToSpy } = mountScrollView(() => ({ scrollY: true, scrollTop: scrollTop.value }))
		scrollToSpy.mockClear()

		scrollTop.value = 500
		await nextTick()

		expect(scrollToSpy).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'instant' }))
	})

	it('animates when scroll-with-animation is explicitly enabled', async () => {
		const scrollTop = ref(0)
		const { scrollToSpy } = mountScrollView(() => ({ scrollY: true, scrollWithAnimation: true, scrollTop: scrollTop.value }))
		scrollToSpy.mockClear()

		scrollTop.value = 500
		await nextTick()

		expect(scrollToSpy).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'smooth' }))
	})

	it('jumps instantly to the initial scroll position on mount when scroll-with-animation is not enabled', () => {
		const { scrollToSpy } = mountScrollView(() => ({
			scrollX: true,
			scrollY: true,
			scrollTop: 120,
			scrollLeft: 40,
		}))

		expect(scrollToSpy).toHaveBeenCalledTimes(1)
		expect(scrollToSpy).toHaveBeenCalledWith({ top: 120, left: 40, behavior: 'instant' })
	})

	it('animates to the initial scroll position on mount when scroll-with-animation is enabled', () => {
		const { scrollToSpy } = mountScrollView(() => ({
			scrollX: true,
			scrollY: true,
			scrollTop: 120,
			scrollLeft: 40,
			scrollWithAnimation: true,
		}))

		expect(scrollToSpy).toHaveBeenCalledTimes(1)
		expect(scrollToSpy).toHaveBeenCalledWith({ top: 120, left: 40, behavior: 'smooth' })
	})

	it('does not call scrollTo on mount when neither scroll-top nor scroll-left is set', () => {
		const { scrollToSpy } = mountScrollView(() => ({ scrollX: true, scrollY: true }))

		expect(scrollToSpy).not.toHaveBeenCalled()
	})

	it('preserves the disabled axis when both offsets are provided', async () => {
		const offset = ref(80)
		const { scrollToSpy } = mountScrollView(
			() => ({ scrollX: true, scrollLeft: offset.value, scrollTop: 30 }),
			{ currentScrollTop: 12 },
		)
		expect(scrollToSpy).toHaveBeenCalledWith({ left: 80, top: 12, behavior: 'instant' })
		offset.value = 100
		await nextTick()
		expect(scrollToSpy).toHaveBeenLastCalledWith({ left: 100, top: 12, behavior: 'instant' })
	})

	it('does not replay the other axis after the user has scrolled it', async () => {
		const positions = ref({ scrollTop: 10, scrollLeft: 20 })
		const { element, scrollToSpy } = mountScrollView(() => ({ scrollX: true, scrollY: true, ...positions.value }))
		element.scrollLeft = 135
		positions.value.scrollTop = 60
		await nextTick()
		expect(scrollToSpy).toHaveBeenLastCalledWith({ top: 60, left: 135, behavior: 'instant' })

		element.scrollTop = 85
		positions.value.scrollLeft = 40
		await nextTick()
		expect(scrollToSpy).toHaveBeenLastCalledWith({ top: 85, left: 40, behavior: 'instant' })
	})

	it('applies changed offsets after child inline styles have been restored', async () => {
		const top = ref(10)
		const { element, scrollToSpy } = mountScrollView(() => ({ scrollY: true, scrollTop: top.value }), {
			slot: () => withDirectives(h('div', { id: 'child' }), [[inlineStyleDirective, `height: ${top.value * 10}px`]]),
		})
		const measured = []
		scrollToSpy.mockImplementation(() => measured.push(element.querySelector('#child').style.height))
		top.value = 60
		await nextTick()
		expect(measured).toEqual(['600px'])
	})

	it.each(['goal', '#goal', '.destination'])('measures %s inside the content after styles and prioritizes it over initial offsets', (scrollIntoView) => {
		const pending = []
		const { element, scrollToSpy } = mountScrollView(() => ({
			scrollX: true, scrollY: true, scrollTop: 10, scrollLeft: 20, scrollIntoView,
			scrollIntoViewOffset: -5, scrollWithAnimation: true,
		}), { afterStyleSync: callback => pending.push(callback) })

		expect(scrollToSpy).not.toHaveBeenCalled()
		const content = element.querySelector('.dd-scroll-view-content')
		const target = document.createElement('div')
		target.id = 'goal'
		target.className = 'destination'
		content.appendChild(target)
		// Exclude the scroll-view host's border and padding from the target offset.
		content.getBoundingClientRect = () => ({ left: 19, top: 12 })
		target.getBoundingClientRect = () => ({ left: 119, top: 72 })
		for (const measure of pending) measure()
		expect(scrollToSpy).toHaveBeenCalledTimes(1)
		expect(scrollToSpy).toHaveBeenCalledWith({ left: 95, top: 55, behavior: 'smooth' })
	})

	it('keeps explicit offsets if a target is missing or malformed', async () => {
		const id = ref('#missing')
		const { scrollToSpy } = mountScrollView(() => ({ scrollX: true, scrollLeft: 40, scrollIntoView: id.value }))
		expect(scrollToSpy).toHaveBeenCalledWith({ top: 0, left: 40, behavior: 'instant' })
		id.value = '[invalid'
		await nextTick()
		expect(scrollToSpy).toHaveBeenCalledTimes(1)
	})

	it('keeps the current scroll-left when only scroll-top is set on mount', () => {
		const { scrollToSpy } = mountScrollView(
			() => ({ scrollY: true, scrollTop: 120 }),
			{ currentScrollLeft: 77 },
		)

		expect(scrollToSpy).toHaveBeenCalledTimes(1)
		expect(scrollToSpy).toHaveBeenCalledWith({ top: 120, left: 77, behavior: 'instant' })
	})

	it('keeps the current scroll-top when only scroll-left is set on mount', () => {
		const { scrollToSpy } = mountScrollView(
			() => ({ scrollX: true, scrollLeft: 40 }),
			{ currentScrollTop: 88 },
		)

		expect(scrollToSpy).toHaveBeenCalledTimes(1)
		expect(scrollToSpy).toHaveBeenCalledWith({ top: 88, left: 40, behavior: 'instant' })
	})

	it('cancels a pull-to-refresh gesture once the container has moved away from the top mid-touch', () => {
		// A smooth initial/programmatic scroll can still be animating away from
		// the top when touchstart samples scrollTop<=0. touchstart happens while
		// the container still reads scrollTop 0 (the sentinel default); the
		// animation is simulated to progress by the time touchmove fires.
		window.__message = { send: vi.fn() }

		const { element } = mountScrollView(() => ({
			scrollY: true,
			refresherEnabled: true,
			bindrefresherpulling: 'onPulling',
			bindrefresherrefresh: 'onRefresh',
		}))

		const touchStart = new Event('touchstart')
		Object.defineProperty(touchStart, 'touches', { value: [{ clientY: 100 }] })
		element.dispatchEvent(touchStart)

		element.scrollTop = 50

		const touchMove = new Event('touchmove')
		Object.defineProperty(touchMove, 'touches', { value: [{ clientY: 300 }] })
		element.dispatchEvent(touchMove)

		const touchEnd = new Event('touchend')
		Object.defineProperty(touchEnd, 'touches', { value: [] })
		Object.defineProperty(touchEnd, 'changedTouches', { value: [] })
		element.dispatchEvent(touchEnd)

		const methodNames = window.__message.send.mock.calls.map(([message]) => message.body.methodName)
		expect(methodNames).not.toContain('onPulling')
		expect(methodNames).not.toContain('onRefresh')
	})

	it('aborts an already-started refresher gesture once the container leaves the top', () => {
		window.__message = { send: vi.fn() }

		const { element } = mountScrollView(() => ({
			scrollY: true,
			refresherEnabled: true,
			bindrefresherpulling: 'onPulling',
			bindrefresherrefresh: 'onRefresh',
			bindrefresherabort: 'onAbort',
		}))

		const touchStart = new Event('touchstart')
		Object.defineProperty(touchStart, 'touches', { value: [{ clientY: 100 }] })
		element.dispatchEvent(touchStart)

		// still at the top: this move is a legitimate pull, so onPulling fires
		const firstMove = new Event('touchmove')
		Object.defineProperty(firstMove, 'touches', { value: [{ clientY: 150 }] })
		element.dispatchEvent(firstMove)

		// the container has since scrolled away from the top mid-gesture
		element.scrollTop = 50

		const secondMove = new Event('touchmove')
		Object.defineProperty(secondMove, 'touches', { value: [{ clientY: 200 }] })
		element.dispatchEvent(secondMove)

		const touchEnd = new Event('touchend')
		Object.defineProperty(touchEnd, 'touches', { value: [] })
		Object.defineProperty(touchEnd, 'changedTouches', { value: [] })
		element.dispatchEvent(touchEnd)

		const methodNames = window.__message.send.mock.calls.map(([message]) => message.body.methodName)
		expect(methodNames).toContain('onPulling')
		expect(methodNames.filter(name => name === 'onAbort')).toHaveLength(1)
		expect(methodNames).not.toContain('onRefresh')
	})
})
