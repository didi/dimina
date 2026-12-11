// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('@dimina/common', () => ({ isAndroid: true, isHarmonyOS: false, uuid: () => String(++sequence) }))
let sequence = 0
const { createNativeMap } = await import('../src/component/map/providers/native')
const { nativeMapLayout } = await import('../src/component/map/providers/native-layout')
let element, controller, handlers, sent
function bounds(node, left, top, width, height) {
	node.getBoundingClientRect = () => ({ left, top, width, height, right: left + width, bottom: top + height })
	Object.defineProperties(node, { clientWidth: { configurable: true, value: width }, clientHeight: { configurable: true, value: height } })
}
function reply(message, ok = true, data = {}) {
	handlers.get('mapResult')?.({ id: message.body.params.id, requestId: message.body.params.requestId, ok, data })
}
async function mount() {
	const promise = createNativeMap({ element, props: { scale: 12 }, emit: vi.fn(), signal: controller.signal, bridgeId: 'page-a' })
	const message = sent.find(item => item.body.name === 'mapMount')
	reply(message)
	return promise
}
function touchInput() {
	const dispatchTouch = vi.fn()
	window.DiminaNativeComponentBridge = { dispatchTouch }
	let hitTarget
	document.elementFromPoint = () => hitTarget
	return {
		fire(target, type, changedTouches, touches, timeStamp = 12) {
			hitTarget = target
			const event = new Event(type, { bubbles: true, cancelable: true })
			Object.defineProperties(event, {
				changedTouches: { value: changedTouches },
				touches: { value: touches },
				timeStamp: { value: timeStamp },
			})
			target.dispatchEvent(event)
			return event
		},
		events: () => dispatchTouch.mock.calls.map(([value]) => JSON.parse(value)),
	}
}
function point(identifier, clientX = 30, clientY = 50) {
	return { identifier, clientX, clientY, pageX: clientX, pageY: clientY }
}
function styledMapPage() {
	const page = document.createElement('div')
	page.className = 'map-page'
	page.style.backgroundColor = 'rgb(240, 230, 220)'
	document.body.appendChild(page)
	page.appendChild(element.parentElement)
	bounds(page, 0, 0, 480, 360)
	Object.defineProperties(page, {
		offsetWidth: { value: 480 },
		offsetHeight: { value: 360 },
	})
	const overlay = page.querySelector('button')
	overlay.style.backgroundColor = 'rgb(255, 0, 0)'
	return { page, overlay }
}
beforeEach(() => {
	document.body.innerHTML = '<div class="dd-map"><div id="surface"></div><button>overlay</button></div>'
	element = document.querySelector('#surface')
	bounds(element, 20, 40, 300, 200)
	controller = new AbortController()
	handlers = new Map(); sent = []
	window.__message = { invoke: message => sent.push(message), on: (type, handler) => handlers.set(type, handler), off: type => handlers.delete(type) }
	vi.stubGlobal('requestAnimationFrame', callback => setTimeout(callback, 0))
	vi.stubGlobal('cancelAnimationFrame', clearTimeout)
})
afterEach(() => { controller.abort(); vi.unstubAllGlobals(); delete window.DiminaNativeComponentBridge })

