import http from 'node:http'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import * as proxyHandlers from '../src/services/request.js'

// Only replace target authorization: the production validator intentionally
// refuses loopback. HTTP, Axios, proxy serialization and callbacks stay real.
vi.mock('../../server/security.js', async (original) => ({
	...await original(),
	assertSafeTarget: async value => new URL(value),
}))
import { createProxyApp } from '../../server/index.js'
import { decodeRequestData } from '../../server/request-wire.js'

const bytes = Buffer.from([0, 255, 128, 195, 40, 13, 10])
let upstream; let proxy; let upstreamUrl; let proxyUrl; let received
let slowResponse, slowDisconnected
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => {
	resolve(`http://127.0.0.1:${server.address().port}`)
}))
const close = server => new Promise(resolve => server.close(resolve))

beforeAll(async () => {
	upstream = http.createServer(async (req, res) => {
		const chunks = []
		for await (const chunk of req) chunks.push(chunk)
		received = Buffer.concat(chunks)
		res.setHeader('Set-Cookie', ['a=1', 'b=2'])
		res.statusCode = req.url === '/binary' ? 503 : 200
		if (req.url === '/waiting') {
			slowResponse = res
			res.on('close', () => { slowDisconnected = true })
			res.write(bytes)
			return
		}
		if (req.url === '/unknown' || req.url === '/unknown-empty') {
			res.flushHeaders()
			res.end(req.url === '/unknown' ? bytes : undefined)
			return
		}
		res.end(req.url === '/binary' ? bytes : req.url === '/empty' ? '' : req.url === '/json' ? 'false' : 'not-json')
	})
	upstreamUrl = await listen(upstream)
	proxy = http.createServer(createProxyApp())
	proxyUrl = `${await listen(proxy)}/proxy`
})
afterAll(async () => { await Promise.all([close(upstream), close(proxy)]) })

function request(options, target = proxyUrl) {
	const events = []
	let returned
	const done = new Promise(resolve => {
		returned = proxyHandlers.createProxyRequestHandler(target).call({ createCallbackFunction: value => value }, {
			timeout: 5000,
			...options,
			success: result => events.push(['success', result]),
			fail: result => events.push(['fail', result]),
			complete: result => { events.push(['complete', result]); resolve(events) },
		})
	})
	expect(returned).toBeUndefined()
	return done
}

it('round trips arbitrary request and response bytes through the HTTP proxy on status 503', async () => {
	const backing = Uint8Array.from([99, ...bytes, 88])
	const events = await request({ url: `${upstreamUrl}/binary`, method: 'POST',
		data: new DataView(backing.buffer, 1, bytes.length), responseType: 'arraybuffer' })
	expect(received).toEqual(bytes)
	expect(events.map(([name]) => name)).toEqual(['success', 'complete'])
	const result = events[0][1]
	expect(result).toMatchObject({ errMsg: 'request:ok', statusCode: 503, cookies: ['a=1', 'b=2'] })
	expect(decodeRequestData(result.data)).toEqual(bytes)
	expect(events[1][1]).toBe(result)
})

it.each([['/json', false], ['/text', 'not-json']])('parses JSON or preserves invalid JSON text at %s', async (path, data) => {
	const events = await request({ url: upstreamUrl + path })
	expect(events[0]).toEqual(['success', expect.objectContaining({ data, errMsg: 'request:ok' })])
	expect(events[1][1]).toBe(events[0][1])
})

it('preserves empty binary responses and ignores a HEAD body', async () => {
	const events = await request({ url: `${upstreamUrl}/empty`, method: 'HEAD', data: 'ignored', responseType: 'ARRAYBUFFER' })
	expect(events[0][1].data).toEqual({ __diminaArrayBufferBase64: '' })
	expect(received.length).toBe(0)
})

it('returns proxy transport failures to fail and complete with one result', async () => {
	const events = await request({ url: 'invalid-url' })
	expect(events.map(([name]) => name)).toEqual(['fail', 'complete'])
	expect(events[0][1].errMsg).toMatch(/^request:fail /)
	expect(events[1][1]).toBe(events[0][1])
})

it('rejects malformed binary wire data before sending it upstream', () => {
	expect(() => decodeRequestData({ __diminaArrayBufferBase64: '!invalid' })).toThrow('Invalid binary request data')
})

