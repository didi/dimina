import { afterEach, describe, expect, it, vi } from 'vitest'
import {
	enableRpxPixelConversion,
	getRpxReferenceValues,
	isRpxPixelConversionEnabled,
	replaceRpxLengths,
	rpxReference,
	rpxVariableName,
} from '../src/core/rpx'
import { transformRpx } from '../src/core/utils'

function createRenderDocument(clientWidth, userAgent, devicePixelRatio = 2) {
	const properties = new Map()
	const root = { clientWidth, style: { setProperty: (key, value) => properties.set(key, value) } }
	const view = Object.assign(new EventTarget(), {
		devicePixelRatio,
		document: { documentElement: root },
		innerWidth: 800,
		navigator: { userAgent },
	})
	view.document.defaultView = view
	vi.stubGlobal('document', view.document)
	return { getPixels: value => properties.get(rpxVariableName(value)), root, view }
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

	it('updates both static and dynamic lengths against the logical viewport', () => {
		const { getPixels, root, view } = createRenderDocument(414, 'Desktop')
		const listen = vi.spyOn(view, 'addEventListener')

		expect(transformRpx('28rpx')).toBe('3.733333vw')
		enableRpxPixelConversion([1, 28, -16, 250, 0])
		enableRpxPixelConversion([28, 16])

		expect(isRpxPixelConversionEnabled()).toBe(true)
		expect(transformRpx('20rpx')).toBe(rpxReference(20))
		expect([1, 28, -16, 250, 0, 16, 20].map(getPixels)).toEqual([
			'1px', '15px', '-8px', '138px', '0px', '8px', '11px',
		])
		expect(listen).toHaveBeenCalledTimes(1)

		root.clientWidth = 375
		view.dispatchEvent(new Event('resize'))
		expect([28, 250, 20].map(getPixels)).toEqual(['14px', '125px', '10px'])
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
