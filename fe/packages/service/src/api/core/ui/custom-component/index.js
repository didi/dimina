import { isFunction } from '@dimina/common'
import { invokeSafely } from '@/core/safe-callback'

let nextTickCallbackList = []
let nextTickTimer = null

function callNextTick() {
	const cbs = nextTickCallbackList
	nextTickCallbackList = []
	nextTickTimer = null

	for (const callback of cbs) {
		invokeSafely(callback, callback, [], 'wx.nextTick callback', false)
	}
}

/**
 * 延迟一部分操作到下一个时间片再执行
 * https://developers.weixin.qq.com/miniprogram/dev/api/ui/custom-component/wx.nextTick.html
 */
export function nextTick(callback) {
	if (isFunction(callback)) {
		nextTickCallbackList.push(callback)
		if (nextTickTimer === null) {
			nextTickTimer = setTimeout(callNextTick, 0)
		}
	}
}
