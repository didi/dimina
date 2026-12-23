import { callback, isFunction } from '@dimina/common'
import { invokeExtBridgeAPI, invokeExtSubscription } from '@/api/common'
import message from '@/core/message'
import { invokeSafelyAll } from '@/core/safe-callback'

// 宿主按模块和事件替换订阅。每次注册使用新的回调 ID，避免旧消息投递给新监听器。
const subscriptions = new Map()
let nextSubscriptionId = 0

/**
 * 第三方拓展的 bridge 接口
 */
export function extBridge({ event, module, data = {}, success, fail, complete }, extraCallback) {
	let overrideSuccess
	let overrideFail
	let overrideComplete

	if (isFunction(extraCallback)) {
		overrideSuccess = extraCallback
		overrideFail = extraCallback
	}
	else {
		overrideSuccess = success
		overrideFail = fail
		overrideComplete = complete
	}

	return invokeExtBridgeAPI(event, {
		module,
		data,
		keep: data.isSustain ?? true,
		success: overrideSuccess,
		fail: overrideFail,
		complete: overrideComplete,
	})
}

/**
 * 第三方扩展的 on 接口
 */
export function extOnBridge({ event, module, callBack, isSustain = true }) {
	if (!module || module === 'DMServiceBridgeModule') {
		console.error(`[ERROR]: extOnBridge \u53C2\u6570 module ${module ? `\u503C${module}\u4E0D\u5408\u6CD5` : '为空'}`)
		return
	}

	if (!event) {
		console.error('[ERROR]: extOnBridge 参数 event 为空')
		return
	}

	if (!isFunction(callBack)) {
		console.error('[ERROR]: extOnBridge 参数 callBack 为空')
		return
	}

	const eventName = `${module}_${event}`
	const previous = subscriptions.get(eventName)
	const id = `ext:${++nextSubscriptionId}`
	callback.store((value) => {
		if (subscriptions.get(eventName) !== id) return
		if (!isSustain) {
			subscriptions.delete(eventName)
			invokeExtSubscription(eventName)
		}
		callBack(value)
	}, isSustain, id)
	subscriptions.set(eventName, id)
	try {
		invokeExtSubscription(eventName, id)
	}
	catch (error) {
		callback.remove(id)
		if (previous) subscriptions.set(eventName, previous)
		else subscriptions.delete(eventName)
		throw error
	}
	if (previous) callback.remove(previous)
}

/**
 * 第三方扩展的 off 接口
 */
export function extOffBridge({ event, module }) {
	if (!module || module === 'DMServiceBridgeModule') {
		console.error(`[ERROR]: extOffBridge \u53C2\u6570 module ${module ? `\u503C${module}\u4E0D\u5408\u6CD5` : '为空'}`)
		return
	}

	if (!event) {
		console.error('[ERROR]: extOffBridge 参数 event 为空')
		return
	}

	const eventName = `${module}_${event}`
	const id = subscriptions.get(eventName)
	if (id) {
		subscriptions.delete(eventName)
		callback.remove(id)
	}
	invokeExtSubscription(eventName)
}

const loginListeners = new Set()
message.on('notifyLoginStatusChanged', (msg) => {
	invokeSafelyAll(undefined, [...loginListeners], [msg], 'onLoginStatusChanged')
})

export function onLoginStatusChanged(callback) {
	if (isFunction(callback)) loginListeners.add(callback)
}

/**
 * 取消登录状态变化时的回调
 */
export function offLoginStatusChanged(callback) {
	if (callback === undefined) loginListeners.clear()
	else loginListeners.delete(callback)
}
