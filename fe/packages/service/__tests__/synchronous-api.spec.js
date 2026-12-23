import { afterEach, describe, expect, it, vi } from 'vitest'
import { invokeSynchronousAPI } from '../src/core/synchronous-api'

const message = { type: 'invokeAPI', target: 'container', body: { name: 'getStorageSync', params: { key: 'value' } } }

afterEach(() => vi.unstubAllGlobals())

function configure(endpoint = 'http://127.0.0.1:9000/private/sync') {
	vi.stubGlobal('name', JSON.stringify({ synchronousApiUrl: endpoint }))
	vi.stubGlobal('location', { href: 'http://127.0.0.1:9000/private/service.js', origin: 'http://127.0.0.1:9000' })
}

describe('desktop Worker synchronous API transport', () => {
	it('leaves existing hosts and asynchronous calls on their original bridge', () => {
		vi.stubGlobal('name', '{}')
		expect(invokeSynchronousAPI(message)).toEqual({ handled: false })
		configure()
		expect(invokeSynchronousAPI({ ...message, body: { name: 'getStorage' } })).toEqual({ handled: false })
	})

	it.each([
		...['getStorageSync', 'canIUse', 'UDPSocket.send'].map(name => ({
			name, extBridge: true, params: { module: 'TestStorageModule', data: {} },
		})),
		{ name: 'UserModule_onSync', params: { evtId: 'UserModule_onSync', success: 'ext:1' } },
		{ name: 'UserModule_onSync', params: { evtId: 'UserModule_onSync' } },
	])('keeps extension event $name with $params off desktop sync', (body) => {
		configure()
		const xhr = vi.fn(class {
			status = 200
			responseText = '{"value":"built-in"}'
			open() {}
			setRequestHeader() {}
			send() {}
		})
		vi.stubGlobal('XMLHttpRequest', xhr)
		expect(invokeSynchronousAPI({ ...message, body })).toEqual({ handled: false })
		expect(xhr).not.toHaveBeenCalled()
	})

	it.each([
		message.body,
		{ ...message.body, extBridge: false, params: { key: 'value', module: 'telemetry' } },
	])('returns the synchronous host result for an ordinary call with $params', (body) => {
		configure()
		const open = vi.fn()
		const send = vi.fn()
		vi.stubGlobal('XMLHttpRequest', class {
			status = 200
			responseText = JSON.stringify({ value: { __diminaStorageResult: 1, record: { data: 'true', dataType: 'Boolean' } } })
			open = open
			setRequestHeader() {}
			send = send
		})
		expect(invokeSynchronousAPI({ ...message, body })).toEqual({ handled: true, value: { __diminaStorageResult: 1, record: { data: 'true', dataType: 'Boolean' } } })
		expect(open).toHaveBeenCalledWith('POST', 'http://127.0.0.1:9000/private/sync', false)
		expect(JSON.parse(send.mock.calls[0][0])).toEqual({ name: body.name, params: body.params })
	})

	it('throws host write failures instead of reporting a successful synchronous write', () => {
		configure()
		vi.stubGlobal('XMLHttpRequest', class {
			status = 400
			responseText = '{"error":"disk full"}'
			open() {}
			setRequestHeader() {}
			send() {}
		})
		expect(() => invokeSynchronousAPI(message)).toThrow('getStorageSync:fail disk full')
	})

	it('rejects cross-origin endpoints before creating an XMLHttpRequest', () => {
		configure('https://example.com/storage')
		const xhr = vi.fn()
		vi.stubGlobal('XMLHttpRequest', xhr)
		expect(() => invokeSynchronousAPI(message)).toThrow('same-origin')
		expect(xhr).not.toHaveBeenCalled()
	})
})

it.each(['UDPSocket.bind', 'UDPSocket.onListening', 'UDPSocket.send', 'TCPSocket.onConnect', 'TCPSocket.connect', 'canIUse'])('orders desktop %s with native subscriptions and returns the result synchronously', (name) => {
	configure()
	vi.stubGlobal('XMLHttpRequest', class {
		status = 200
		responseText = '{"value":12345}'
		open(_method, _url, async) { expect(async).toBe(false) }
		setRequestHeader() {}
		send() {}
	})
	expect(invokeSynchronousAPI({ ...message, body: { name, params: { socketId: 'udp' } } })).toEqual({ handled: true, value: 12345 })
})
