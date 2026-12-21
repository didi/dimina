import { getDataAttributes } from '@dimina/common'
import { deepToRaw } from './utils'
import { createComponentDescriptor } from './wxsDescriptor'

const initTimeStamp = Date.now()
const componentEventElement = Symbol('componentEventElement')

function useInfo() {
	const bridgeId = inject('bridgeId')
	const inheritedPath = inject('path')
	const inheritedInfo = inject(inheritedPath)
	const instance = getCurrentInstance()
	// 插槽节点仍属于声明它的组件。slotScopeIds 只是 CSS 作用域标记，不能用其数量
	// 推算事件归属；cover-view 等透传组件会改变这些标记，却没有改变声明者。
	let owner = instance.vnode.ctx
	// 只有显式声明 path 才建立事件上下文；theme 等无关 provide 不构成边界。
	while (owner?.vnode.ctx && owner.vnode.ctx !== owner && (
		owner.provides === owner.parent?.provides || !Object.prototype.hasOwnProperty.call(owner.provides, 'path')
	)) {
		owner = owner.vnode.ctx
	}
	const ownerProvides = owner?.provides
	const ownerPath = ownerProvides?.path
	const ownerInfo = ownerPath && ownerProvides[ownerPath]
	const path = ownerInfo ? ownerPath : inheritedPath
	const info = ownerInfo || inheritedInfo
	const moduleId = info.id
	// 仅跨作用域时传给内部节点；普通节点复用父级 provides，避免逐节点创建对象。
	if (path !== inheritedPath || info !== inheritedInfo) {
		provide('path', path)
		provide(path, info)
	}

	return {
		attrs: useAttrs(),
		bridgeId,
		moduleId,
		path,
	}
}

function getEventTarget(info, element) {
	// 同步派发时 DOM 可能还未挂载或没有反映本轮 WXML 属性。
	return {
		[componentEventElement]: element,
		id: String(info.attrs.id ?? ''),
		dataset: getDataAttributes(info.attrs, deepToRaw),
	}
}

function triggerComponentEvent(type, { event, detail, info, element, id, success }) {
	const currentTargetId = id == null ? undefined : String(id)
	triggerEvent(type, { event, detail, info, success, currentTarget: element, currentTargetId, componentEvent: true })
}

function getCaptureCatchHandler(attrs, type) {
	return attrs[`capture-catch${type}`] || attrs[`capture-catch:${type}`]
}

function getCaptureMutBindHandler(attrs, type) {
	return attrs[`capture-mut-bind${type}`] || attrs[`capture-mut-bind:${type}`]
}

function getCaptureBindHandler(attrs, type) {
	return attrs[`capture-bind${type}`] || attrs[`capture-bind:${type}`]
}

function getMutBindHandler(attrs, type) {
	return attrs[`mut-bind${type}`] || attrs[`mut-bind:${type}`]
}

/**
 * touchstart, touchmove, touchcancel, touchend, tap, longpress
 * @param {*} type
 * @param {*} any
 */
function triggerEvent(type, options) {
	const { event, info, capture = false } = options
	if (!info.attrs) {
		return
	}

	if (capture) {
		const captureCatch = getCaptureCatchHandler(info.attrs, type)
		if (captureCatch) {
			event?.stopPropagation()
			sendTriggerEvent(captureCatch, type, options)
			return
		}
		const captureMutBind = getCaptureMutBindHandler(info.attrs, type)
		if (captureMutBind && !event?.isMutBound?.()) {
			event?.markMutBound?.()
			sendTriggerEvent(captureMutBind, type, options)
		}
		const captureBind = getCaptureBindHandler(info.attrs, type)
		if (captureBind) {
			sendTriggerEvent(captureBind, type, options)
		}
		return
	}

	// 遍历一次attrs，分别获取bind、mut-bind和catch的处理方法
	const bindHandler = info.attrs[`bind${type}`] || info.attrs[`bind:${type}`]
	const mutBindHandler = getMutBindHandler(info.attrs, type)
	const catchHandler = info.attrs[`catch${type}`] || info.attrs[`catch:${type}`]

	// 如果有catch处理器，阻止冒泡并只执行catch
	if (catchHandler) {
		// catch 只管理小程序事件传播。原生滚动是否可继续由触摸状态机
		// 在 catchtouchmove 上结合方向、边界和嵌套滚动容器统一裁决。
		event?.stopPropagation()
		sendTriggerEvent(catchHandler, type, options)
		return
	}

	if (mutBindHandler && !event?.isMutBound?.()) {
		event?.markMutBound?.()
		sendTriggerEvent(mutBindHandler, type, options)
	}

	// 没有catch时，执行bind
	if (bindHandler) {
		sendTriggerEvent(bindHandler, type, options)
	}
}

