import { arrayBufferToBase64, base64ToArrayBuffer } from '@dimina/common'

const BINARY = '__diminaArrayBufferBase64'
const STREAM_CONTENT_TYPE = 'application/x-dimina-stream'
const MAX_METADATA_LENGTH = 128 * 1024

function wireData(data) {
	if (Object.prototype.toString.call(data) === '[object ArrayBuffer]') {
		return { [BINARY]: arrayBufferToBase64(data) }
	}
	if (ArrayBuffer.isView(data)) {
		const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
		return { [BINARY]: arrayBufferToBase64(bytes.slice().buffer) }
	}
	return data
}

function runProxyTask(host, name, options, execute) {
	const onSuccess = host.createCallbackFunction(options.success)
	const onFail = host.createCallbackFunction(options.fail)
	const onComplete = host.createCallbackFunction(options.complete)
	const emit = host.createCallbackFunction(options.__diminaTaskEvent)
	const controller = new AbortController()
	const untrack = host.trackNetworkTask?.(options.__diminaTaskId, controller)
	const { signal } = controller

	void (async () => {
		let result, outcome
		try {
			result = await execute(signal, emit)
			outcome = onSuccess
		}
		catch (error) {
			result = { errMsg: `${name}:fail ${error.message}` }
			outcome = onFail
		}
		finally {
			untrack?.()
		}
		if (!signal.aborted) {
			try { outcome?.(result) }
			finally { onComplete?.(result) }
		}
	})()
}

async function readProxyStream(response, onMetadata, onChunk) {
	const reader = response.body.getReader()
	const decoder = new TextDecoder()
	let metadata
	let prefix = ''
	try {
		while (true) {
			const { done, value } = await reader.read()
			if (done) break
			let start = 0
			if (!metadata) {
				const split = value.indexOf(10)
				prefix += decoder.decode(split < 0 ? value : value.subarray(0, split), { stream: split < 0 })
				if (prefix.length > MAX_METADATA_LENGTH) throw new Error('invalid proxy response metadata')
				if (split < 0) continue
				metadata = JSON.parse(prefix)
				if (!metadata || typeof metadata.statusCode !== 'number') throw new Error('invalid proxy response metadata')
				onMetadata(metadata)
				start = split + 1
			}
			if (value.byteLength > start) onChunk(value.subarray(start))
		}
		if (!metadata) throw new Error('missing proxy response metadata')
		return metadata
	}
	catch (error) {
		await reader.cancel(error).catch(() => {})
		throw error
	}
	finally { reader.releaseLock() }
}

async function fetchProxy(proxyUrl, options, signal, onMetadata, onChunk) {
	const response = await fetch(proxyUrl, {
		method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(options), signal,
	})
	if (response.ok && response.headers.get('content-type')?.startsWith(STREAM_CONTENT_TYPE)) {
		return { streamed: true, result: await readProxyStream(response, onMetadata, onChunk) }
	}
	const result = await response.json()
	if (!response.ok) throw new Error(result.error || response.statusText || 'proxy request failed')
	onMetadata({ statusCode: result.statusCode, header: result.header, cookies: result.cookies })
	return { streamed: false, result }
}

function bufferFromChunks(chunks, size) {
	const bytes = new Uint8Array(size)
	let offset = 0
	for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
	return bytes.buffer
}

function decodeResponse(buffer, dataType, responseType) {
	if (responseType === 'arraybuffer') return wireData(buffer)
	const text = new TextDecoder().decode(buffer)
	if (dataType === 'json' && text.length) {
		try { return JSON.parse(text) } catch { /* Invalid JSON remains text. */ }
	}
	return text
}

/** The host owns its proxy address and registers both API handlers. */
export function createProxyRequestHandler(proxyUrl) {
	function request(options = {}) {
		const { url, data, header = {}, timeout = 60000, method = 'GET', dataType = 'json' } = options
		const responseType = (options.responseType || 'text').toLowerCase()
		runProxyTask(this, 'request', options, async (signal, emit) => {
			const chunks = []
			let size = 0
			const { streamed, result } = await fetchProxy(proxyUrl, {
				url, data: wireData(data), header, timeout: timeout > 0 ? timeout : 60000,
				method, dataType, responseType, wireEnvelope: true,
				...(options.__diminaTaskId && { streamEnvelope: 'request' }),
			}, signal, metadata => emit?.({ type: 'headers', ...metadata }), (chunk) => {
				chunks.push(chunk)
				size += chunk.byteLength
				if (options.enableChunked === true) emit?.({ type: 'chunk', data: wireData(chunk) })
			})
			if (!streamed) return result
			return { ...result, errMsg: 'request:ok', data: decodeResponse(bufferFromChunks(chunks, size), dataType, responseType) }
		})
	}
	request.supportsNetworkTask = true
	return request
}

export function createProxyDownloadHandler(proxyUrl) {
	function downloadFile(options = {}) {
		const { url, header = {}, timeout = 60000, filePath } = options
		runProxyTask(this, 'downloadFile', options, async (signal, emit) => {
			const chunks = []
			let size = 0, expectedSize = -1, previousProgress = -1
			const progress = (percent) => {
				emit?.({ type: 'progress', progress: percent, totalBytesWritten: size, totalBytesExpectedToWrite: Math.max(0, expectedSize) })
			}
			const { streamed, result } = await fetchProxy(proxyUrl, {
				url, header, timeout: timeout > 0 ? timeout : 60000,
				method: 'GET', responseType: 'arraybuffer', wireEnvelope: true, streamEnvelope: 'download',
			}, signal, (metadata) => {
				const length = Number(metadata.header?.['content-length'])
				if (Number.isSafeInteger(length) && length >= 0) expectedSize = length
				emit?.({ type: 'headers', ...metadata })
			}, (chunk) => {
				chunks.push(chunk)
				size += chunk.byteLength
				const percent = expectedSize > 0 ? Math.min(99, Math.floor(size / expectedSize * 100)) : 0
				if (previousProgress !== percent || expectedSize < 0) progress(percent)
				previousProgress = percent
			})
			if (!streamed) {
				const base64 = result.data?.[BINARY]
				if (typeof base64 !== 'string') throw new TypeError('invalid binary download response')
				const buffer = base64ToArrayBuffer(base64)
				chunks.push(buffer)
				size = buffer.byteLength
			}
			expectedSize = size
			progress(100)
			if (signal.aborted) throw new Error('abort')
			const blob = new Blob(chunks, { type: result.header?.['content-type'] || 'application/octet-stream' })
			const paths = await this.saveNetworkDownload(blob, filePath, signal)
			return { errMsg: 'downloadFile:ok', statusCode: result.statusCode, ...paths }
		})
	}
	downloadFile.supportsNetworkTask = true
	return downloadFile
}
