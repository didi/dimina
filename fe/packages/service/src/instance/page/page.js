import { filterRenderData } from '../../core/pure-data'
import { cloneDeep, isFunction } from '@dimina/common'
import { invokeAPI } from '../../api/common'
import { createIntersectionObserver } from '../../api/core/wxml/intersection-observer'
import { createMediaQueryObserver } from '../../api/core/wxml/media-query-observer'
import { createSelectorQuery } from '../../api/core/wxml/selector-query'
import message from '../../core/message'
import runtime from '../../core/runtime'
import { applyDataUpdates } from '../../core/data-update'
import { emptyEventChannel } from '../../core/event-channel'
import { invokeSafely, invokeSafelyAll } from '../../core/safe-callback'
import { beginUpdateBatch, createUpdateCallback, endUpdateBatch, enqueueUpdate } from '../../core/update-queue'
import { isChildComponent, matchComponent, resolveComponentExport, syncUpdateChildrenProps } from '../../core/utils'

const PAGE_METADATA_KEYS = new Set([
	'data',
	'options',
	'behaviors',
	'observers',
	'behaviorLifetimes',
	'behaviorPageLifetimes',
	'behaviorObservers',
	'behaviorObserverList',
	'methods',
])

// https://developers.weixin.qq.com/miniprogram/dev/reference/api/Page.html
// const lifecycleMethods = ['onLoad', 'onShow', 'onReady', 'onHide', 'onUnload',
//     'onPullDownRefresh', 'onReachBottom', 'onShareAppMessage', 'onPageScroll',
//     'onResize', 'onTabItemTap'
// ];

export class Page {
	constructor(module, opts) {
		this.initd = false
		this.opts = opts
		this.is = opts.path
		this.route = opts.path
		this.bridgeId = opts.bridgeId
		this.id = opts.bridgeId
		this.query = opts.query
		this.options = cloneDeep(opts.query || {})
		this.behaviors = module.behaviors
		this.data = cloneDeep(module.noReferenceData)
		this.__type__ = module.type
		this.__id__ = opts.moduleId
		this.__info__ = module.moduleInfo
		
		// 保存子组件 properties 绑定关系（用于同步更新）
		// 格式：{ childModuleId: { childPropName: parentDataKey } }
		this.__childPropsBindings__ = {}
		this.__pendingInitSetDataCallbacks__ = []
	}

	init({ deferInitialData = false, deferPageLoad = false } = {}) {
		this.#initMembers()
		this.#invokeInitLifecycle({ deferPageLoad })
		if (!deferInitialData) {
			this.sendInitialData()
		}
	}

	sendInitialData() {
		if (this.__initialDataSent__) {
			return
		}
		this.__initialDataSent__ = true
		message.send({
			type: this.__id__,
			target: 'render',
			body: {
				bridgeId: this.bridgeId,
				path: this.is,
				data: filterRenderData(this.data, this.__info__.options?.pureDataPattern),
			},
		})
	}

	flushInitSetDataCallbacks() {
		if (this.__pendingInitSetDataCallbacks__.length === 0) {
			return
		}

		const callbacks = this.__pendingInitSetDataCallbacks__
		this.__pendingInitSetDataCallbacks__ = []
		enqueueUpdate(this.bridgeId, this.__id__, {}, createUpdateCallback(this, callbacks))
	}

	setData(data, callback) {
		const update = applyDataUpdates(this, data, callback)
		if (!update || update.hasRenderWork === false) {
			return
		}

		if (!this.initd) {
			this.__pendingInitSetDataCallbacks__.push(...update.callbacks)
			return
		}

		// 同步更新子组件的 properties，确保与微信小程序时序一致
		const syncedChildren = syncUpdateChildrenProps(this, runtime.instances[this.bridgeId], update.changedData, update.changes)

		enqueueUpdate(
			this.bridgeId,
			this.__id__,
			update.changedData,
			createUpdateCallback(this, update.callbacks),
			update.changes,
			syncedChildren,
		)

		syncedChildren.forEach(({ child, data }) => {
			enqueueUpdate(this.bridgeId, child.__id__, data, undefined, [], [])
		})
	}