/**
 * 把一个触摸点整理成小程序侧的 Touch 对象。
 * 带 x / y 的触摸点对应官方的 CanvasTouch 对象，x / y 是相对画布左上角的坐标。
 * https://developers.weixin.qq.com/miniprogram/dev/framework/view/wxml/event.html
 */
function mapTouchPoint(touch) {
	const point = {
		clientX: touch.clientX,
		clientY: touch.clientY,
		force: touch.force,
		identifier: touch.identifier,
		pageX: touch.pageX,
		pageY: touch.pageY,
		screenX: touch.screenX,
		screenY: touch.screenY,
	}
	if (touch.x !== undefined && touch.y !== undefined) {
		point.x = touch.x
		point.y = touch.y
	}
	return point
}

/**
 * https://developers.weixin.qq.com/miniprogram/dev/framework/view/wxml/event.html
 * @param {*} methodName
 * @param {string} type
 * @param {*} param
 * @param {Element|object} [param.currentTarget] 绑定事件的组件根节点，或挂载前的 WXML 属性
 * @param {string} [param.currentTargetId] 组件声明的 id，供 id 保留在内部原生控件的组件使用
 * @param {Element} [param.eventPathCurrentTarget] 转发原生事件时用来查找 target 和 mark 的实际监听节点
 */
function sendTriggerEvent(methodName, type, { detail = {}, info, success, event = {}, currentTarget, currentTargetId, eventPathCurrentTarget, componentEvent = false }) {
	const { target, pageX, pageY, changedTouches = [], touches = [] } = componentEvent ? {} : event
	const { bridgeId, moduleId } = info
	// 容器组件（radio-group、checkbox-group 等）用子项的那次事件派发自己的事件，
	// 而 currentTarget 按定义是绑定处理器的那个元素，所以由容器显式给出自己的根元素。
	const eventCurrentTarget = componentEvent ? getEventTarget(info, currentTarget) : (currentTarget ?? event.currentTarget)
	const hasComponentTarget = eventCurrentTarget && Object.prototype.hasOwnProperty.call(eventCurrentTarget, componentEventElement)
	const currentTargetElement = hasComponentTarget ? eventCurrentTarget[componentEventElement] : eventCurrentTarget
	const wxmlInfo = window.__diminaEventInfo?.(target, eventPathCurrentTarget ?? currentTargetElement, moduleId, componentEvent)
	// 局部更新 data-* 对象时 DOM 上的副本可能仍是旧值。转发事件的路径节点与
	// 绑定节点不一致时，不能把前者的 dataset 当成后者的。
	const listenerDataset = !eventPathCurrentTarget || eventPathCurrentTarget === currentTargetElement
		? wxmlInfo?.currentTargetDataset
		: undefined

	if (pageX !== undefined && pageY !== undefined) {
		detail.x = pageX
		detail.y = pageY
	}

	const currentTargetInfo = eventCurrentTarget
		? {
				id: currentTargetId ?? eventCurrentTarget.id,
				dataset: listenerDataset ? deepToRaw(listenerDataset) : { ...eventCurrentTarget.dataset, ...eventCurrentTarget._ds },
				offsetLeft: currentTargetElement?.offsetLeft,
				offsetTop: currentTargetElement?.offsetTop,
			}
		: {}
	const targetInfo = target
		? {
				id: target.id,
				dataset: { ...target.dataset, ...target._ds },
				offsetLeft: target.offsetLeft,
				offsetTop: target.offsetTop,
			}
		: {}

	const eventPayload = {
		type, // 代表事件的类型
		timeStamp: Date.now() - initTimeStamp, // 页面打开到触发事件所经过的毫秒数
		detail, // 自定义事件所携带的数据
		currentTarget: currentTargetInfo, // 当前处理事件的元素（即绑定事件监听器的元素）
		target: componentEvent ? currentTargetInfo : targetInfo, // 触发事件的元素
		mark: {},
		changedTouches: Array.from(changedTouches).map(mapTouchPoint),
		touches: Array.from(touches).map(mapTouchPoint),
	}
	if (componentEvent) {
		const marks = Object.entries(info.attrs).filter(([key]) => key.startsWith('mark:'))
			.map(([key, value]) => [key.slice(5), deepToRaw(value)])
		eventPayload.mark = { ...wxmlInfo?.mark, ...Object.fromEntries(marks) }
	}
	else if (wxmlInfo) {
		eventPayload.target = wxmlInfo.target
		eventPayload.mark = wxmlInfo.mark
	}
	// WXS 渲染层响应事件：属性绑定的处理函数直接在渲染线程执行，并注入 event.instance 与 ownerInstance
	if (typeof methodName === 'function') {
		const scopeElement = window.__diminaGetWxsScope?.(moduleId) || document.body
		const ownerContext = { bridgeId, moduleId, scopeElement }
		const ownerInstance = createComponentDescriptor(scopeElement, ownerContext)
		const dataset = hasComponentTarget || listenerDataset ? currentTargetInfo.dataset : undefined
		const instance = createComponentDescriptor(currentTargetElement, ownerContext, dataset)
		const wxsEvent = { ...eventPayload, instance }
		const result = methodName(wxsEvent, ownerInstance)
		if (result === false) {
			event?.stopPropagation?.()
		}
		return
	}
	const successId = success && window.__callback.store(success)
	window.__message.send({
		type: 't',
		target: 'service',
		body: {
			bridgeId,
			moduleId,
			methodName,
			success: successId,
			event: eventPayload,
		},
	})
}

