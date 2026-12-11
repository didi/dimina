/* eslint-disable no-undef */
import { callback, isWebWorker } from '@dimina/common'
import mitt from 'mitt'
import { dispatchBackgroundWork } from './background-scheduler'
import { reportAppError } from './app-events'
import { decodeDataFunctions, encodeDataFunctions } from './data-function'
import { invokeSynchronousAPI } from './synchronous-api'

// Resource/lifecycle control must remain live while business work is suspended.
const controlMessages = new Set([
	'appHide', 'appShow', 'stackHide', 'stackShow', 'pageHide', 'pageShow', 'pageUnload', 'tabSwitch',
	'mU', 'mT', 'flushCallbacks', 'hostEnvUpdate', 'loadResource', 'resourceLoaded',
	'pageAttached', 'pageReady', 'mC', 'mA', 'mR', 'mW', 'canvasCapabilities', 'canvasContextEvent', 'canvasTransfer', 'canvasTransferredDispose', 'resourceLoadFailed',
	'fontFaceLoaded',
])

class Message {
	constructor() {
		this.event = mitt()
		this.init()
	}

	init() {
		// 逻辑层监听容器层消息
		if (isWebWorker) {
			globalThis.onmessage = (e) => {
				this.handleMsg(e.data)
			}
		}
		else {
			DiminaServiceBridge.onMessage = this.handleMsg.bind(this)
		}
	}

	handleMsg(msg) {
		try {
			const decodedMsg = decodeDataFunctions(msg)
			if (import.meta.env.DEV) console.log('[service] receive msg: ', decodedMsg.type)
			const { type, body } = decodedMsg
			const deliver = () => {
				try { this.event.emit(type, body) }
				catch (error) { reportAppError(error) }
			}
			if (controlMessages.has(type) || (type === 'triggerCallback' && callback.isAllowedInBackground(body?.id))) {
				deliver()
			}
			else dispatchBackgroundWork(deliver)
		}
		catch (error) {
			reportAppError(error)
			console.error('[service] message handler error:', error)
		}
	}

	// 向逻辑层注册消息监听
	on(type, callback) {
		this.event.on(type, callback)
	}

	off(type) {
		this.event.off(type)
	}

	// 逻辑层透过容器层中转向渲染层发送消息
	send(msg, encoded = false) {
		if (isWebWorker) {
			Message.prototype.send = function (msg, encoded = false) {
				const encodedMsg = encoded ? msg : encodeDataFunctions(msg)
				encodedMsg.method = 'publish'
				globalThis.postMessage(encodedMsg)
			}
		}
		else {
			Message.prototype.send = function (msg, encoded = false) {
				const encodedMsg = encoded ? msg : encodeDataFunctions(msg)
				return DiminaServiceBridge.publish(encodedMsg.body.bridgeId || '', encodedMsg)
			}
		}
		return this.send(msg, encoded)
	}

	// 逻辑层向容器层发送消息
	invoke(msg) {
		if (isWebWorker) {
			Message.prototype.invoke = function (msg) {
				const sync = invokeSynchronousAPI(msg)
				if (sync.handled) return sync.value
				msg.method = 'invoke'
				globalThis.postMessage(msg)
			}
		}
		else {
			Message.prototype.invoke = function (msg) {
				return DiminaServiceBridge.invoke(msg)
			}
		}

		return this.invoke(msg)
	}
}

export default new Message()
