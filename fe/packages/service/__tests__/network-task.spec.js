import { afterEach, beforeEach, expect, it, vi } from 'vitest'

let bridge, request, downloadFile, callback

beforeEach(async () => {
	vi.resetModules()
	bridge = { invoke: vi.fn(), publish: vi.fn() }
	vi.stubGlobal('DiminaServiceBridge', bridge)
	;({ request } = await import('../src/api/core/network/request/index.js'))
	;({ downloadFile } = await import('../src/api/core/network/download/index.js'))
	;({ callback } = await import('@dimina/common'))
})

afterEach(() => vi.unstubAllGlobals())

function invocation() {
	return bridge.invoke.mock.calls.at(-1)[0].body
}

it('returns an isolated RequestTask and delivers headers and binary chunks before a single terminal result', () => {
	const success = vi.fn(), fail = vi.fn(), complete = vi.fn()
	const task = request({ url: 'https://example.com', enableChunked: true, success, fail, complete })
	const { params } = invocation()
	expect(params).toMatchObject({ __diminaTaskId: expect.any(String), __diminaTaskEvent: expect.any(String) })
	const headers = vi.fn(), chunks = vi.fn(), removed = vi.fn()
	const other = request({ url: 'https://example.com/other' })
	const otherHeaders = vi.fn()
	other.onHeadersReceived(otherHeaders)
	const otherParams = invocation().params
	expect(otherParams.__diminaTaskId).not.toBe(params.__diminaTaskId)

	expect(task.onHeadersReceived(headers)).toBeUndefined()
	task.onHeadersReceived(removed)
	task.offHeadersReceived(removed)
	task.onChunkReceived(chunks)
	const header = { 'content-type': 'application/octet-stream' }
	callback.invoke(params.__diminaTaskEvent, { type: 'headers', header, statusCode: 206, cookies: ['a=b'] })
	callback.invoke(params.__diminaTaskEvent, { type: 'chunk', data: { __diminaArrayBufferBase64: 'AIA=' } })
	const received = chunks.mock.lastCall[0]
	expect(received.data).toBeInstanceOf(ArrayBuffer)
	expect([...new Uint8Array(received.data)]).toEqual([0, 128])
	expect(headers).toHaveBeenCalledExactlyOnceWith({ header, statusCode: 206, cookies: ['a=b'] })
	expect(removed).not.toHaveBeenCalled()
	expect(otherHeaders).not.toHaveBeenCalled()
	task.offChunkReceived(null)
	callback.invoke(params.__diminaTaskEvent, { type: 'chunk', data: { __diminaArrayBufferBase64: 'AQ==' } })
	expect(chunks).toHaveBeenCalledOnce()

	const result = { errMsg: 'request:ok', data: 'finished', statusCode: 206 }
	callback.invoke(params.success, result)
	callback.invoke(params.complete, { detail: 'late completion' })
	callback.invoke(params.fail, { errMsg: 'request:fail too late' })
	callback.invoke(params.__diminaTaskEvent, { type: 'headers', header })
	expect(success).toHaveBeenCalledExactlyOnceWith(result)
	expect(complete).toHaveBeenCalledExactlyOnceWith(result)
	expect(fail).not.toHaveBeenCalled()
	expect(headers).toHaveBeenCalledOnce()
	expect(callback.callbacks).not.toHaveProperty(params.__diminaTaskEvent)
	const { offHeadersReceived } = task
	expect(() => offHeadersReceived()).toThrow(TypeError)
})

it('returns a DownloadTask, delivers progress, and sends exactly one abort before ignoring late delivery', async () => {
	const success = vi.fn(), fail = vi.fn(), complete = vi.fn()
	const task = downloadFile({ url: 'https://example.com/file', success, fail, complete })
	const { params } = invocation()
	const progress = vi.fn(), headers = vi.fn()
	task.onProgressUpdate(progress)
	task.onHeadersReceived(headers)
	const update = { progress: 50, totalBytesWritten: 5, totalBytesExpectedToWrite: 10 }
	callback.invoke(params.__diminaTaskEvent, { type: 'progress', ...update })
	callback.invoke(params.__diminaTaskEvent, { type: 'headers', header: { 'content-length': '10' } })
	expect(progress).toHaveBeenCalledExactlyOnceWith(update)
	expect(headers).toHaveBeenCalledOnce()
	task.offProgressUpdate(progress)
	callback.invoke(params.__diminaTaskEvent, { type: 'progress', ...update })
	expect(progress).toHaveBeenCalledOnce()

	expect(task.abort()).toBeUndefined()
	task.abort()
	expect(bridge.invoke).toHaveBeenCalledTimes(2)
	expect(invocation()).toMatchObject({ name: 'abortNetworkTask', params: { __diminaTaskId: params.__diminaTaskId } })
	callback.invoke(params.success, { errMsg: 'downloadFile:ok', tempFilePath: 'late' })
	callback.invoke(params.fail, { errMsg: 'downloadFile:fail host cancellation' })
	await Promise.resolve()
	const result = { errMsg: 'downloadFile:fail abort' }
	expect(fail).toHaveBeenCalledExactlyOnceWith(result)
	expect(complete).toHaveBeenCalledExactlyOnceWith(result)
	expect(fail.mock.lastCall[0]).toBe(complete.mock.lastCall[0])
	expect(success).not.toHaveBeenCalled()
	expect(callback.callbacks).toEqual({})
})

it('falls back to hosts that report only complete and releases callback records if dispatch throws', async () => {
	const complete = vi.fn()
	request({ url: 'https://example.com', complete })
	const { params } = invocation()
	const result = { errMsg: 'request:fail offline' }
	callback.invoke(params.complete, result)
	await Promise.resolve()
	expect(complete).toHaveBeenCalledExactlyOnceWith(result)
	expect(callback.callbacks).toEqual({})

	bridge.invoke.mockImplementation(() => { throw new Error('not available') })
	expect(() => request({ url: 'https://example.com' })).toThrow('not available')
	expect(callback.callbacks).toEqual({})
})
