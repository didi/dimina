import { invokeAPI } from '@/api/common'
import { createStorageEntry, decodeStorageEntry, decodeStorageResult } from '@dimina/common'
import { invokeSafely } from '@/core/safe-callback'

function hasCallbackOption(opts) {
	return Boolean(opts && ['success', 'fail', 'complete'].some(key => typeof opts[key] === 'function'))
}

function settleStorageAsync(apiName, opts, executor) {
	const useCallbacks = hasCallbackOption(opts)
	const run = async () => {
		const res = await executor()
		return { ...res, errMsg: `${apiName}:ok` }
	}
	if (useCallbacks) {
		run().then(
			(res) => {
				invokeSafely(undefined, opts.success, [res], `${apiName} success`)
				invokeSafely(undefined, opts.complete, [res], `${apiName} complete`)
			},
			(error) => {
				const errMsg = error?.errMsg?.startsWith(`${apiName}:fail`)
					? error.errMsg
					: `${apiName}:fail ${error?.message || error?.errMsg || 'unknown error'}`
				const res = { errMsg }
				invokeSafely(undefined, opts.fail, [res], `${apiName} fail`)
				invokeSafely(undefined, opts.complete, [res], `${apiName} complete`)
			},
		)
		return
	}
	return run().catch((error) => {
		const errMsg = error?.errMsg?.startsWith(`${apiName}:fail`)
			? error.errMsg
			: `${apiName}:fail ${error?.message || error?.errMsg || 'unknown error'}`
		const res = { errMsg }
		return Promise.reject(res)
	})
}

function rejectStorageError(apiName, opts, message) {
	const result = { errMsg: `${apiName}:fail ${message}` }
	if (hasCallbackOption(opts)) {
		invokeSafely(undefined, opts.fail, [result], `${apiName} fail`)
		invokeSafely(undefined, opts.complete, [result], `${apiName} complete`)
		return
	}
	return Promise.reject(result)
}

function rejectStorageWrite(opts, error) {
	return rejectStorageError('setStorage', opts, error.message)
}

/**
 * https://developers.weixin.qq.com/miniprogram/dev/api/storage/wx.setStorageSync.html
 */
export function setStorageSync(key, data = '') {
	if (typeof key !== 'string') {
		console.error(`setStorageSync:fail the first parameter should be a string instead of ${Object.prototype.toString.call(key).slice(8, -1)}`)
		return
	}
	const record = createStorageEntry(key, data)
	const result = invokeAPI('setStorageSync', [key, decodeStorageEntry(record), { __diminaStorageWire: record }])
	if (result?.__diminaStorageError) throw new Error(`setStorageSync:fail ${result.__diminaStorageError}`)
}

/**
 * 从本地缓存中同步获取指定 key 的内容。
 * https://developers.weixin.qq.com/miniprogram/dev/api/storage/wx.getStorageSync.html
 */
export function getStorageSync(opts) {
	if (typeof opts !== 'string') return
	return decodeStorageResult(invokeAPI('getStorageSync', { key: opts, __diminaStorageWire: true }, 'container', false))
}

/**
 *
 * https://developers.weixin.qq.com/miniprogram/dev/api/storage/wx.removeStorageSync.html
 */
export function removeStorageSync(opts) {
	invokeAPI('removeStorageSync', opts)
}

/**
 * https://developers.weixin.qq.com/miniprogram/dev/api/storage/wx.clearStorageSync.html
 */
export function clearStorageSync() {
	invokeAPI('clearStorageSync')
}

/**
 * https://developers.weixin.qq.com/miniprogram/dev/api/storage/wx.setStorage.html
 */
export function setStorage(opts) {
	let record
	try {
		if (typeof opts?.key !== 'string') throw new TypeError('parameter.key should be String')
		record = createStorageEntry(opts.key, opts.data)
	}
	catch (error) {
		return rejectStorageWrite(opts, error)
	}
	return invokeAPI('setStorage', { ...opts, data: decodeStorageEntry(record), __diminaStorageWire: record })
}

/**
 * https://developers.weixin.qq.com/miniprogram/dev/api/storage/wx.getStorage.html
 */
export function getStorage(opts) {
	const decode = result => result && Object.hasOwn(result, 'data')
		? { ...result, data: decodeStorageResult(result.data) }
		: result
	const params = { ...opts, __diminaStorageWire: true }
	for (const key of ['success', 'complete']) {
		if (typeof opts?.[key] === 'function') params[key] = result => opts[key](decode(result))
	}
	const result = invokeAPI('getStorage', params)
	return result && typeof result.then === 'function' ? result.then(decode) : result
}

