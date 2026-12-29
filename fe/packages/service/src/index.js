import './core/webassembly'
import { callback, uuid } from '@dimina/common'
import { navigateBack, navigateTo, redirectTo, reLaunch, switchTab } from './api/core/route'
import env from './core/env'
import { emitPageNotFound, emitThemeChange } from './core/app-events'
import { takeOpenerEventChannel } from './core/event-channel'
import { emitGameTouch } from './core/game-events'
import hostEnv from './core/host-env'
import loader from './core/loader'
import message from './core/message'
import router from './core/router'
import runtime from './core/runtime'
import fonts from './core/font-face'
import { pauseBackgroundWork, resumeBackgroundWork } from './core/background-scheduler'

const actionMap = { navigateBack, navigateTo, reLaunch, redirectTo, switchTab }

/**
 * 逻辑层消息通道
 */
class Service {
	constructor() {
		console.log('[service] init')
		this.env = env
		this.message = message
		this.init()
	}

	init() {
		this.message.on('loadResource', (msg) => {
			if (loader.deferLoad(msg)) return
			const { appId, bridgeId, pagePath, root = '.', baseUrl = '/', hostEnv: hostEnvSnapshot, query, resourceLoadId, runtimeType, scene, referrerInfo, resourceUrls, resourceContents } = msg
			fonts.beginPage(bridgeId)
			fonts.supported = runtimeType !== 'game'
			if (hostEnvSnapshot) {
				if (msg.pageScopedHostEnv) hostEnv.setPage(bridgeId, hostEnvSnapshot)
				else hostEnv.init(hostEnvSnapshot)
			}
			runtime.setRuntimeType(runtimeType)
			runtime.setAppLaunchOptions({ scene, pagePath, query, referrerInfo })
			hostEnv.withPage(bridgeId, () => {
				const loaded = loader.loadResource({
					appId, bridgeId, pagePath, root, baseUrl, resourceLoadId, runtimeType, resourceUrls, resourceContents,
					loadMainPackage: msg.loadMainPackage,
				})
				if (loaded && runtime.isMiniGame()) runtime.gameLaunch()
			})
		})

		this.message.on('hostEnvUpdate', ({ bridgeId, ...patch } = {}) => {
			hostEnv.update(patch, bridgeId)
		})

		this.message.on('gameTouch', ({ eventType, ...event }) => {
			emitGameTouch(eventType, event)
		})

		// 来自 components/events.js
		this.message.on('t', async (msg) => {
			const { bridgeId, moduleId, methodName, event, success } = msg
			if (methodName === undefined) {
				return
			}
			const data = await runtime.triggerEvent({ bridgeId, moduleId, methodName, event })
			// 如果自定义事件有返回值，则将逻辑层执行结果透传给渲染层
			if (success && data !== undefined) {
				this.message.send({
					type: 'triggerCallback',
					target: 'render',
					body: {
						bridgeId,
						moduleId,
						success,
						data,
					},
				})
			}
		})

		this.message.on('triggerCallback', (msg) => {
			const { id, args } = msg
			callback.invoke(id, args)
		})

		// destructive container APIs (navigateBackMiniProgram / exitMiniProgram /
		// restartMiniProgram) must not terminate this worker before their callbacks
		// have actually run. Worker messages from one sender are FIFO, so replying to
		// this barrier proves every earlier triggerCallback has been consumed.
		this.message.on('flushCallbacks', ({ requestId }) => {
			this.message.invoke({
				type: 'callbacksFlushed',
				target: 'container',
				body: { requestId },
			})
		})

		// A built-in component lives in the render thread, while container API
		// callbacks are delivered to the service thread. Relay those callbacks
		// to the render callback registry without bypassing the normal API bridge.
		this.message.on('componentInvokeAPI', (msg) => {
			const { apiName, bridgeId, callbacks = {}, params = {} } = msg
			let successId
			let failId
			const sendToRender = (renderCallbackId, data) => {
				if (!renderCallbackId) return
				this.message.send({
					type: 'triggerCallback',
					target: 'render',
					body: { bridgeId, data, success: renderCallbackId },
				})
			}

			if (callbacks.success) {
				successId = callback.store(data => sendToRender(callbacks.success, data))
			}
			if (callbacks.fail) {
				failId = callback.store(data => sendToRender(callbacks.fail, data))
			}
			const completeId = callback.store((data) => {
				sendToRender(callbacks.complete, data)
				callback.remove(successId)
				callback.remove(failId)
			})

			this.message.invoke({
				type: 'invokeAPI',
				target: 'container',
				body: {
					name: apiName,
					bridgeId,
					params: { ...params, complete: completeId, fail: failId, success: successId },
				},
			})
		})

		this.message.on('resourceLoadFailed', (msg) => {
			loader.cancelRegistration(msg)
			const { bridgeId, pagePath, eventChannelId, errors = [] } = msg
			takeOpenerEventChannel(eventChannelId)
			fonts.removePage(bridgeId)
			router.cancelTabSwitch(bridgeId)
			console.error(`[service] resourceLoadFailed: bridgeId: ${bridgeId}, pagePath: ${pagePath}, errors: ${errors.join('; ')}`)
		})

		this.onAppMsg()
		this.onModuleMsg()
	}

