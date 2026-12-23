import { callback } from '@dimina/common'
import { invokeAPI, invokeEventCallback } from './index'

let nextEventId = 0

// 同一个业务函数可用于多个事件。为每次独立登记生成新 ID，避免旧消息命中新订阅。
export function storeEventCallback(handler) {
	return callback.store(handler, true, `event:${++nextEventId}`)
}

// 每个 listener 都有自己的宿主订阅。取消时先停掉本地派发，发送失败只保留
// 需要重试的 ID，不保留业务函数。旧的取消必须在新订阅之前送达宿主。
export function createListenerEvent(subscribe, unsubscribe, transform = value => value) {
	const listeners = new Map()
	const pending = new Set()

	function flushRemovals() {
		let result
		for (const id of pending) {
			result = unsubscribe(id)
			pending.delete(id)
		}
		return result
	}

	return {
		on(listener) {
			if (typeof listener !== 'function' || listeners.has(listener)) return
			flushRemovals()
			const id = storeEventCallback(value => listener(transform(value)))
			listeners.set(listener, id)
			try {
				return subscribe(id)
			}
			catch (error) {
				callback.remove(id)
				if (listeners.get(listener) === id) listeners.delete(listener)
				throw error
			}
		},
		off(listener) {
			if (typeof listener === 'function') {
				const id = listeners.get(listener)
				if (id) {
					listeners.delete(listener)
					callback.remove(id)
					pending.add(id)
				}
			}
			else {
				for (const id of listeners.values()) callback.remove(id)
				listeners.clear()
				// 无参取消覆盖之前未送达的单项取消。
				pending.clear()
				pending.add(undefined)
			}
			return flushRemovals()
		},
	}
}

// 通过 registerApi 暴露的事件使用原有的 { success: id } 协议，普通参数原样转发。
export function createHostEvent(onName, offName) {
	const event = createListenerEvent(
		id => invokeEventCallback(onName, id),
		id => invokeEventCallback(offName, id),
	)
	return {
		on(...args) {
			if (args.length === 1 && typeof args[0] === 'function') return event.on(args[0])
			return invokeAPI(onName, ...args)
		},
		off(...args) {
			if (args.length <= 1 && (args[0] === undefined || typeof args[0] === 'function')) return event.off(args[0])
			return invokeAPI(offName, ...args)
		},
	}
}
