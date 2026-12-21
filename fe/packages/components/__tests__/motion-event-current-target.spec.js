/** @vitest-environment jsdom */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, provide, ref } from 'vue'
import MovableArea from '../src/component/movable-area/MovableArea.vue'
import MovableView from '../src/component/movable-view/MovableView.vue'
import Progress from '../src/component/progress/Progress.vue'
import ScrollView from '../src/component/scroll-view/ScrollView.vue'
import Swiper from '../src/component/swiper/Swiper.vue'
import SwiperItem from '../src/component/swiper-item/SwiperItem.vue'

const mounts = []

function mount(render) {
	const host = document.body.appendChild(document.createElement('div'))
	const app = createApp({
		setup() {
			provide('bridgeId', 'bridge')
			provide('path', 'page')
			provide('page', { id: 'module' })
			return render
		},
	})
	app.mount(host)
	mounts.push({ app, host })
	return host
}

function sentEvent(methodName) {
	const messages = window.__message.send.mock.calls.filter(([message]) => message.body.methodName === methodName)
	expect(messages).toHaveLength(1)
	return messages[0][0].body.event
}

function identify(id) {
	return { id, 'data-owner': id }
}

function target(id) {
	return { id, dataset: { owner: id } }
}

beforeEach(() => {
	vi.useFakeTimers()
	vi.stubGlobal('ResizeObserver', class {
		observe() {}
		disconnect() {}
	})
	window.__message = { send: vi.fn(), invoke: vi.fn(), on: vi.fn(), off: vi.fn() }
})

afterEach(() => {
	for (const { app, host } of mounts.splice(0)) {
		app.unmount()
		host.remove()
	}
	vi.useRealTimers()
	vi.unstubAllGlobals()
})

it('dispatches change, transition, and animationfinish from the swiper', async () => {
	const attrs = ref({ ...identify('before'), current: 0 })
	const host = mount(() => h(Swiper, {
		...attrs.value,
		bindchange: 'change',
		bindtransition: 'transition',
		bindanimationfinish: 'finish',
	}, () => [h(SwiperItem, { itemId: 'first' }), h(SwiperItem, { itemId: 'second' })]))
	await nextTick()
	attrs.value = { ...identify('swiper'), current: 1 }
	await nextTick()
	await vi.advanceTimersByTimeAsync(20)
	host.querySelector('.dd-swiper-slide-frame').dispatchEvent(new Event('transitionend'))

	const owner = target('swiper')
	const slide = { current: 1, currentItemId: 'second', source: '' }
	expect(sentEvent('change')).toMatchObject({ target: owner, currentTarget: owner, detail: slide })
	expect(sentEvent('transition')).toMatchObject({ target: owner, currentTarget: owner, detail: { dx: 0, dy: 0 } })
	expect(sentEvent('finish')).toMatchObject({ target: owner, currentTarget: owner, detail: slide })
})

it('dispatches programmatic refresher events from the scroll-view and restores the last distance', async () => {
	const attrs = ref({ ...identify('before'), refresherTriggered: false })
	const host = mount(() => h(ScrollView, {
		...attrs.value,
		scrollY: true,
		refresherEnabled: true,
		bindrefresherrefresh: 'refresh',
		bindrefresherrestore: 'restore',
		bindscroll: 'scroll',
	}))
	attrs.value = { ...identify('refreshing'), refresherTriggered: true }
	await nextTick()
	attrs.value = { ...identify('restored'), refresherTriggered: false }
	await nextTick()
	host.firstElementChild.dispatchEvent(new Event('scroll'))

	const refreshOwner = target('refreshing')
	const restoreOwner = target('restored')
	expect(sentEvent('restore').detail).toEqual({ dy: 45 })
	expect(sentEvent('refresh')).toMatchObject({ target: refreshOwner, currentTarget: refreshOwner, detail: { dy: 45 } })
	expect(sentEvent('restore')).toMatchObject({ target: restoreOwner, currentTarget: restoreOwner })
	expect(sentEvent('scroll').currentTarget).toMatchObject(target('restored'))
})

it('keeps a disabled scroll-view refresher inactive when its triggered flag changes', async () => {
	const triggered = ref(false)
	mount(() => h(ScrollView, {
		refresherEnabled: false, refresherTriggered: triggered.value,
		bindrefresherrefresh: 'refresh', bindrefresherrestore: 'restore',
	}))
	triggered.value = true
	await nextTick()
	triggered.value = false
	await nextTick()
	expect(window.__message.send).not.toHaveBeenCalled()
})