	onAppMsg() {
		// 双线程资源就绪后创建首个页面实例
		const startPage = (msg, openerEventChannel) => {
			const { bridgeId, pagePath, query, resourceLoadId, stackId, deferPageStack } = msg
			if (runtime.isMiniGame()) {
				return
			}

			const module = loader.getModuleByPath(pagePath)
			if (!module) {
				console.error(`[service] resourceLoaded: module not found, pagePath: ${pagePath}`)
				return
			}
			const initialProps = loader.getPropsByPath(module.usingComponents)

			const pageId = `page_${uuid()}`
			// 先建立页面实例并发送首屏数据；onLoad 等 render 确认初始组件
			// attached 后再执行。首屏数据仍必须排在 firstRender 后发送，确保
			// 渲染线程已经注册对应 pageId 的数据监听。
			const page = runtime.createInstance({
				bridgeId,
				moduleId: pageId,
				path: pagePath,
				query,
				stackId,
				deferPageStack,
				openerEventChannel,
				deferInitialData: true,
				deferPageLoad: true,
			})

			message.send({
				type: 'firstRender',
				target: 'render',
				body: {
					bridgeId,
					pageId,
					pagePath,
					initialProps,
					query,
					resourceLoadId,
				},
			})
			page?.sendInitialData()
		}
		this.message.on('resourceLoaded', (msg) => {
			loader.finishRegistration(msg)
			const openerEventChannel = takeOpenerEventChannel(msg.eventChannelId)
			const prepared = fonts.preparePage(msg.bridgeId)
			const page = fonts.pages.get(msg.bridgeId)
			if (prepared) prepared.then(() => {
				if (fonts.pages.get(msg.bridgeId) === page) startPage(msg, openerEventChannel)
			})
			else startPage(msg, openerEventChannel)
		})

		this.message.on('appShow', (options) => {
			resumeBackgroundWork()
			runtime.appShow(options)
		})

		this.message.on('appHide', () => {
			try { runtime.appHide() }
			finally { pauseBackgroundWork() }
		})

		this.message.on('stackShow', ({ stackId }) => {
			runtime.stackShow(stackId)
		})

		this.message.on('stackHide', ({ stackId }) => {
			runtime.stackHide(stackId)
		})

		this.message.on('tabSwitch', ({ bridgeId, pagePath, stackId }) => {
			runtime.switchTab(bridgeId, { pagePath, stackId })
		})
	}