describe('Android native map composition', () => {
	it('makes room for a visible map in an opaque wrapper and retains the DOM overlay', async () => {
		const { page, overlay } = styledMapPage()
		const promise = createNativeMap({ element, props: {}, emit: vi.fn(), signal: controller.signal, bridgeId: 'page-a' })
		expect(getComputedStyle(page).backgroundColor).toBe('rgb(240, 230, 220)')
		reply(sent.at(-1), true, { nativeComponentBackend: { supportsPageBackground: true } })
		await Promise.resolve()
		const update = sent.at(-1)
		expect(update.body.name).toBe('mapUpdate')
		reply(update)
		const adapter = await promise

		expect(getComputedStyle(page).backgroundColor).toBe('rgba(0, 0, 0, 0)')
		expect(getComputedStyle(page).backgroundImage).toContain('linear-gradient(')
		expect(getComputedStyle(overlay).backgroundColor).toBe('rgb(255, 0, 0)')

		element.hidden = true
		await vi.waitFor(() => expect(sent.at(-1).body.params.hidden).toBe(true))
		expect(getComputedStyle(page).backgroundColor).toBe('rgb(240, 230, 220)')

		element.hidden = false
		await vi.waitFor(() => expect(sent.at(-1).body.params.hidden).toBe(false))
		expect(getComputedStyle(page).backgroundColor).toBe('rgba(0, 0, 0, 0)')

		page.style.backgroundColor = 'rgb(30, 40, 50)'
		await vi.waitFor(() => expect(getComputedStyle(page).backgroundImage).toContain('rgb(30, 40, 50)'))

		adapter.destroy()
		expect(getComputedStyle(page).backgroundColor).toBe('rgb(30, 40, 50)')
		expect(getComputedStyle(page).backgroundImage).not.toContain('linear-gradient(')
	})
	it('leaves a page wrapper alone when the backend does not advertise background support', async () => {
		const { page } = styledMapPage()
		const originalStyle = page.getAttribute('style')
		const adapter = await mount()
		expect(getComputedStyle(page).backgroundColor).toBe('rgb(240, 230, 220)')
		expect(page.getAttribute('style')).toBe(originalStyle)
		adapter.destroy()
		expect(page.getAttribute('style')).toBe(originalStyle)
	})
	it('only transfers page backgrounds after backend negotiation and restores them on abort', async () => {
		const style = document.createElement('style')
		style.textContent = 'body {background-color:#f8f8f8}'
		document.head.append(style)
		try {
			const promise = createNativeMap({ element, props: {}, emit: vi.fn(), signal: controller.signal, bridgeId: 'page-a' })
			expect(getComputedStyle(document.body).backgroundColor).toBe('rgb(248, 248, 248)')
			reply(sent.at(-1), true, { nativeComponentBackend: { supportsPageBackground: true } })
			await Promise.resolve()
			const update = sent.at(-1)
			expect(update.body.name).toBe('mapUpdate')
			expect(update.body.params.pageBackgroundColors).toEqual([0, -460552])
			expect(update.body.params.layoutOnly).toBe(true)
			reply(update)
			await promise
			expect(getComputedStyle(document.body).backgroundColor).toBe('rgba(0, 0, 0, 0)')
			style.textContent = 'body {background-color:red}'
			await vi.waitFor(() => expect(sent.at(-1).body.params.pageBackgroundColors).toEqual([0, -65536]))
			controller.abort()
			expect(getComputedStyle(document.body).backgroundColor).toBe('rgb(255, 0, 0)')
		} finally { style.remove() }
	})
	it('clips to scrolling ancestors without resizing the SDK view and hides clipped maps', () => {
		const parent = element.parentElement
		parent.style.overflowX = 'hidden'
		parent.style.overflowY = 'hidden'
		bounds(parent, 0, 70, 200, 100)
		const value = nativeMapLayout(element)
		expect(value.rect).toMatchObject({ width: 300, height: 200 })
		expect(value.clip).toEqual({ left: 0, top: 30, right: 180, bottom: 130 })
		expect(value.hidden).toBe(false)
		Object.defineProperty(parent, 'offsetWidth', { configurable: true, value: 100 })
		expect(nativeMapLayout(element).clip.right).toBe(300) // ancestor scaled to twice its layout width
		bounds(parent, 0, 300, 200, 100)
		expect(nativeMapLayout(element).hidden).toBe(true)
		parent.style.visibility = 'hidden'
		expect(nativeMapLayout(element).hidden).toBe(true)
	})
	it('uses the existing Android placeholder and correlates results before accepting commands', async () => {
		const adapter = await mount()
		const embed = element.querySelector('embed')
		expect(embed.type).toBe('application/view')
		expect(embed.getAttribute('comp_type')).toBe('native/map')
		expect(embed.dataset.diminaNativeId).toBe(sent[0].body.params.id)
		expect(embed.style.opacity).toBe('0')
		const result = adapter.invoke('getScale', {})
		const message = sent.at(-1)
		const resolved = vi.fn(); result.then(resolved)
		handlers.get('mapResult')({ id: 'other-map', requestId: message.body.params.requestId, ok: true })
		await Promise.resolve(); expect(resolved).not.toHaveBeenCalled()
		reply(message, true, { scale: 15 })
		expect(await result).toEqual({ scale: 15 })
		expect(message.body.bridgeId).toBe('page-a')
	})
	it('forwards a map gesture across element boundaries with original timing and no duplicate moves', async () => {
		await mount()
		const input = touchInput()
		const page = document.querySelector('button')
		const map = element.querySelector('embed')
		const first = point(10), second = point(20)
		const moved = [point(10, 20), point(20, 40)]
		expect(input.fire(map, 'touchstart', [first], [first], 10).defaultPrevented).toBe(true)
		input.fire(page, 'touchstart', [second], [first, second], 20)
		input.fire(map, 'touchmove', moved, moved, 30)
		input.fire(page, 'touchmove', moved, moved, 30)
		expect(input.fire(page, 'touchcancel', [point(30)], moved, 35).defaultPrevented).toBe(false)
		input.fire(page, 'touchend', [moved[1]], [moved[0]], 40)
		input.fire(map, 'touchend', [moved[0]], [], 50)
		const events = input.events()
		expect(events.map(event => event.action)).toEqual(['down', 'pointerDown', 'move', 'pointerUp', 'up'])
		expect(events.map(event => event.eventTime)).toEqual([10, 20, 30, 40, 50])
		expect(events[2].pointers.map(pointer => pointer.id)).toEqual([0, 1])
		for (const event of events) {
			expect(event).toMatchObject({
				targetType: 'native/map', dispatchTime: expect.any(Number),
				dispatchWallTime: expect.any(Number), timeOrigin: performance.timeOrigin,
			})
		}
	})
	it('leaves a gesture started outside the map with the page when a second finger lands on the map', async () => {
		await mount()
		const input = touchInput()
		const page = document.querySelector('button')
		const map = element.querySelector('embed')
		const first = point(10), second = point(20)
		expect(input.fire(page, 'touchstart', [first], [first]).defaultPrevented).toBe(false)
		expect(input.fire(map, 'touchstart', [second], [first, second]).defaultPrevented).toBe(false)
		expect(input.fire(page, 'touchmove', [first], [first, second]).defaultPrevented).toBe(false)
		input.fire(page, 'touchend', [first], [second])
		input.fire(map, 'touchend', [second], [])
		expect(input.events()).toEqual([])
	})
	it('recovers when a native placeholder is detached before the browser reports touchend', async () => {
		await mount()
		const input = touchInput()
		const map = element.querySelector('embed')
		const first = point(10), second = point(20)
		input.fire(map, 'touchstart', [first], [first])
		map.remove()

		const page = document.querySelector('button')
		expect(input.fire(page, 'touchstart', [second], [second]).defaultPrevented).toBe(false)
		input.fire(page, 'touchend', [second], [])
		const replacement = map.cloneNode()
		replacement.dataset.diminaNativeId = 'replacement'
		element.append(replacement)
		input.fire(replacement, 'touchstart', [first], [first])
		input.fire(replacement, 'touchend', [first], [])
		expect(input.events().map(event => [event.targetId, event.action])).toEqual([
			[map.dataset.diminaNativeId, 'down'], [map.dataset.diminaNativeId, 'cancel'],
			['replacement', 'down'], ['replacement', 'up'],
		])
	})
	it('recovers when a secondary finger lands on an overlay element that detaches before touchend', async () => {
		await mount()
		const input = touchInput()
		const map = element.querySelector('embed')
		const overlay = document.querySelector('button')
		const page = document.body.appendChild(document.createElement('button'))
		const first = point(10), second = point(20), third = point(30)

		expect(input.fire(map, 'touchstart', [first], [first], 10).defaultPrevented).toBe(true)
		expect(input.fire(overlay, 'touchstart', [second], [first, second], 20).defaultPrevented).toBe(true)
		// Overlay detaches while finger 2 is held; finger 2's touchend never reaches document.
		overlay.remove()
		input.fire(map, 'touchend', [first], [], 30)

		// Subsequent touches outside the map must belong to the page, not stay locked in the map gesture.
		expect(input.fire(page, 'touchstart', [third], [third], 40).defaultPrevented).toBe(false)
		input.fire(page, 'touchend', [third], [], 50)
		expect(input.events().map(event => event.action)).toEqual(['down', 'pointerDown', 'pointerUp', 'up'])
	})
	it('releases active touches when layout hides the map or the adapter is destroyed', async () => {
		const adapter = await mount()
		const input = touchInput()
		const map = element.querySelector('embed')
		const page = document.querySelector('button')
		const first = point(10), second = point(20)
		input.fire(map, 'touchstart', [first], [first])
		element.parentElement.hidden = true
		const hide = adapter.update({})
		reply(sent.at(-1))
		await hide
		expect(input.fire(page, 'touchstart', [second], [first, second]).defaultPrevented).toBe(false)
		input.fire(page, 'touchend', [second], [first])
		input.fire(map, 'touchend', [first], [])

		element.parentElement.hidden = false
		const show = adapter.update({})
		reply(sent.at(-1))
		await show
		input.fire(map, 'touchstart', [first], [first])
		adapter.destroy()
		expect(input.fire(page, 'touchstart', [second], [second]).defaultPrevented).toBe(false)
		input.fire(page, 'touchend', [second], [])
		const events = input.events()
		expect(events.map(event => event.action)).toEqual(['down', 'cancel', 'down', 'cancel'])
		for (const event of events.filter(event => event.action === 'cancel')) {
			expect(event.eventTime).toEqual(expect.any(Number))
			expect(event.eventTime).toBe(event.dispatchTime)
		}
	})
	it('rejects inflight work and removes subscriptions and the placeholder on disposal', async () => {
		const adapter = await mount()
		const request = adapter.invoke('getRegion', {})
		const rejection = expect(request).rejects.toThrow('destroyed')
		controller.abort(); adapter.destroy()
		await rejection
		expect(element.children).toHaveLength(0)
		expect(handlers.size).toBe(0)
		expect(sent.filter(message => message.body.name === 'mapUnmount')).toHaveLength(1)
	})
})

it('sends one sampled arc command with the local CSS viewport and preserves public arguments', async () => {
	const adapter = await mount()
	const args = { id: 0, start: { longitude: 1, latitude: 2 }, end: { longitude: 3, latitude: 2 }, angle: 45 }
	const pending = adapter.invoke('addArc', args)
	const message = sent.at(-1)
	expect(message.body.params.args).toMatchObject({ ...args, viewport: { width: 300, height: 200 } })
	expect(message.body.params.args.arcPoints[0]).toEqual(args.start)
	expect(message.body.params.args.arcPoints.at(-1)).toEqual(args.end)
	expect(args).not.toHaveProperty('arcPoints')
	reply(message)
	await pending
})