it('keeps the scroll-view refresher pull distance separate from raw touch coordinates', async () => {
	const triggered = ref(false)
	const root = mount(() => h(ScrollView, {
		...identify('scroll'), scrollY: true, refresherEnabled: true, refresherTriggered: triggered.value,
		bindrefresherpulling: 'pulling', bindrefresherrefresh: 'refresh', bindrefresherrestore: 'restore',
	})).firstElementChild
	const touch = (type, touches) => root.dispatchEvent(Object.assign(new Event(type), { touches, pageX: 10, pageY: 20 }))
	touch('touchstart', [{ clientY: 0 }])
	touch('touchmove', [{ clientY: 75 }])
	touch('touchend', [])
	triggered.value = true
	await nextTick()
	triggered.value = false
	await nextTick()
	for (const type of ['pulling', 'refresh', 'restore']) {
		const event = sentEvent(type)
		expect(event.detail).toEqual({ dy: 75 })
		expect(event).toMatchObject({ target: target('scroll'), currentTarget: target('scroll') })
	}
})

it('does not replace movable-view position with raw pointer coordinates when dispatching change', async () => {
	const host = mount(() => h(MovableArea, null, () => h(MovableView, {
		...identify('view'), direction: 'all', bindchange: 'change',
	})))
	await nextTick()
	const movable = host.querySelector('.dd-movable-view')
	movable.dispatchEvent(new MouseEvent('mousedown', { clientX: 5, clientY: 5 }))
	movable.dispatchEvent(new MouseEvent('mousemove', { clientX: 15, clientY: 20 }))
	await vi.advanceTimersByTimeAsync(20)

	expect(sentEvent('change')).toMatchObject({
		currentTarget: target('view'), target: target('view'), detail: { x: 0, y: 0, source: 'touch-out-of-bounds' },
	})
})

async function mountDraggable({ visible = ref(true), disabled = false, inertia = false, direction = 'all', inSwiper = false } = {}) {
	const area = () => h(MovableArea, null, () => visible.value && h(MovableView, {
		...identify('view'), direction, disabled, inertia, x: inSwiper ? 200 : 0,
		bindchange: 'change', bindtouchmove: 'move', bindtouchend: 'end', bindtouchcancel: 'cancel',
	}, () => h('span', identify('handle'))))
	const host = mount(() => inSwiper
		? h(Swiper, { bindchange: 'slide' }, () => [h(SwiperItem, null, area), h(SwiperItem)])
		: area())
	if (inSwiper) {
		Object.defineProperty(host.querySelector('.dd-swiper-slide-frame'), 'offsetWidth', { value: 300 })
		// Vue 过滤早于或等于父级监听器挂载时刻的冒泡事件，保证虚拟时钟中按下晚于挂载。
		vi.setSystemTime(Date.now() + 1)
	}
	host.querySelector('.dd-movable-area').getBoundingClientRect = () => ({ x: 0, y: 0, width: 300, height: 300 })
	const content = host.querySelector('.dd-movable-view-content')
	Object.defineProperties(content, { offsetWidth: { value: 50 }, offsetHeight: { value: 50 } })
	await nextTick()
	return host.querySelector('#handle')
}

function mouse(element, type, point, buttons = 1, button = 0) {
	const [clientX, clientY] = Array.isArray(point) ? point : [point, point]
	element.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX, clientY, buttons, button }))
}

it('waits for a 5px mouse move and then keeps tracking even inside that threshold', async () => {
	const handle = await mountDraggable()
	mouse(handle, 'mousedown', 25)
	mouse(document.body, 'mousemove', 29)
	await vi.advanceTimersByTimeAsync(20)
	expect(window.__message.send).not.toHaveBeenCalled()
	mouse(document.body, 'mousemove', 30)
	await vi.advanceTimersByTimeAsync(20)
	expect(sentEvent('change').detail).toMatchObject({ x: 5, y: 5 })
	window.__message.send.mockClear()
	mouse(document.body, 'mousemove', 26)
	mouse(document.body, 'mouseup', 26, 0)
	expect(sentEvent('change').detail).toMatchObject({ x: 1, y: 1 })
})

it.each(['vertical', 'none', 'horizontal', 'all'])('gives horizontal drags to the matching component for direction=%s', async (direction) => {
	const handle = await mountDraggable({ direction, inSwiper: true })
	mouse(handle, 'mousedown', [225, 25])
	mouse(document.body, 'mousemove', [125, 45])
	mouse(document.body, 'mouseup', [125, 45], 0)
	await nextTick()
	if (direction === 'vertical' || direction === 'none') {
		expect(sentEvent('slide').detail.current).toBe(1)
	}
	else {
		expect(sentEvent('change').detail).toMatchObject({ x: 100, y: direction === 'all' ? 20 : 0 })
	}
	expect(window.__message.send).toHaveBeenCalledTimes(2)
})

