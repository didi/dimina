import { beforeEach, describe, expect, it, vi } from 'vitest'
import { callback } from '@dimina/common'

vi.mock('@/api/common', () => ({ invokeAPI: vi.fn() }))

import { invokeAPI } from '@/api/common'
import { request } from '../src/api/core/network/request/index.js'

function dispatched(options) {
	request(options)
	return vi.mocked(invokeAPI).mock.calls.at(-1)[1]
}

describe('request query parameters (#341)', () => {
	beforeEach(() => {
		vi.mocked(invokeAPI).mockReset()
		for (const id of Object.keys(callback.callbacks)) callback.remove(id)
	})

	it.each([undefined, 'GET', 'get'])('serializes object data for method %s before invoking the host', (method) => {
		const params = dispatched({
			url: 'https://example.com/GetEmployeeBill', method,
			data: { dateBegin: '2026-09', transType: '20,30,40', pageIndex: 1, pageSize: 10 },
		})
		expect(params.url).toBe('https://example.com/GetEmployeeBill?dateBegin=2026-09&transType=20%2C30%2C40&pageIndex=1&pageSize=10')
		expect(params).not.toHaveProperty('data')
		expect(params.method).toBe('GET')
	})

	it.each([
		['https://example.com/api?old=a%2Cb#section?x', 'https://example.com/api?old=a%2Cb&key=value#section?x'],
		['https://example.com/api#section', 'https://example.com/api?key=value#section'],
		['https://example.com/api?', 'https://example.com/api?key=value'],
		['https://example.com/api?old=1&', 'https://example.com/api?old=1&key=value'],
	])('appends to %s without rewriting existing query or fragment', (url, expected) => {
		expect(dispatched({ url, data: { key: 'value' } }).url).toBe(expected)
	})

	it('uses JSON values for GET arrays and objects while retaining ordinary scalars and omission of nullish keys', () => {
		const params = dispatched({ url: 'https://example.com', data: {
			'a &': '中文 +#=?%', list: ['20,30', null, undefined, 0, false, ''],
			empty: [], nested: { x: ['甲'] }, absent: undefined, nil: null, zero: 0, bool: false, blank: '',
		} })
		expect(params.url).toBe('https://example.com?a%20%26=%E4%B8%AD%E6%96%87%20%2B%23%3D%3F%25&list=%5B%2220%2C30%22%2Cnull%2Cnull%2C0%2Cfalse%2C%22%22%5D&empty=%5B%5D&nested=%7B%22x%22%3A%5B%22%E7%94%B2%22%5D%7D&zero=0&bool=false&blank=')
	})

	it.each(['DELETE', 'delete', 'POST', 'PUT', 'PATCH', 'HEAD'])('preserves %s payload in body instead of rewriting URL (WeChat parity)', (method) => {
		const options = { url: 'https://example.com', method, data: { key: 'value', ids: [1, 2] } }
		const params = dispatched(options)
		expect(params.url).toBe('https://example.com')
		expect(params.data).toEqual({ key: 'value', ids: [1, 2] })
	})

	it.each([{}, { nil: null, absent: undefined }])('removes empty object payload %j without appending a separator', (data) => {
		const params = dispatched({ url: 'https://example.com/api#fragment', data })
		expect(params.url).toBe('https://example.com/api#fragment')
		expect(params).not.toHaveProperty('data')
	})

	it('uses only own enumerable keys', () => {
		const data = Object.assign(Object.create({ inherited: 'no' }), { own: 'yes' })
		expect(dispatched({ url: 'https://example.com', data }).url).toBe('https://example.com?own=yes')
	})

	it('preserves caller options, callbacks, headers and the host return value', () => {
		const success = vi.fn()
		const header = Object.freeze({ Authorization: 'Bearer test' })
		const data = Object.freeze({ key: 'value' })
		const options = Object.freeze({ url: 'https://example.com', data, header, success, timeout: 1000 })
		const task = { abort: vi.fn() }
		vi.mocked(invokeAPI).mockReturnValue(task)
		expect(request(options)).toBe(task)
		expect(invokeAPI).toHaveBeenCalledWith('request', expect.objectContaining({
			url: 'https://example.com?key=value', method: 'GET', header, success: expect.any(String), timeout: 1000,
		}))
		const response = { errMsg: 'request:ok' }
		callback.invoke(invokeAPI.mock.lastCall[1].success, response)
		expect(success).toHaveBeenCalledExactlyOnceWith(response)
		expect(options.data).toBe(data)
		expect(options.url).toBe('https://example.com')
	})

	it.each(['POST', 'PUT', 'PATCH'])('preserves %s body data', (method) => {
		const options = { url: 'https://example.com', method, data: { key: 'value' } }
		expect(dispatched(options)).toMatchObject(options)
	})

	it.each([undefined, null, 'key=value'])('preserves non-object query payload %s', (data) => {
		const options = { url: 'https://example.com', method: 'GET', data }
		expect(dispatched(options)).toMatchObject(options)
	})
})
