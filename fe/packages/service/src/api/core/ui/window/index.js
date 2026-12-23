import message from '../../../../core/message'
import { callbackBridgeId, invokeSafely } from '../../../../core/safe-callback'
import { createNativeEvent } from '../../network/socket/shared'

const resize = createNativeEvent('onWindowResize', 'offWindowResize')
const owners = new Map()

function emitResize(event) {
	for (const listener of [...owners.keys()]) invokeSafely(undefined, listener, [event], 'onWindowResize')
}

/**
 * 监听窗口尺寸变化事件
 * https://developers.weixin.qq.com/miniprogram/dev/api/ui/window/wx.onWindowResize.html
 */
export function onWindowResize(listener) {
	if (typeof listener !== 'function') return
	// 原生注册失败时，和这次订阅关联的页面也不应在下次注册时恢复。
	resize.on(emitResize, () => owners.clear())
	if (!resize.hasListeners()) return
	if (!owners.has(listener)) owners.set(listener, new Set())
	// A shared function can be registered by multiple pages and by the app (undefined).
	owners.get(listener).add(callbackBridgeId)
}

export function offWindowResize(listener) {
	if (listener === undefined) owners.clear()
	else owners.delete(listener)
	if (!owners.size) resize.off(emitResize)
}

message.on('pageUnload', ({ bridgeId }) => {
	if (bridgeId === undefined) return
	for (const [listener, ids] of owners) {
		if (ids.delete(bridgeId) && !ids.size) offWindowResize(listener)
	}
})