it.each(['vertical', 'horizontal'])('keeps inertia on the %s axis even after a diagonal drag', async (direction) => {
	const handle = await mountDraggable({ direction, inertia: true })
	const point = direction === 'vertical' ? [45, 125] : [125, 45]
	mouse(handle, 'mousedown', 25)
	mouse(document.body, 'mousemove', point)
	await vi.advanceTimersByTimeAsync(20)
	window.__message.send.mockClear()
	mouse(document.body, 'mouseup', point, 0)
	const { x, y, source } = sentEvent('change').detail
	expect(source).toBe('friction')
	expect(direction === 'vertical' ? x : y).toBe(0)
})

it('keeps the original direction decision when the touch moves across the other axis', async () => {
	const handle = await mountDraggable({ direction: 'vertical' })
	const touch = (type, touches) => handle.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), { touches }))
	touch('touchstart', [{ clientX: 25, clientY: 25 }])
	touch('touchmove', [{ clientX: 75, clientY: 35 }])
	touch('touchmove', [{ clientX: 75, clientY: 125 }])
	touch('touchend', [])
	expect(sentEvent('end').target).toMatchObject(target('handle'))
	expect(window.__message.send).toHaveBeenCalledTimes(1)
})

it('returns to the current slide on window blur and discards pending swiper frames', async () => {
	const handle = await mountDraggable({ direction: 'none', inSwiper: true })
	const frame = handle.closest('.dd-swiper-slide-frame')
	mouse(handle, 'mousedown', [225, 25])
	mouse(document.body, 'mousemove', [125, 25])
	await vi.advanceTimersByTimeAsync(20)
	expect(frame.style.transform).not.toBe('translateX(0%)')
	mouse(document.body, 'mousemove', [100, 25])
	window.dispatchEvent(new Event('blur'))
	await vi.advanceTimersByTimeAsync(20)
	expect(frame.style.transform).toBe('translateX(0%)')
	expect(sentEvent('cancel').target).toMatchObject(target('handle'))
	expect(window.__message.send).toHaveBeenCalledTimes(1)
})

it('flushes the last movable-view move before mouseup in the same frame (#456)', async () => {
	const handle = await mountDraggable()
	mouse(handle, 'mousedown', 25)
	mouse(document.body, 'mousemove', 75)
	mouse(document.body, 'mouseup', 75, 1, 2)
	mouse(document.body, 'mousemove', 125)
	mouse(document.body, 'mouseup', 125, 0)
	expect(sentEvent('change').detail).toEqual({ x: 100, y: 100, source: 'touch' })
	expect(sentEvent('end')).toMatchObject({ target: target('handle'), currentTarget: target('view') })
	mouse(document.body, 'mousemove', 200)
	await vi.advanceTimersByTimeAsync(20)
	expect(window.__message.send).toHaveBeenCalledTimes(2)
})

it.each(['blur', 'lost button'])('cancels a movable-view mouse drag without inertia on %s', async (reason) => {
	const handle = await mountDraggable({ inertia: true })
	mouse(handle, 'mousedown', 25, 2, 2)
	mouse(document.body, 'mousemove', 40, 2)
	mouse(document.body, 'mouseup', 40, 0, 2)
	expect(window.__message.send).not.toHaveBeenCalled()
	mouse(handle, 'mousedown', 25)
	mouse(document.body, 'mousemove', 65)
	await vi.advanceTimersByTimeAsync(20)
	expect(sentEvent('change').detail).toMatchObject({ x: 40, y: 40 })
	window.__message.send.mockClear()
	mouse(document.body, 'mousemove', 95)
	if (reason === 'blur') window.dispatchEvent(new Event('blur'))
	else mouse(document.body, 'mousemove', 70, 0)
	mouse(document.body, 'mousemove', 125)
	mouse(document.body, 'mouseup', 125, 0)
	await vi.advanceTimersByTimeAsync(20)
	expect(sentEvent('cancel')).toMatchObject({ target: target('handle'), currentTarget: target('view') })
	expect(window.__message.send).toHaveBeenCalledTimes(1)
})