	/**
	 * 返回页面实例的唯一标识
	 */
	getPageId() {
		return this.__id__
	}

	/**
	 * 检查页面是否具有 behavior
	 */
	hasBehavior(behavior) {
		const _hasBehavior = (behaviors) => {
			if (!Array.isArray(behaviors)) {
				return false
			}
			if (behaviors.includes(behavior)) {
				return true
			}
			for (const b of behaviors) {
				if (b && b.behaviors && _hasBehavior(b.behaviors)) {
					return true
				}
			}
			return false
		}
		return _hasBehavior(this.behaviors)
	}

	/**
	 * 创建一个 SelectorQuery 对象，选择器选取范围为这个页面实例内
	 */
	createSelectorQuery() {
		return createSelectorQuery().in(this)
	}

	createIntersectionObserver(options) {
		return createIntersectionObserver(this, options)
	}

	createMediaQueryObserver(options) {
		return createMediaQueryObserver(this, options)
	}

	groupSetData(callback) {
		if (!isFunction(callback)) {
			console.warn('[service] groupSetData callback must be a function')
			return
		}
		const { bridgeId } = this
		beginUpdateBatch(bridgeId)
		try {
			callback.call(this)
		}
		finally {
			endUpdateBatch(bridgeId)
		}
	}

	animate(selector, keyframes, duration, timeline, callback) {
		if (isFunction(timeline)) {
			callback = timeline
			timeline = undefined
		}
		invokeAPI('componentAnimate', {
			moduleId: this.__id__,
			selector,
			keyframes,
			duration,
			timeline,
			success: callback,
		}, 'render')
	}

	clearAnimation(selector, options, callback) {
		if (isFunction(options)) {
			callback = options
			options = {}
		}
		invokeAPI('componentClearAnimation', {
			moduleId: this.__id__,
			selector,
			options: options || {},
			success: callback,
		}, 'render')
	}

	replaceDataOnPath(path, value) {
		const segments = Array.isArray(path) ? [...path] : []
		if (!segments.length || !segments.every(part =>
			(typeof part === 'string' && part !== '__proto__') || (Number.isInteger(part) && part >= 0),
		)) {
			console.warn('[service] invalid replaceDataOnPath path')
			return
		}
		const key = segments.map((part, index) => {
			if (typeof part === 'number') return index === 0 ? String(part) : `[${part}]`
			return (index === 0 ? '' : '.') + part.replace(/[.\[\]\\]/g, '\\$&')
		}).join('')
		this.__pendingDataReplacements__ ||= []
		this.__pendingDataReplacements__.push({ key, path: segments, value })
	}

	applyDataUpdates() {
		if (this.__pendingDataReplacements__?.length) {
			Page.prototype.setData.call(this, {})
		}
	}

	getOpenerEventChannel() {
		return this.opts.openerEventChannel ?? emptyEventChannel
	}

	/**
	 * 返回当前 tab 页直属的自定义 tabBar 组件实例。
	 * https://developers.weixin.qq.com/miniprogram/dev/framework/ability/custom-tabbar.html
	 */
	getTabBar(callback) {
		const instances = Object.values(runtime.instances[this.bridgeId] || {})
		const tabBar = instances.find(item =>
			item?.__isComponent__
			&& item.__isCustomTabBar__
			&& isChildComponent(item, this.__id__, instances),
		) || null
		if (isFunction(callback)) {
			callback(tabBar)
		}
		return tabBar
	}

	/**
	 * https://developers.weixin.qq.com/miniprogram/dev/framework/custom-component/events.html#获取组件实例
	 * 使用选择器选取页面中的组件实例对象，返回匹配到的第一个组件实例对象
	 */
	selectComponent(selector) {
		const rendered = runtime.queryComponents(this, selector, true)
		if (rendered) return resolveComponentExport(rendered[0], this)
		const children = Object.values(runtime.instances[this.bridgeId] || {})

		// 遍历所有组件查找匹配的子组件
		const matchedComponent = children.find(item =>
			isChildComponent(item, this.__id__, children) && matchComponent(selector, item),
		)

		if (!matchedComponent) {
			return null
		}

		return resolveComponentExport(matchedComponent, this)
	}