/**
 * https://developers.weixin.qq.com/miniprogram/dev/api/storage/wx.removeStorage.html
 */
export function removeStorage(opts) {
	return invokeAPI('removeStorage', opts)
}

export function clearStorage(opts) {
	return invokeAPI('clearStorage', opts)
}

/**
 * https://developers.weixin.qq.com/miniprogram/dev/api/storage/wx.getStorageInfoSync.html
 */
export function getStorageInfoSync() {
	return invokeAPI('getStorageInfoSync')
}

/**
 * https://developers.weixin.qq.com/miniprogram/dev/api/storage/wx.getStorageInfo.html
 */
export function getStorageInfo(opts) {
	return invokeAPI('getStorageInfo', opts)
}

/**
 * 批量将数据存储在本地缓存中指定的 key 中（同步）
 * https://developers.weixin.qq.com/miniprogram/dev/api/storage/wx.batchSetStorageSync.html
 */
export function batchSetStorageSync(kvList) {
	if (!Array.isArray(kvList)) {
		throw new TypeError('batchSetStorageSync:fail parameter.kvList should be Array')
	}
	for (let i = 0; i < kvList.length; i++) {
		if (!kvList[i] || typeof kvList[i].key !== 'string') {
			throw new TypeError(`batchSetStorageSync:fail parameter.kvList[${i}].key should be String`)
		}
	}
	for (const item of kvList) {
		const record = createStorageEntry(item.key, item.value)
		const result = invokeAPI('setStorageSync', [item.key, decodeStorageEntry(record), { __diminaStorageWire: record }])
		if (result?.__diminaStorageError) {
			throw new Error(`batchSetStorageSync:fail ${result.__diminaStorageError}`)
		}
	}
}

/**
 * 批量从本地缓存中同步获取指定 key 的内容
 * https://developers.weixin.qq.com/miniprogram/dev/api/storage/wx.batchGetStorageSync.html
 */
export function batchGetStorageSync(keyList) {
	if (!Array.isArray(keyList)) {
		throw new TypeError('batchGetStorageSync:fail parameter.keyList should be Array')
	}
	for (let i = 0; i < keyList.length; i++) {
		if (typeof keyList[i] !== 'string') {
			throw new TypeError(`batchGetStorageSync:fail parameter.keyList[${i}] should be String`)
		}
	}
	return keyList.map((key) => {
		const value = getStorageSync(key)
		return value === undefined ? '' : value
	})
}

/**
 * 批量将数据存储在本地缓存中指定的 key 中（异步）
 * https://developers.weixin.qq.com/miniprogram/dev/api/storage/wx.batchSetStorage.html
 */
export function batchSetStorage(opts) {
	const kvList = opts?.kvList
	if (!Array.isArray(kvList)) {
		return rejectStorageError('batchSetStorage', opts, 'parameter.kvList should be Array')
	}
	const records = []
	for (let i = 0; i < kvList.length; i++) {
		const item = kvList[i]
		if (!item || typeof item.key !== 'string') {
			return rejectStorageError('batchSetStorage', opts, `parameter.kvList[${i}].key should be String`)
		}
		try {
			records.push({ key: item.key, record: createStorageEntry(item.key, item.value) })
		}
		catch (error) {
			return rejectStorageError('batchSetStorage', opts, error.message)
		}
	}
	return settleStorageAsync('batchSetStorage', opts, async () => {
		for (const { key, record } of records) {
			await invokeAPI('setStorage', { key, data: decodeStorageEntry(record), __diminaStorageWire: record })
		}
		return {}
	})
}

/**
 * 批量从本地缓存中异步获取指定 key 的内容
 * https://developers.weixin.qq.com/miniprogram/dev/api/storage/wx.batchGetStorage.html
 */
export function batchGetStorage(opts) {
	const keyList = opts?.keyList
	if (!Array.isArray(keyList)) {
		return rejectStorageError('batchGetStorage', opts, 'parameter.keyList should be Array')
	}
	for (let i = 0; i < keyList.length; i++) {
		if (typeof keyList[i] !== 'string') {
			return rejectStorageError('batchGetStorage', opts, `parameter.keyList[${i}] should be String`)
		}
	}
	return settleStorageAsync('batchGetStorage', opts, async () => {
		const dataList = []
		for (const key of keyList) {
			try {
				const res = await getStorage({ key })
				dataList.push(res && Object.hasOwn(res, 'data') ? res.data : '')
			}
			catch {
				dataList.push('')
			}
		}
		return { dataList }
	})
}
