import { afterEach, describe, expect, it, vi } from 'vitest'
import {
	disableRpxPixelConversion,
	enableRpxPixelConversion,
	getRpxReferenceValues,
	isRpxPixelConversionEnabled,
	replaceRpxLengths,
	rpxReference,
	rpxVariableName,
	subscribeRpxPixelConversion,
} from '../src/core/rpx'
import { transformRpx } from '../src/core/utils'

function createRenderDocument(clientWidth, userAgent, devicePixelRatio = 2) {
	const properties = new Map()
	const root = {
		clientWidth,
		style: {
			setProperty: (key, value) => properties.set(key, value),
			removeProperty: key => properties.delete(key),
		},
	}
	const view = Object.assign(new EventTarget(), {
		devicePixelRatio,
		document: { documentElement: root },
		innerWidth: 800,
		navigator: { userAgent },
	})
	view.document.defaultView = view
	vi.stubGlobal('document', view.document)
	return { getPixels: value => properties.get(rpxVariableName(value)), properties, root, view }
}

afterEach(() => vi.unstubAllGlobals())

describe('rpx pixel conversion', () => {
	it('changes CSS lengths without changing identifiers, strings, comments or URLs', () => {
		const css = `font-size:28rpx; margin:-16rpx +.5rpx; width:calc(100% - 20rpx); --name28rpx:20rpx;
font-family:font28rpx; content:"var(--dimina-rpx-value-100,1vw) 28rpx";
background:URL(")28rpx") url(16rpx); /* 20rpx */ color:#28rpx`
		const output = replaceRpxLengths(css, rpxReference)

		expect(output).toBe(`font-size:${rpxReference(28)}; margin:${rpxReference(-16)} ${rpxReference(0.5)}; width:calc(100% - ${rpxReference(20)}); --name28rpx:${rpxReference(20)};
font-family:font28rpx; content:"var(--dimina-rpx-value-100,1vw) 28rpx";
background:URL(")28rpx") url(16rpx); /* 20rpx */ color:#28rpx`)
		expect(getRpxReferenceValues(output)).toEqual([28, -16, 0.5, 20])
	})

	it('updates static and dynamic lengths without retaining dynamic values', () => {
		const { getPixels, properties, root, view } = createRenderDocument(414, 'Desktop')
		const getViewportWidth = vi.fn(() => 414)
		Object.defineProperty(root, 'clientWidth', { get: getViewportWidth })
		enableRpxPixelConversion([1, 28, -16, 250, 0])

		expect(isRpxPixelConversionEnabled()).toBe(true)
		expect([1, 28, -16, 250, 0].map(getPixels)).toEqual(['1px', '15px', '-8px', '138px', '0px'])
		expect(transformRpx('width:calc(100% - 20rpx);margin:-16rpx 1rpx')).toBe('width:calc(100% - 11px);margin:-8px 1px')
		for (let sample = 1; sample <= 1000; sample++) {
			expect(transformRpx(`${28 + sample / 10000}rpx`)).toBe('15px')
		}
		expect(properties.size).toBe(5)
		expect(getViewportWidth).toHaveBeenCalledTimes(1)

		getViewportWidth.mockReturnValue(375)
		view.dispatchEvent(new Event('resize'))
		expect([28, 250].map(getPixels)).toEqual(['14px', '125px'])
		expect(transformRpx('20rpx')).toBe('10px')
		expect(properties.size).toBe(5)
		expect(getViewportWidth).toHaveBeenCalledTimes(2)
	})

	it('replaces static values and notifies only for format or viewport changes', () => {
		const { getPixels, properties, root, view } = createRenderDocument(414, 'Desktop')
		root.style.setProperty('--example', 'retained')
		const listen = vi.spyOn(view, 'addEventListener')
		const lengths = []
		const unsubscribe = subscribeRpxPixelConversion(() => lengths.push(transformRpx('28rpx')))

		expect(transformRpx('28rpx')).toBe('3.733333vw')
		view.dispatchEvent(new Event('resize'))
		expect(lengths).toEqual([])
		enableRpxPixelConversion([28, 250])
		enableRpxPixelConversion([28, 16])
		expect([28, 250, 16].map(getPixels)).toEqual(['15px', undefined, '8px'])
		expect(lengths).toEqual(['15px'])
		expect(listen).toHaveBeenCalledTimes(1)

		root.clientWidth = 375
		view.dispatchEvent(new Event('resize'))
		disableRpxPixelConversion()
		expect(isRpxPixelConversionEnabled()).toBe(false)
		expect(lengths).toEqual(['15px', '14px', '3.733333vw'])
		expect([...properties]).toEqual([['--example', 'retained']])

		unsubscribe()
		enableRpxPixelConversion([28])
		expect(getPixels(28)).toBe('14px')
		expect(lengths).toEqual(['15px', '14px', '3.733333vw'])
	})

	it('refreshes rpx when a scrollbar changes the root width without a window resize', () => {
		const { getPixels, root, view } = createRenderDocument(414, 'Desktop')
		view.innerWidth = 414
		const observe = vi.fn()
		const disconnect = vi.fn()
		let notify
		view.ResizeObserver = class {
			constructor(callback) {
				notify = callback
			}

			observe = observe
			disconnect = disconnect
		}
		const frames = new Map()
		let nextFrame = 0
		view.requestAnimationFrame = (callback) => {
			frames.set(++nextFrame, callback)
			return nextFrame
		}
		view.cancelAnimationFrame = id => frames.delete(id)
		const runFrames = () => {
			const callbacks = [...frames.values()]
			frames.clear()
			for (const callback of callbacks) callback()
		}
		const lengths = []
		const unsubscribe = subscribeRpxPixelConversion(() => lengths.push(transformRpx('250rpx')))
		enableRpxPixelConversion([250])
		expect(getPixels(250)).toBe('138px')

		root.clientWidth = 394
		notify?.()
		notify?.()
		expect(frames.size).toBe(1)
		runFrames()
		expect(getPixels(250)).toBe('131px')
		expect(transformRpx('250rpx')).toBe('131px')
		expect(lengths).toEqual(['138px', '131px'])
		expect(observe).toHaveBeenCalledExactlyOnceWith(root)

		notify()
		runFrames()
		expect(lengths).toEqual(['138px', '131px'])
		notify()
		disableRpxPixelConversion()
		expect(disconnect).toHaveBeenCalledTimes(1)
		notify()
		expect(frames.size).toBe(0)
		expect(getPixels(250)).toBeUndefined()

		enableRpxPixelConversion([250])
		expect(observe).toHaveBeenCalledTimes(2)
		root.clientWidth = 414
		notify()
		runFrames()
		expect(getPixels(250)).toBe('138px')
		expect(lengths).toEqual(['138px', '131px', '33.333333vw', '131px', '138px'])
		disableRpxPixelConversion()
		unsubscribe()
	})

	it('resolves viewport fallbacks and updates the minimum when a hidden frame becomes visible', () => {
		const { getPixels, root, view } = createRenderDocument(0, 'iPhone')
		view.innerWidth = 0
		const lengths = []
		const unsubscribe = subscribeRpxPixelConversion(() => lengths.push(transformRpx('1rpx')))
		enableRpxPixelConversion([1])
		expect(getPixels(1)).toBeUndefined()

		root.clientWidth = 414
		view.dispatchEvent(new Event('resize'))
		expect(getPixels(1)).toBe('0.5px')
		view.devicePixelRatio = 1
		view.dispatchEvent(new Event('resize'))
		expect(getPixels(1)).toBe('1px')
		expect(lengths).toEqual(['0.133333vw', '0.5px', '1px'])
		unsubscribe()
	})

	it('keeps mode and iOS minimums scoped to their render document', () => {
		const retina = createRenderDocument(414, 'iPhone')
		enableRpxPixelConversion([1, -1, 0])
		expect([1, -1, 0].map(retina.getPixels)).toEqual(['0.5px', '-0.5px', '0px'])

		const singleDensity = createRenderDocument(414, 'iPhone', 1)
		expect(isRpxPixelConversionEnabled()).toBe(false)
		enableRpxPixelConversion([1])
		expect(singleDensity.getPixels(1)).toBe('1px')
	})
})