	/**
	 * 使用选择器选取页面中的组件实例对象，返回匹配到的全部组件实例对象组成的数组
	 */
	selectAllComponents(selector) {
		const rendered = runtime.queryComponents(this, selector)
		if (rendered) return rendered.map(component => resolveComponentExport(component, this))
		const children = Object.values(runtime.instances[this.bridgeId] || {})

		// 遍历所有组件查找匹配的子组件
		const matchedComponents = children.filter(item =>
			isChildComponent(item, this.__id__, children) && matchComponent(selector, item),
		)

		return matchedComponents.map(component => resolveComponentExport(component, this))
	}

	// 开发者自定义函数
	#initMembers() {
		for (const attr in this.__info__) {
			// Skip internal/metadata keys so page.options (route query) and data are never overwritten.
			if (PAGE_METADATA_KEYS.has(attr)) {
				continue
			}
			const member = this.__info__[attr]
			if (isFunction(member)) {
				this[attr] = member.bind(this)
			}
			else {
				this[attr] = cloneDeep(member)
			}
		}
	}

	#invokeInitLifecycle({ deferPageLoad = false } = {}) {
		invokeSafelyAll(this, this.__info__.behaviorLifetimes?.created, [], 'created lifetime')
		invokeSafely(this, this.created, [], 'created lifetime')
		invokeSafelyAll(this, this.__info__.behaviorLifetimes?.attached, [], 'attached lifetime')
		invokeSafely(this, this.attached, [], 'attached lifetime')

		if (deferPageLoad) {
			this.__pageLoadPending__ = true
		}
		else {
			this.pageAttached()
		}
	}

	pageAttached() {
		if (this.initd) {
			return
		}
		this.__pageLoadPending__ = false
		// Mark the page initialized before user code so setData in onLoad is
		// delivered to the render tree that has just finished mounting.
		this.initd = true
		invokeSafely(this, this.onLoad, [this.opts.query || {}], 'onLoad')
	}

	/**
	 * 页面显示/切入前台时触发。该时机不能保证页面渲染完成，如有页面/组件元素相关操作建议在 onReady 中处理
	 */
	pageShow() {
		invokeSafelyAll(this, this.__info__.behaviorPageLifetimes?.show, [], 'page show lifetime')
		invokeSafely(this, this.onShow, [], 'onShow')
	}

	pageHide() {
		invokeSafelyAll(this, this.__info__.behaviorPageLifetimes?.hide, [], 'page hide lifetime')
		invokeSafely(this, this.onHide, [], 'onHide')
	}

	pageReady() {
		invokeSafelyAll(this, this.__info__.behaviorLifetimes?.ready, [], 'ready lifetime')
		invokeSafely(this, this.ready, [], 'ready lifetime')
		invokeSafely(this, this.onReady, [], 'onReady')
	}

	pageUnload() {
		invokeSafely(this, this.onUnload, [], 'onUnload')
	}

	pageDetached() {
		invokeSafelyAll(this, this.__info__.behaviorLifetimes?.detached, [], 'detached lifetime')
		invokeSafely(this, this.detached, [], 'detached lifetime')
		this.initd = false
	}

	pageScrollTop(opts) {
		const { scrollTop } = opts
		invokeSafely(this, this.onPageScroll, [{ scrollTop }], 'onPageScroll')
	}

	pagePullDownRefresh() {
		invokeSafely(this, this.onPullDownRefresh, [], 'onPullDownRefresh')
	}

	pageReachBottom() {
		invokeSafely(this, this.onReachBottom, [], 'onReachBottom')
	}

	pageShareAppMessage(options = {}) {
		return invokeSafely(this, this.onShareAppMessage, [options], 'onShareAppMessage')
	}

	pageTabItemTap(item = {}) {
		invokeSafely(this, this.onTabItemTap, [item], 'onTabItemTap')
	}

	pageResize(size) {
		invokeSafelyAll(this, this.__info__.behaviorPageLifetimes?.resize, [size], 'page resize lifetime')
		invokeSafely(this, this.onResize, [size], 'onResize')
	}
}
