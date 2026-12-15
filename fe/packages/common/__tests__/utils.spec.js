import { describe, expect, it } from 'vitest'
import { camelCaseToUnderscore, deepEqual, get, parsePath, set, toCamelCase, transformRpx } from '../src/core/utils'

describe('JSON value equality', () => {
	it.each([
		['empty values', [], {}],
		['matching enumerable values', [1], { 0: 1 }],
		['nested values', { payload: [] }, { payload: {} }],
	])('distinguishes arrays from objects with %s', (_name, arrayValue, objectValue) => {
		expect(deepEqual(arrayValue, objectValue)).toBe(false)
		expect(deepEqual(objectValue, arrayValue)).toBe(false)
	})

	it('keeps equal JSON arrays and objects equal', () => {
		expect(deepEqual([], [])).toBe(true)
		expect(deepEqual({}, {})).toBe(true)
		expect(deepEqual({ payload: [1, { label: 'same' }] }, { payload: [1, { label: 'same' }] })).toBe(true)
		expect(deepEqual([1, 2], [1, 3])).toBe(false)
	})
})

describe('自定义数据转换', () => {
	it('连字符写法会转换成驼峰写法', () => {
		expect(toCamelCase('element-type')).toEqual('elementType')
	})

	it('大写字符会自动转成小写字符', () => {
		expect(toCamelCase('elementType')).toEqual('elementtype')
	})
})

describe('组件名转下划线', () => {
	it('一个单词', () => {
		expect(camelCaseToUnderscore('Switch')).toEqual('switch')
	})

	it('两个单词', () => {
		expect(camelCaseToUnderscore('PickerView')).toEqual('picker-view')
	})

	it('三个单词', () => {
		expect(camelCaseToUnderscore('PickerViewColumn')).toEqual('picker-view-column')
	})
})

describe('path get/set', () => {
	it('gets nested values with dot and bracket paths', () => {
		const data = { a: { b: [{ c: 1 }] }, x: { 'y.z': 2 } }

		expect(get(data, 'a.b[0].c')).toBe(1)
		expect(get(data, ['x', 'y.z'])).toBe(2)
		expect(get(data, 'a.b[1].c')).toBeUndefined()
	})

	it('sets nested values and creates missing containers', () => {
		const data = {}

		set(data, 'a.b[0].c', 1)
		set(data, ['x', 'y.z'], 2)

		expect(data).toEqual({
			a: { b: [{ c: 1 }] },
			x: { 'y.z': 2 },
		})
	})
})

describe('rpx conversion', () => {
	it('keeps rpx independent from rem root font size', () => {
		expect(transformRpx('width:750rpx;margin-left:-7.5rpx;font-size:1rem'))
			.toBe('width:100vw;margin-left:-1vw;font-size:1rem')
	})

	it('converts rpx values without a leading zero', () => {
		expect(transformRpx('border-width:.5rpx;margin:-.5rpx +.5rpx'))
			.toBe('border-width:0.066667vw;margin:-0.066667vw 0.066667vw')
	})

	it('keeps URLs, strings, identifiers, custom properties, and hash tokens intact in viewport fallback mode', () => {
		const input = 'background:url(icon-24rpx.png);content:"10rpx";--my-10rpx:20rpx;font-family:foo10rpx;border:1RPX solid #10rpx;width:1e2rpx'
		expect(transformRpx(input))
			.toBe('background:url(icon-24rpx.png);content:"10rpx";--my-10rpx:2.666667vw;font-family:foo10rpx;border:0.133333vw solid #10rpx;width:13.333333vw')
	})
})

describe('parsePath', () => {
	it('keeps a question mark inside the query string', () => {
		expect(parsePath('pages/index/index', '../web/index?url=https://a.com/b?c=1'))
			.toBe('pages/web/index?url=https://a.com/b?c=1')
	})

	it('handles empty or undefined current paths without throwing or adding a leading slash', () => {
		expect(parsePath(undefined, '/pages/a/index')).toBe('pages/a/index')
		expect(parsePath('', 'pages/a/index')).toBe('pages/a/index')
		expect(parsePath('index', './sub')).toBe('sub')
	})
})