it('delivers streamed request headers and bytes before its terminal callback', async () => {
	const events = []
	const result = await new Promise((resolve, reject) => {
		proxyHandlers.createProxyRequestHandler(proxyUrl).call({ createCallbackFunction: value => value }, {
			url: `${upstreamUrl}/binary`, responseType: 'arraybuffer', enableChunked: true,
			__diminaTaskId: 'streamed-request', __diminaTaskEvent: event => events.push(event),
			success: response => { events.push({ type: 'success' }); resolve(response) },
			fail: reject,
		})
	})
	expect(events[0]).toMatchObject({ type: 'headers', statusCode: 503, cookies: ['a=1', 'b=2'] })
	expect(events.at(-1)).toEqual({ type: 'success' })
	const chunks = events.filter(event => event.type === 'chunk').map(event => decodeRequestData(event.data))
	expect(Buffer.concat(chunks)).toEqual(bytes)
	expect(decodeRequestData(result.data)).toEqual(bytes)
})

it('downloads a non-2xx response as a local file with headers and byte progress', async () => {
	const create = proxyHandlers.createProxyDownloadHandler
	expect(create).toBeTypeOf('function')
	const events = []
	const save = vi.fn(async blob => {
		expect(Buffer.from(await blob.arrayBuffer())).toEqual(bytes)
		return { tempFilePath: 'blob:owned' }
	})
	const result = await new Promise((resolve, reject) => {
		create(proxyUrl).call({ createCallbackFunction: value => value, saveNetworkDownload: save }, {
			url: `${upstreamUrl}/binary`, __diminaTaskId: 'streamed-download',
			__diminaTaskEvent: event => events.push(event), success: resolve, fail: reject,
		})
	})
	expect(result).toEqual({ errMsg: 'downloadFile:ok', tempFilePath: 'blob:owned', statusCode: 503 })
	expect(events[0]).toMatchObject({ type: 'headers', statusCode: 503 })
	expect(events.at(-1)).toMatchObject({ type: 'progress', progress: 100, totalBytesWritten: bytes.length })
	expect(save).toHaveBeenCalledOnce()
})

it.each([['/unknown', bytes.length], ['/unknown-empty', 0]])('reports actual final size when %s has no content length', async (path, size) => {
	const progress = []
	const saveNetworkDownload = vi.fn(async (blob) => {
		expect(blob.size).toBe(size)
		return { tempFilePath: 'blob:owned' }
	})
	await new Promise((resolve, reject) => {
		proxyHandlers.createProxyDownloadHandler(proxyUrl).call({ createCallbackFunction: value => value, saveNetworkDownload }, {
			url: upstreamUrl + path,
			__diminaTaskId: path,
			__diminaTaskEvent: event => { if (event.type === 'progress') progress.push(event) },
			success: resolve,
			fail: reject,
		})
	})
	const interim = progress.slice(0, -1)
	if (size > 0) {
		expect(interim.length).toBeGreaterThan(0)
		for (const event of interim) expect(event).toMatchObject({ progress: 0, totalBytesExpectedToWrite: 0 })
	}
	else expect(interim).toEqual([])
	expect(progress.at(-1)).toEqual({ type: 'progress', progress: 100, totalBytesWritten: size, totalBytesExpectedToWrite: size })
})

it('cancels the upstream transport while a chunked response is still pending', async () => {
	slowDisconnected = false
	const success = vi.fn(), fail = vi.fn(), complete = vi.fn(), cleanup = vi.fn()
	const chunks = []
	let controller
	const chunk = vi.fn((event) => {
		if (event.type !== 'chunk') return
		chunks.push(decodeRequestData(event.data))
		if (Buffer.concat(chunks).length >= bytes.length) controller.abort()
	})
	try {
		proxyHandlers.createProxyRequestHandler(proxyUrl).call({
			createCallbackFunction: value => value,
			trackNetworkTask(id, transport) { expect(id).toBe('abort-request'); controller = transport; return cleanup },
		}, {
			url: `${upstreamUrl}/waiting`, enableChunked: true, __diminaTaskId: 'abort-request',
			__diminaTaskEvent: chunk, success, fail, complete,
		})
		await vi.waitFor(() => expect(slowDisconnected).toBe(true))
		expect(Buffer.concat(chunks)).toEqual(bytes)
		expect(success).not.toHaveBeenCalled()
		expect(fail).not.toHaveBeenCalled()
		expect(complete).not.toHaveBeenCalled()
		expect(cleanup).toHaveBeenCalledOnce()
	}
	finally { slowResponse?.destroy() }
})
