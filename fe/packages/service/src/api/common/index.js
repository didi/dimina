import { callback, cloneDeep, isFunction, isNil } from '@dimina/common'
import hostEnv, { systemInfoFields } from '../../core/host-env'
import message from '../../core/message'
import router from '../../core/router'
import { callbackBridgeId } from '../../core/safe-callback'

function pick(obj, keys) {
    if (!obj) return obj;
    const result = {};
    for (const key of keys) {
        if (key in obj) result[key] = obj[key];
    }
    return cloneDeep(result);
}

const hostEnvResolvers = {
	getWindowInfo: () => pick(hostEnv.getSystemInfo(), systemInfoFields.getWindowInfo),
	getSystemInfoSync: () => cloneDeep(hostEnv.getSystemInfo()),
	getAppBaseInfo: () => pick(hostEnv.getSystemInfo(), systemInfoFields.getAppBaseInfo),
	getDeviceInfo: () => pick(hostEnv.getSystemInfo(), systemInfoFields.getDeviceInfo),
	getMenuButtonBoundingClientRect: () => hostEnv.getMenuRect(),
}

const promiseUnsupportedApis = new Set([
	'applyUpdate',
	'canIUse',
	'connectSocket',
	'downloadFile',
	'getAppAuthorizeSetting',
	'getAppBaseInfo',
	'getBackgroundAudioManager',
	'getDeviceInfo',
	'getEnv',
	'getFileSystemManager',
	'getLogManager',
	'getMenuButtonBoundingClientRect',
	'getPerformance',
	'getRealtimeLogManager',
	'getRecorderManager',
	'getSystemSetting',
	'getUpdateManager',
	'getWindowInfo',
	'loadSubpackage',
	'preDownloadSubpackage',
	'reportAnalytics',
	'reportEvent',
	'reportMonitor',
	'reportPerformance',
	'request',
	'uploadFile',
])

const nonPromiseApiPattern = /^(?:[A-Za-z]+\.)?(?:on|off|create)[A-Z]/

function hasCallbackValue(value) {
	return isFunction(value) || (typeof value === 'string' && value.length > 0)
}

function hasCallbackField(data) {
	return hasCallbackValue(data.success)
		|| hasCallbackValue(data.fail)
		|| hasCallbackValue(data.complete)
}

function canReturnPromise(name, isExtBridge = false) {
	if (typeof name !== 'string') {
		return false
	}
	if (isExtBridge) {
		return true
	}
	if (promiseUnsupportedApis.has(name) || name.endsWith('Sync') || nonPromiseApiPattern.test(name)) {
		return false
	}
	return true
}

const backgroundControlApis = new Set([
	'navigateToMiniProgram', 'navigateBackMiniProgram', 'exitMiniProgram',
	'restartMiniProgram', 'applyUpdate',
])

function invokeMessage(name, params, target, isExtBridge) {
	if (!isExtBridge && backgroundControlApis.has(name)) {
		for (const key of ['success', 'fail', 'complete']) callback.allowInBackground(params?.[key])
	}
	let pageId
	if (!isExtBridge && (name === 'getSystemInfo' || name === 'getSystemInfoAsync')) {
		pageId = hostEnv.getPageId()
	}
	if (!isExtBridge && (name === 'miniapp.hideStatusBar' || name === 'miniapp.showStatusBar')) {
		pageId = callbackBridgeId ?? hostEnv.getPageId()
	}
	const msg = {
		type: 'invokeAPI',
		target,
		body: {
			name,
			// Retained contexts and queries keep their owner after another page opens.
			bridgeId: !isExtBridge && name === 'mapContext' ? params.mapBridgeId
				: !isExtBridge && name === 'selectorQuery' ? params.selectorBridgeId : pageId ?? router.getPageInfo().id,
			params,
		},
	}
	if (target === 'container') {
		// A false marker distinguishes ordinary module fields from legacy extension payloads.
		if (isExtBridge || params?.module !== undefined) msg.body.extBridge = isExtBridge
		return message.invoke(msg)
	}
	else {
		return message.send(msg)
	}
}

export function invokePromiseAPI(name, params, target, isExtBridge = false) {
	return new Promise((resolve, reject) => {
		let successId
		let failId
		const cleanup = () => {
			callback.remove(successId)
			callback.remove(failId)
		}
		successId = callback.store((res) => {
			cleanup()
			resolve(res)
		})
		failId = callback.store((res) => {
			cleanup()
			reject(res)
		})
		params.success = successId
		params.fail = failId
		try {
			invokeMessage(name, params, target, isExtBridge)
		}
		catch (error) {
			cleanup()
			reject(error)
		}
	})
}

/**
 * 一次接口调用只会走 success 或 fail 其中一条，回调表只在回调真正触发时才回收条目，
 * 没走的那条就永久留在表里，连带闭包捕获的对象一起留住。这里把两条成对登记，任一条
 * 触发时把两条都摘掉。
 *
 * 调用方只给了其中一条时，另一条也登记一个只做清理的空回调——不然原生正好走的是没
 * 登记的那一边，就没有任何东西能触发清理，漏的还是同一条。
 */