	/**
	 * https://developers.weixin.qq.com/miniprogram/dev/framework/app-service/page-life-cycle.html
	 * https://developers.weixin.qq.com/miniprogram/dev/framework/custom-component/lifetimes.html
	 */
	onModuleMsg() {
		this.message.on('mC', (msg) => {
			// 创建逻辑层组件实例映射
			runtime.createInstance(msg)
		})

		this.message.on('mA', (msg) => {
			// 组件真实进入视图节点树后执行 attached。
			runtime.moduleAttached(msg)
		})

		this.message.on('mT', (msg) => {
			runtime.moduleTreeUpdated(msg)
		})

		this.message.on('mW', (msg) => {
			runtime.wxmlTreeUpdated(msg)
		})

		this.message.on('mR', (msg) => {
			// 在组件在视图层布局完成后执行
			runtime.moduleReady(msg)
		})

		this.message.on('mU', (msg) => {
			// 实例销毁
			runtime.moduleUnmounted(msg)
		})

		this.message.on('pageUnload', (msg) => {
			loader.cancelRegistration(msg)
			takeOpenerEventChannel(msg.eventChannelId)
			fonts.removePage(msg.bridgeId)
			// 页面销毁时执行
			try { runtime.pageUnload(msg) }
			finally { hostEnv.removePage(msg.bridgeId) }
		})

		this.message.on('pageShow', (msg) => {
			hostEnv.showPage(msg.bridgeId, msg.hostEnv)
			// 页面出现在前台时执行
			runtime.pageShow(msg)
		})

		this.message.on('pageReady', (msg) => {
			// 页面首次渲染完毕时执行
			runtime.pageReady(msg)
		})

		this.message.on('pageAttached', (msg) => {
			// 页面根 mounted，且初始自定义组件 attached 消息均已发出。
			runtime.pageAttached(msg)
		})

		this.message.on('pageHide', (msg) => {
			if (msg.hostEnv) hostEnv.setPage(msg.bridgeId, msg.hostEnv)
			// 页面从前台变为后台时执行
			runtime.pageHide(msg)
		})

		this.message.on('pagePullDownRefresh', (msg) => {
			runtime.pagePullDownRefresh(msg)
		})

		this.message.on('pageReachBottom', (msg) => {
			runtime.pageReachBottom(msg)
		})

		this.message.on('pageShareAppMessage', (msg) => {
			const result = runtime.pageShareAppMessage(msg)
			if (msg?.success) {
				this.message.send({
					type: 'triggerCallback',
					target: 'container',
					body: {
						bridgeId: msg.bridgeId,
						id: msg.success,
						args: [result],
						data: result,
					},
				})
			}
		})

		this.message.on('pageScroll', (msg) => {
			// 页面滚动时执行
			runtime.pageScroll(msg)
		})

		this.message.on('pageResize', (msg) => {
			if (msg.hostEnv) hostEnv.setPage(msg.bridgeId, msg.hostEnv)
			// 页面尺寸变化时执行
			runtime.pageResize(msg)
		})

		this.message.on('onTabItemTap', (msg) => {
			runtime.pageTabItemTap(msg)
		})

		this.message.on('pageNotFound', (msg) => {
			emitPageNotFound(msg)
		})

		this.message.on('themeChange', (msg) => {
			emitThemeChange(msg)
		})

		this.message.on('modelUpdate', ({ bridgeId, moduleId, path, value } = {}) => {
			const instance = runtime.instances?.[bridgeId]?.[moduleId]
			if (instance && typeof instance.setData === 'function' && typeof path === 'string' && path) {
				instance.setData({ [path]: value })
			}
		})

		this.message.on('wxsTriggerEvent', ({ bridgeId, moduleId, name, detail, options } = {}) => {
			const instance = runtime.instances?.[bridgeId]?.[moduleId]
			if (instance && typeof instance.triggerEvent === 'function' && typeof name === 'string' && name) {
				instance.triggerEvent(name, detail, options)
			}
		})

		// 组件所在页面路由动画完成时执行
		this.message.on('pageRouteDone', (msg) => {
			const { bridgeId } = msg

			runtime.componentRouteDone({ bridgeId })
		})

		this.message.on('componentError', (msg) => {
			// 每当组件方法抛出错误时执行
			runtime.componentError(msg)
		})

		this.message.on('h5SdkAction', async (msg = {}) => {
			const actionName = msg?.name?.replace(/h5/i, '')
			const { url } = msg?.params?.data?.params || {}

			msg.params && (msg.params.data = {
				...msg.params?.data,
				...msg.params?.data?.params || {},
			})

			// postMessage 需要单独处理
			if (actionName === 'postMessage' && msg.parentWebViewId) {
				const { moduleId, attrs, params, parentWebViewId, nativeWebViewId, nativeWebViewMountToken } = msg
				const binding = runtime.getNativeWebViewMessageBinding(parentWebViewId, moduleId, nativeWebViewId, nativeWebViewMountToken)
				const methodName = binding ? binding.methodName : attrs?.message
				// todo 网页向小程序 postMessage 时，会在以下特定时机触发并收到消息：小程序后退、组件销毁、分享、复制链接（2.31.1）。e.detail = { data }，data是多次 postMessage 的参数组成的数组。
				// https://developers.weixin.qq.com/miniprogram/dev/component/web-view.html#%E5%B1%9E%E6%80%A7%E8%AF%B4%E6%98%8E
				const event = { detail: { data: [params?.data?.params?.data] } }
				if (binding) {
					event.type = 'message'
					event.target = binding.currentTarget
					event.currentTarget = binding.currentTarget
					event.timeStamp = Number.isFinite(binding.startedAt) ? Math.max(0, Date.now() - binding.startedAt) : 0
				}

				const data = await runtime.triggerEvent({ bridgeId: parentWebViewId, moduleId, methodName, event })

				if (data !== undefined) {
					this.message.send({
						type: 'triggerCallback',
						target: 'service',
						body: {
							bridgeId: parentWebViewId,
							moduleId,
							success: params?.success,
							data,
						},
					})
				}
			}

			actionMap[actionName]?.({ url, ...msg.params })
		})
	}
}

export default new Service()