function invokeAPI(apiName, { params, bridgeId }) {
	window.__message.invoke({
		type: 'invokeAPI',
		target: 'container',
		body: {
			name: apiName,
			bridgeId,
			params,
		},
	})
}

/**
 * Invokes a container API from the render thread and routes callbacks back to
 * the render callback registry through the service thread.
 */
function invokeAPIWithCallback(apiName, { params = {}, bridgeId, success, fail, complete }) {
	let successId
	let failId
	let completeId
	const callbackRegistry = window.__callback

	if (success) successId = callbackRegistry.store(success)
	if (fail) failId = callbackRegistry.store(fail)
	completeId = callbackRegistry.store((data) => {
		complete?.(data)
		callbackRegistry.remove(successId)
		callbackRegistry.remove(failId)
	})

	window.__message.send({
		type: 'componentInvokeAPI',
		target: 'service',
		body: {
			apiName,
			bridgeId,
			callbacks: { complete: completeId, fail: failId, success: successId },
			params,
		},
	})
}

function onEvent(eventName, callback) {
	const handler = (msg) => {
		callback?.(msg)
	}
	window.__message.on(eventName, handler)
	return () => window.__message.off(eventName, handler)
}

function offEvent(eventName, callback) {
	window.__message.off(eventName, callback)
}

/**
 * 检查元素是否有指定事件类型的相关属性
 * @param {object} info 组件信息对象
 * @param {string} eventType 事件类型，默认为 'tap'
 * @returns {boolean} 是否有相关属性
 */
function hasEvent(info, eventType = 'tap') {
	const attrs = info.attrs || {}
	return !!(
		attrs[`bind${eventType}`]
		|| attrs[`bind:${eventType}`]
		|| attrs[`catch${eventType}`]
		|| attrs[`catch:${eventType}`]
		|| attrs[`mut-bind${eventType}`]
		|| attrs[`mut-bind:${eventType}`]
		|| attrs[`capture-bind${eventType}`]
		|| attrs[`capture-bind:${eventType}`]
		|| attrs[`capture-catch${eventType}`]
		|| attrs[`capture-catch:${eventType}`]
		|| attrs[`capture-mut-bind${eventType}`]
		|| attrs[`capture-mut-bind:${eventType}`]
	)
}

/**
 * 检查元素是否有指定事件类型的catch属性，支持写法：catchtouchstart、catch:touchstart、capture-catch:touchstart
 * @param {object} info 组件信息对象
 * @param {string} eventType 事件类型，默认为 'tap'
 * @returns {boolean} 是否有catch属性
 */
function hasCatchEvent(info, eventType = 'tap') {
	const attrs = info.attrs || {}
	return !!(
		attrs[`catch${eventType}`]
		|| attrs[`catch:${eventType}`]
		|| attrs[`capture-catch${eventType}`]
		|| attrs[`capture-catch:${eventType}`]
	)
}

function hasCaptureEvent(info, eventType = 'tap') {
	const attrs = info.attrs || {}
	return !!(
		attrs[`capture-bind${eventType}`]
		|| attrs[`capture-bind:${eventType}`]
		|| attrs[`capture-catch${eventType}`]
		|| attrs[`capture-catch:${eventType}`]
		|| attrs[`capture-mut-bind${eventType}`]
		|| attrs[`capture-mut-bind:${eventType}`]
	)
}

// Canvas 的 disable-scroll 只随触摸阶段或 longtap 绑定生效。
const CANVAS_GESTURES = ['touchstart', 'touchmove', 'touchend', 'touchcancel', 'longtap']
const INTERACTION_EVENTS = ['tap', 'longpress', 'canceltap', ...CANVAS_GESTURES]

function hasCanvasGesture(info) {
	return CANVAS_GESTURES.some(eventType => hasEvent(info, eventType))
}

/**
 * 组件是否绑定了任意手势事件，决定要不要安装 useTouchEvents
 * @param {object} info 组件信息对象
 * @returns {boolean} 是否绑定了任意手势事件
 */
function hasInteractionEvent(info) {
	return INTERACTION_EVENTS.some(eventType => hasEvent(info, eventType))
}

export { getEventTarget, hasCanvasGesture, hasCaptureEvent, hasCatchEvent, hasEvent, hasInteractionEvent, invokeAPI, invokeAPIWithCallback, offEvent, onEvent, triggerComponentEvent, triggerEvent, useInfo }
