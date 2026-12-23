import { arrayBufferToBase64, base64ToArrayBuffer, callback } from '@dimina/common'
import { invokeAPI } from '@/api/common'
import { storeEventCallback } from '@/api/common/event'

export { arrayBufferToBase64, base64ToArrayBuffer } from '@dimina/common'

export const ARRAY_BUFFER_BASE64_KEY = '__diminaArrayBufferBase64'

function isArrayBuffer(value) {
	return Object.prototype.toString.call(value) === '[object ArrayBuffer]'
}

export function toArrayBuffer(value) {
	if (isArrayBuffer(value)) return value
	// ArrayBuffer.isView 覆盖所有 TypedArray 和 DataView，包括底层是 SharedArrayBuffer
	// 的那些——按 value.buffer 的 brand 判定会把它们漏掉，视图就被当普通对象过桥了。
	// 统一把视图覆盖的那段字节复制到新的 ArrayBuffer：SharedArrayBuffer 本身不该跨桥，
	// 复制之后交出去的一定是普通 ArrayBuffer。
	if (ArrayBuffer.isView(value)) {
		const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
		const copy = new Uint8Array(bytes.length)
		copy.set(bytes)
		return copy.buffer
	}
	return null
}

export function encodeSocketMessage(value) {
	const buffer = toArrayBuffer(value)
	return buffer ? { [ARRAY_BUFFER_BASE64_KEY]: arrayBufferToBase64(buffer) } : value
}

export function decodeSocketMessageResult(value) {
	if (!value || typeof value !== 'object') return value
	const encoded = value.message
	if (!encoded || typeof encoded !== 'object' || encoded[ARRAY_BUFFER_BASE64_KEY] === undefined) return value
	return {
		...value,
		message: base64ToArrayBuffer(encoded[ARRAY_BUFFER_BASE64_KEY]),
	}
}

export function createSocketId(type) {
	return `${type}_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`
}

export function invokeSocketMethod(name, socketId, data = {}) {
	return invokeAPI(name, { socketId, ...data, keep: true })
}

export function createNativeEvent(onName, offName, baseParams = {}, transform = value => value) {
	const listeners = new Set()
	let callbackId
	let failureId
	let pendingRemoval
	let afterEmit

	function clearCallbacks() {
		if (callbackId) callback.remove(callbackId)
		if (failureId) callback.remove(failureId)
		callbackId = undefined
		failureId = undefined
	}

	function stopNative() {
		if (callbackId) {
			pendingRemoval = callbackId
			clearCallbacks()
		}
		// 部分宿主仅按事件名和 socketId 取消，重试必须排在下一次 on 前。
		if (!pendingRemoval) return
		invokeAPI(offName, { ...baseParams, callbackId: pendingRemoval, keep: true })
		pendingRemoval = undefined
	}

	return {
		on(listener, onRegistrationFailure) {
			if (typeof listener !== 'function') return
			if (pendingRemoval) stopNative()
			listeners.add(listener)
			if (callbackId) return

			const currentId = storeEventCallback((value) => {
				if (failureId) callback.remove(failureId)
				failureId = undefined
				const result = transform(value)
				for (const current of [...listeners]) current(result)
				afterEmit?.()
			})
			callbackId = currentId
			const rollback = () => {
				if (callbackId !== currentId) return
				listeners.clear()
				clearCallbacks()
				onRegistrationFailure?.()
			}
			failureId = callback.store(rollback)
			try {
				return invokeAPI(onName, {
					...baseParams,
					callbackId: currentId,
					success: currentId,
					fail: failureId,
					keep: true,
				})
			}
			catch (error) {
				rollback()
				throw error
			}
		},
		off(listener) {
			if (typeof listener === 'function') listeners.delete(listener)
			else listeners.clear()
			if (listeners.size === 0) return stopNative()
		},
		dispose({ notifyNative = false } = {}) {
			listeners.clear()
			if (notifyNative) return stopNative()
			pendingRemoval = undefined
			clearCallbacks()
		},
		hasListeners() {
			return listeners.size > 0
		},
		setAfterEmit(handler) {
			afterEmit = handler
		},
	}
}