function storeSettlerPair(params, success, fail) {
	let successId
	let failId
	let completeId
	const cleanupOutcomeCallbacks = () => {
		callback.remove(successId)
		callback.remove(failId)
	}
	// complete 语义上收尾，但先到 success 还是先到 complete 是宿主的实现细节。就地回收两条
	// outcome 会把同一批消息里排在后面的 success 一起摘掉，让出当前批次再收才两头都成立：
	// 宿主只报 complete 时仍然清得掉，outcome 后到时也还在表里。
	const cleanupAfterComplete = () => {
		callback.remove(completeId)
		// QuickJS hosts may not expose the browser queueMicrotask API.
		Promise.resolve().then(cleanupOutcomeCallbacks)
	}

	successId = callback.store((res) => {
		cleanupOutcomeCallbacks()
		if (isFunction(success)) {
			success(res)
		}
	})
	failId = callback.store((res) => {
		cleanupOutcomeCallbacks()
		if (isFunction(fail)) {
			fail(res)
		}
	})

	params.success = successId
	params.fail = failId

	return {
		registerComplete(complete, keep, evtId) {
			completeId = callback.store((res) => {
				cleanupAfterComplete()
				complete(res)
			}, keep, evtId)
			params.complete = completeId
			return completeId
		},
	}
}

// 空字符串不是有效的回调 id，跟没传一个意思。
function isAbsentSettler(value) {
	return isNil(value) || value === ''
}

/**
 * success / fail 能不能成对登记。
 * keep 是事件订阅，会反复触发，摘掉就收不到后续事件了；evtId 是扩展订阅，三个回调
 * 共用同一个 id，成对登记会把它们打乱；调用方直接传回调 id 字符串时也不能替换成
 * 新登记的 id。
 */
function canPairSettlers({ success, fail, keep, evtId }) {
	if (keep || evtId !== undefined) {
		return false
	}
	if (!isFunction(success) && !isFunction(fail)) {
		return false
	}
	return (isFunction(success) || isAbsentSettler(success)) && (isFunction(fail) || isAbsentSettler(fail))
}

function invoke(name, data, target, allowPromise, isExtBridge) {
	const resolveFromHostEnv = hostEnvResolvers[name]
	if (target === 'container' && !isExtBridge && resolveFromHostEnv) {
		const cachedValue = resolveFromHostEnv()
		if (cachedValue) {
			return cachedValue
		}
	}

	let params
	// 这次调用新建的一次性回调 id。桥没送出去的话它们一条都不会再被触发，留在
	// 回调表里就是永久残留，所以下发失败时要按这份清单摘掉。
	// 两类登记刻意不进这份清单，因为摘掉的可能不是本次调用独占的条目：
	// 常驻登记按函数身份去重，拿回来的可能是上一次成功登记的那个 id；调用方指定
	// 了 evtId 的，那个 id 可能早就被别人占着，本次只是覆盖了它。
	const disposableIds = []
	if (data === undefined) {
		if (allowPromise && canReturnPromise(name, isExtBridge)) {
			return invokePromiseAPI(name, {}, target, isExtBridge)
		}
		params = data
	}
	else if (typeof data === 'string' || Array.isArray(data)) {
		params = data
	}
	else if (isFunction(data)) {
		params = {
			success: callback.store(data, true),
		}
	}
	else if (hasCallbackField(data)) {
		const { success, fail, complete, keep, evtId, ...rest } = data

		params = rest
		if (evtId !== undefined) {
			// 扩展订阅通过 evtId 与普通带 success 的 API 调用区分。
			params.evtId = evtId
		}

		let settlerPair
		if (canPairSettlers({ success, fail, keep, evtId })) {
			settlerPair = storeSettlerPair(params, success, fail)
			disposableIds.push(params.success, params.fail)
		}
		else {
			const disposable = !keep && evtId === undefined

			if (isFunction(success)) {
				params.success = callback.store(success, keep, evtId)
				if (disposable) {
					disposableIds.push(params.success)
				}
			}
			else {
				params.success = success
			}

			if (isFunction(fail)) {
				params.fail = callback.store(fail, keep, evtId)
				if (disposable) {
					disposableIds.push(params.fail)
				}
			}
			else {
				params.fail = fail
			}
		}

		if (isFunction(complete)) {
			params.complete = settlerPair
				? settlerPair.registerComplete(complete, keep, evtId)
				: callback.store(complete, keep, evtId)
			if (!keep && evtId === undefined) {
				disposableIds.push(params.complete)
			}
		}
		else {
			params.complete = complete
		}
	}
	else {
		const { keep, success: _success, fail: _fail, complete: _complete, ...rest } = data
		delete rest.evtId
		if (!keep && allowPromise && canReturnPromise(name, isExtBridge)) {
			params = { ...rest }
			return invokePromiseAPI(name, params, target, isExtBridge)
		}
		params = rest
	}

	try {
		return invokeMessage(name, params, target, isExtBridge)
	}
	catch (error) {
		for (const id of disposableIds) {
			callback.remove(id)
		}
		throw error
	}
}

export function invokeAPI(name, data, target = 'container', allowPromise = true) {
	return invoke(name, data, target, allowPromise, false)
}

export function invokeExtBridgeAPI(name, data) {
	return invoke(name, data, 'container', true, true)
}

// 事件回调已由订阅方登记。off(fn) 仅传回原 ID，不能再次登记 fn。
export function invokeEventCallback(name, id) {
	return invokeMessage(name, id === undefined ? undefined : { success: id }, 'container', false)
}

// 订阅和取消都要保留 evtId。宿主按 success 是否存在区分两者，取消时不能生成 Promise 回调。
export function invokeExtSubscription(name, success) {
	const params = success ? { evtId: name, success } : { evtId: name }
	return invokeMessage(name, params, 'container', false)
}

// SocketTask 的实例方法在微信中固定返回 void，不能因为调用方没传 success/fail 就走
// 通用 API 的 Promise 分支。这个入口只给这类 callback-only API 的内部实现使用。
export function invokeAPIWithoutPromise(name, data, target = 'container') {
	return invokeAPI(name, data, target, false)
}
