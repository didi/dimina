import { debugRequest } from '../../../../core/debug'
import { startNetworkTask } from '../task'
import { ARRAY_BUFFER_BASE64_KEY, base64ToArrayBuffer, encodeSocketMessage } from '../socket/shared'

function prepareBinaryRequest(options) {
	if (!options || typeof options !== 'object') return options
	const data = encodeSocketMessage(options.data)
	return data === options.data ? options : { ...options, data }
}

function decodeBinaryResponse(response) {
	const encoded = response?.data?.[ARRAY_BUFFER_BASE64_KEY]
	return typeof encoded === 'string' ? { ...response, data: base64ToArrayBuffer(encoded) } : response
}

function normalizeDataType(options) {
	// 空串沿用默认 JSON 解析。部分原生宿主会忽略大小写，需显式让 JSON、Json 等按文本返回。
	const type = options?.dataType
	if (type === '') return { ...options, dataType: 'json' }
	if (typeof type === 'string' && type !== 'json' && type.toLowerCase() === 'json') {
		return { ...options, dataType: 'text' }
	}
	return options
}

function normalizeQuery(options) {
	if (!options || typeof options.url !== 'string') return options
	const method = (options.method || 'GET').toUpperCase()
	if (method !== 'GET'
		|| Object.prototype.toString.call(options.data) !== '[object Object]') return options

	// WeChat only converts object data into query string for GET; DELETE and
	// other methods preserve data in the request body.
	const pairs = []
	for (const [key, value] of Object.entries(options.data)) {
		if (value !== null && typeof value === 'object') {
			pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(JSON.stringify(value))}`)
			continue
		}
		if (value !== null && value !== undefined) {
			pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`)
		}
	}

	let url = options.url
	if (pairs.length) {
		const hashIndex = url.indexOf('#')
		const fragment = hashIndex < 0 ? '' : url.slice(hashIndex)
		const base = hashIndex < 0 ? url : url.slice(0, hashIndex)
		const separator = base.includes('?') ? (/[?&]$/.test(base) ? '' : '&') : '?'
		url = `${base}${separator}${pairs.join('&')}${fragment}`
	}
	const normalized = { ...options, url, method }
	delete normalized.data
	return normalized
}

function serializeFormData(options) {
	const data = options?.data
	if (!data || typeof data !== 'object' || ArrayBuffer.isView(data)
		|| Object.prototype.toString.call(data) === '[object ArrayBuffer]') return options
	const contentType = Object.entries(options.header ?? {}).find(([name]) => name.toLowerCase() === 'content-type')?.[1]
	if (typeof contentType !== 'string' || !contentType.toLowerCase().includes('application/x-www-form-urlencoded')) return options
	const fields = Object.entries(data).map(([name, value]) => {
		try {
			return `${encodeURIComponent(name)}=${encodeURIComponent(value)}`
		}
		catch {
			return `${name}=${value}`
		}
	})
	return { ...options, data: fields.join('&') }
}

/**
 * 发起 HTTPS 网络请求
 * https://developers.weixin.qq.com/miniprogram/dev/api/network/request/wx.request.html
 * @param {*} opts
 */
export function request(opts) {
	const options = prepareBinaryRequest(debugRequest(serializeFormData(normalizeQuery(opts))))
	if (options?.responseType?.toLowerCase() === 'arraybuffer') {
		return startNetworkTask('request', options, decodeBinaryResponse)
	}
	return startNetworkTask('request', normalizeDataType(options))
}