it('discards pending drag work when movable-view unmounts', async () => {
	const visible = ref(true)
	const handle = await mountDraggable({ visible })
	mouse(handle, 'mousedown', 25)
	mouse(document.body, 'mousemove', 75)
	visible.value = false
	await nextTick()
	expect(handle.isConnected).toBe(false)
	mouse(document.body, 'mouseup', 100, 0)
	await vi.advanceTimersByTimeAsync(20)
	expect(window.__message.send).not.toHaveBeenCalled()
})

it('preserves the disabled movable-view event owner without moving it', async () => {
	const handle = await mountDraggable({ disabled: true })
	mouse(handle, 'mousedown', 25)
	mouse(document.body, 'mousemove', 125)
	mouse(document.body, 'mouseup', 125, 0)
	for (const name of ['move', 'end']) {
		expect(sentEvent(name)).toMatchObject({ target: target('handle'), currentTarget: target('view') })
	}
	expect(window.__message.send).toHaveBeenCalledTimes(2)
})

it('discards pending movements on touchcancel', async () => {
	const handle = await mountDraggable()
	const touch = (type, x) => handle.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), {
		touches: x === undefined ? [] : [{ clientX: x, clientY: x }],
	}))
	touch('touchstart', 25)
	touch('touchmove', 125)
	touch('touchcancel')
	await vi.advanceTimersByTimeAsync(20)
	expect(sentEvent('cancel').target).toMatchObject(target('handle'))
	expect(window.__message.send).toHaveBeenCalledTimes(1)
})

it('uses the movable-view as the scale event source and preserves forwarded raw touch metadata', () => {
	const host = mount(() => h(MovableArea, { ...identify('area'), scaleArea: true }, () => h(MovableView, {
		...identify('view'), scale: true, bindscale: 'scale', bindtouchstart: 'start', bindtouchend: 'end',
	})))
	const area = host.querySelector('.dd-movable-area')
	const mark = { owner: 'area' }
	vi.stubGlobal('__diminaEventInfo', (origin, listener) => {
		if (origin === area && listener === area) return { target: target('area'), currentTargetDataset: { owner: 'area' }, mark }
	})
	const twoTouches = distance => [{ clientX: 0, clientY: 0 }, { clientX: distance, clientY: 0 }]
	const fire = (type, touches) => area.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { touches }))

	fire('touchstart', twoTouches(5))
	fire('touchmove', twoTouches(10))
	fire('touchend', [])

	expect(sentEvent('scale')).toMatchObject({ currentTarget: target('view'), target: target('view') })
	for (const method of ['start', 'end']) {
		expect(sentEvent(method)).toMatchObject({ currentTarget: target('view'), target: target('area'), mark })
	}
})

it('dispatches activeend from the progress even when its first tick completes synchronously', () => {
	mount(() => h(Progress, {
		...identify('progress'), 'data-extra-info': { count: 7 }, active: true, percent: 1, bindactiveend: 'end',
	}))

	const owner = { id: 'progress', dataset: { owner: 'progress', extraInfo: { count: 7 } } }
	expect(sentEvent('end')).toMatchObject({
		target: owner,
		currentTarget: owner,
		detail: { curPercent: 1 },
	})
})

it('reports the progress currentTarget when the timer finishes the animation', async () => {
	mount(() => h(Progress, { ...identify('progress'), active: true, percent: 2, duration: 1, bindactiveend: 'end' }))
	await vi.advanceTimersByTimeAsync(10)

	expect(sentEvent('end')).toMatchObject({ target: target('progress'), currentTarget: target('progress'), detail: { curPercent: 2 } })
})

it('lets a synchronous progress WXS handler read its dataset and handle the missing DOM', () => {
	const activeEnd = vi.fn(event => ({
		dataset: event.instance.getDataset(),
		style: event.instance.getComputedStyle(['width']),
	}))
	mount(() => h(Progress, {
		...identify('progress'), 'data-extra-info': { count: 7 }, active: true, percent: 1, bindactiveend: activeEnd,
	}))

	expect(activeEnd).toHaveBeenCalledTimes(1)
	expect(activeEnd).toHaveReturnedWith({ dataset: { owner: 'progress', extraInfo: { count: 7 } }, style: {} })
})

it('reports new progress attrs when an update finishes before the DOM is patched', async () => {
	const attrs = ref({ ...identify('before'), active: false, percent: 0 })
	const host = mount(() => h(Progress, { ...attrs.value, bindactiveend: 'end' }))
	expect(host.firstElementChild.id).toBe('before')

	attrs.value = { ...identify('after'), active: true, percent: 1 }
	await nextTick()

	expect(sentEvent('end')).toMatchObject({ target: target('after'), currentTarget: target('after'), detail: { curPercent: 1 } })
	expect(host.firstElementChild.id).toBe('after')
})
