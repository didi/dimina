import { cloneDeep, isFunction, LinkedOrder, WxmlTree } from '@dimina/common'
import { emitAppHide, emitAppShow, reportAppError } from './app-events'
import { invokeSafely } from './safe-callback'
import { App } from '../instance/app/app'
import { Component } from '../instance/component/component'
import { ComponentModule } from '../instance/component/component-module'
import { Page } from '../instance/page/page'
import { PageModule } from '../instance/page/page-module'
import loader from './loader'
import router from './router'

function compareRenderOrder(a, b) {
	return (a.__renderOrder__ ?? Infinity) - (b.__renderOrder__ ?? Infinity)
}

class Runtime {
	constructor() {
		this.replayingMoveOrders = new Map()
		this.app = undefined
		this.defaultApp = {}
		this.appLaunchOptions = {}
		this.appEnterOptions = {}
		this.instances = {}
		this.wxmlTrees = new Map()
		this.pageStates = new Map()
		this.runtimeType = 'miniProgram'
		this.gameLaunched = false
	}

	setRuntimeType(runtimeType) {
		this.runtimeType = runtimeType === 'game' ? 'game' : 'miniProgram'
	}

	isMiniGame() {
		return this.runtimeType === 'game'
	}

	setAppLaunchOptions(options) {
		if (!this.app) {
			this.appLaunchOptions = this.normalizeAppOptions(options)
			this.appEnterOptions = this.appLaunchOptions
		}
	}

	normalizeAppOptions(options = {}) {
		const { pagePath, path = pagePath, ...rest } = options || {}
		const normalized = {
			...rest,
			path,
		}
		for (const key of Object.keys(normalized)) {
			if (normalized[key] === undefined) {
				delete normalized[key]
			}
		}
		return normalized
	}

	getAppLaunchOptions() {
		return { ...this.appLaunchOptions }
	}

	getAppEnterOptions() {
		return { ...this.appEnterOptions }
	}

	getApp(options = {}) {
		return options.allowDefault ? this.app || this.defaultApp : this.app
	}

	getPageState(bridgeId) {
		if (!this.pageStates.has(bridgeId)) {
			this.pageStates.set(bridgeId, {
				hidden: false,
				pendingReady: false,
				pendingShow: false,
				ready: false,
				shown: false,
			})
		}
		return this.pageStates.get(bridgeId)
	}

	queuePendingEvent(instance, payload) {
		instance.__pendingRuntimeEvents__ = instance.__pendingRuntimeEvents__ || []
		return new Promise((resolve, reject) => {
			instance.__pendingRuntimeEvents__.push({
				...payload,
				resolve,
				reject,
			})
		})
	}

	async flushPendingEvents(instance) {
		const pendingEvents = instance?.__pendingRuntimeEvents__ || []
		instance.__pendingRuntimeEvents__ = []

		for (const pendingEvent of pendingEvents) {
			try {
				const result = await this.dispatchEvent(pendingEvent)
				pendingEvent.resolve(result)
			}
			catch (error) {
				pendingEvent.reject(error)
			}
		}
	}

	dispatchEvent({ instance, bridgeId, moduleId, methodName, event }) {
		if (isFunction(instance[methodName])) {
			const result = invokeSafely(instance, instance[methodName], [event], `event ${methodName}`)
			if (result && isFunction(result.then)) {
				return Promise.resolve(result).catch((error) => {
					if (isFunction(instance.componentError)) {
						instance.componentError(error)
					}
					reportAppError(error)
					console.error(`[service] event ${methodName} error:`, error)
					return undefined
				})
			}
			return result
		}
		console.warn(`[service] triggerEvent ${bridgeId} ${moduleId}, is: ${instance.is}, method: ${methodName} is not exist`)
	}

	createApp(opts = this.appLaunchOptions) {
		// app 实例只有一个，避免重复创建
		if (this.app) {
			console.log('[service] app instance already existed')
			return
		}

		const appOptions = this.normalizeAppOptions(opts)
		const appModule = loader.getAppModule()

		if (!appModule) {
			console.log('[service] app instance is not exist')
			return
		}

		console.log('[service] create app instance')

		// 与微信基础库一致：allowDefault 返回的占位对象会在 App 声明时
		// 覆盖合并到 App 配置中，随后为下一次声明重置占位对象。
		Object.assign(appModule.moduleInfo, this.defaultApp)
		this.defaultApp = {}
		this.appLaunchOptions = appOptions
		this.appEnterOptions = appOptions
		this.app = new App(appModule, appOptions)
	}

	appShow(options) {
		if (options && Object.keys(options).length > 0) {
			this.appEnterOptions = this.normalizeAppOptions(options)
		}
		if (this.app) {
			this.app.appShow(this.appEnterOptions)
		}
		else if (this.isMiniGame() && this.gameLaunched) {
			emitAppShow(this.appEnterOptions)
		}
	}

	appHide() {
		if (this.app) {
			this.app.appHide()
		}
		else if (this.isMiniGame() && this.gameLaunched) {
			emitAppHide()
		}
	}

	gameLaunch() {
		if (!this.isMiniGame() || this.gameLaunched) {
			return
		}
		this.gameLaunched = true
		emitAppShow(this.appEnterOptions)
	}

	stackShow(stackId) {
		router.pushStack(stackId)
	}

	stackHide(stackId) {
		router.popStack(stackId)
	}

	switchTab(bridgeId, options) {
		router.switchTab(bridgeId, this.getPageInstance(bridgeId), options)
	}

	/**
	 * 渲染层创建映射实例
	 * [Render]componentCreated -> [Container]createInstance ->[Service]createInstance
	 * @param {*} opts
	 */
	createInstance(opts) {
		const { bridgeId, moduleId, path, query, eventAttr, pageId, parentId, ownerId, properties, propertyNames, targetInfo, stackId, deferPageStack, openerEventChannel, isCustomTabBar = false, deferInitialData = false, deferPageLoad = false } = opts

		const module = loader.getModuleByPath(path)
		if (!module) {
			console.error(`[service] ${path} not exist`)
			return
		}

		console.log(`[service] create instance ${path}`)

		this.instances[bridgeId] = this.instances[bridgeId] || {}

		if (module.type === ComponentModule.type) {
			const component = new Component(module, {
				bridgeId,
				moduleId,
				path,
				isCustomTabBar,
				query,
				openerEventChannel,
				eventAttr,
				pageId,
				parentId,
				ownerId,
				properties,
				propertyNames,
				targetInfo,
			})
			this.instances[bridgeId][moduleId] = component
			if (!module.isComponent) {
				router.push(component, stackId, deferPageStack)
			}
			component.init({ deferInitialData, deferPageLoad })
			const state = this.getPageState(bridgeId)
			if (!module.isComponent && state.pendingShow && !state.hidden) {
				this.pageShow({ bridgeId, moduleId })
			}
			
			return component
		}
		else if (module.type === PageModule.type) {
			const page = new Page(module, {
				bridgeId,
				moduleId,
				path,
				query,
				openerEventChannel,
			})
			this.instances[bridgeId][moduleId] = page
			router.push(page, stackId, deferPageStack)
			page.init({ deferInitialData, deferPageLoad })
			const state = this.getPageState(bridgeId)
			if (state.pendingShow && !state.hidden) {
				this.pageShow({ bridgeId, moduleId })
			}
			return page
		}
		else {
			console.error(`[service] ${module.type} instance is not exist.`)
		}
	}

	orderRelationNodes(bridgeId, nodes) {
		const order = this.replayingMoveOrders.get(bridgeId)
		if (!order) return [...nodes].sort(compareRenderOrder)
		const remaining = new Map(nodes.map(node => [node.__id__, node]))
		const ordered = []
		for (const id of order) {
			if (!remaining.has(id)) continue
			ordered.push(remaining.get(id))
			remaining.delete(id)
			if (!remaining.size) return ordered
		}
		return [...ordered, ...remaining.values()]
	}

	clearChildPropBindings(bridgeId, instance) {
		if (!instance.__propBindingParentId__) return
		const parent = this.instances[bridgeId]?.[instance.__propBindingParentId__]
		if (parent?.__childPropsBindings__) delete parent.__childPropsBindings__[instance.__id__]
		instance.__propBindingParentId__ = undefined
	}

	wxmlTreeUpdated({ bridgeId, nodes, changes, order }) {
		if (!this.instances[bridgeId]) return
		if (nodes) {
			this.wxmlTrees.set(bridgeId, new WxmlTree(nodes))
		}
		else {
			const tree = this.wxmlTrees.get(bridgeId)
			if (!tree) return
			if (order) {
				// Reuse unchanged records in committed order, dropping removed nodes.
				const updates = new Map(changes.map(node => [node.nodeId, node]))
				const records = order.map(id => updates.get(id) || tree.nodes.get(id))
				this.wxmlTrees.set(bridgeId, new WxmlTree(records))
			}
			else {
				// Attribute-only updates keep all existing index references valid.
				for (const node of changes) {
					const current = tree.nodes.get(node.nodeId)
					for (const key in current) {
						if (!Object.hasOwn(node, key)) delete current[key]
					}
					Object.assign(current, node)
				}
			}
		}
		for (const node of nodes || changes) {
			const instance = node.componentId && this.instances[bridgeId]?.[node.componentId]
			if (!instance) continue
			instance.id = node.id
			instance.dataset = node.dataset
			instance.__targetInfo__ = { id: node.id, class: node.class, dataset: node.dataset }
		}
	}

	getNativeWebViewMessageBinding(bridgeId, moduleId, nativeId, nativeMountToken) {
		const tree = this.wxmlTrees.get(bridgeId)
		if (!tree || typeof nativeId !== 'string' || typeof nativeMountToken !== 'string' || !nativeMountToken) return
		let match
		for (const node of tree.nodes.values()) {
			if (node.tag !== 'web-view' || node.scopeId !== moduleId || node.nativeId !== nativeId) continue
			if (node.nativeMountToken !== nativeMountToken) continue
			if (match) return
			match = node
		}
		if (match) {
			const binding = match.eventAttr?.message
			return {
				methodName: binding?.catch || binding?.bind,
				currentTarget: cloneDeep(tree.targetInfo(match)),
				startedAt: match.nativeMountStartedAt,
			}
		}
	}

	queryComponents(instance, selector, single = false) {
		const tree = this.wxmlTrees.get(instance.bridgeId)
		if (!tree) return null
		return tree.query(instance.__id__, selector, single).map(node => {
			const component = node.componentId && this.instances[instance.bridgeId]?.[node.componentId]
			return component || null
		})
	}

	moduleTreeUpdated({ bridgeId, nodes, moved, moveSteps }) {
		const instances = this.instances[bridgeId]
		if (!instances) return
		const replay = moveSteps?.length ? new LinkedOrder(
			Object.values(instances).filter(instance => instance.__renderOrder__ !== undefined)
				.sort(compareRenderOrder).map(instance => instance.__id__),
		) : undefined
		const movedIds = new Set(moved)
		for (const { moduleId, parentId, order } of nodes) {
			const instance = instances[moduleId]
			if (!instance || moduleId === parentId) continue
			instance.__renderOrder__ = order
			if (parentId && instances[parentId] && instance.__parentId__ !== parentId) {
				if (instance.__propBindingParentId__ !== instance.__ownerId__) this.clearChildPropBindings(bridgeId, instance)
				instance.__parentId__ = parentId
				if (instance.__componentAttached__) movedIds.add(moduleId)
			}
		}
		if (!replay && movedIds.size === 0) return
		const postOrder = this.getInstancesInTreeOrder(bridgeId, { postOrder: true })
		if (replay) {
			const postIndex = new Map(postOrder.map((instance, index) => [instance.__id__, index]))
			const previousReplay = this.replayingMoveOrders.get(bridgeId)
			this.replayingMoveOrders.set(bridgeId, replay)
			try {
				for (const { ids, beforeId } of moveSteps) {
					for (const id of ids) {
						replay.insertBefore(id, beforeId)
						movedIds.delete(id)
					}
					for (const id of [...ids].sort((a, b) => postIndex.get(a) - postIndex.get(b))) {
						if (instances[id]?.__componentAttached__) instances[id].componentMoved()
					}
				}
			}
			finally {
				if (previousReplay) this.replayingMoveOrders.set(bridgeId, previousReplay)
				else this.replayingMoveOrders.delete(bridgeId)
			}
		}
		for (const instance of postOrder) {
			if (instance.__componentAttached__ && movedIds.has(instance.__id__)) instance.componentMoved()
		}
	}

	moduleAttached(opts) {
		const { bridgeId, moduleId, parentId } = opts
		const instance = this.instances[bridgeId]?.[moduleId]
		if (!instance || instance.__type__ !== ComponentModule.type || !instance.__isComponent__) {
			return
		}
		if (instance.__componentAttached__ || instance.__componentAttaching__) {
			return
		}
		if (parentId && this.instances[bridgeId]?.[parentId]) {
			instance.__parentId__ = parentId
		}

		const parent = this.instances[bridgeId]?.[instance.__parentId__]
		if (parent?.__isComponent__ && !parent.__componentAttached__) {
			instance.__componentAttachPending__ = true
			return
		}
		instance.__componentAttachPending__ = false
		instance.__componentAttaching__ = true
		try {
			// exparser 在调用 attached 前先把实例标记为已进入节点树。
			instance.__componentAttached__ = true
			instance.componentAttached()

			instance.__componentAttaching__ = false
			const state = this.getPageState(bridgeId)
			if (state.shown && !instance.__pageShown__) {
				instance.__pageShown__ = true
				if (!state.ready) {
					// The first visibility signal can cross the render thread's initial
					// attachment messages. Preserve that initial show, but do not
					// synthesize show for components inserted after page onReady.
					instance.pageShow()
				}
			}

			const children = Object.values(this.instances[bridgeId] || {}).filter(child => (
				child?.__parentId__ === moduleId && child.__componentAttachPending__
			))
			children.sort(compareRenderOrder)
			for (const child of children) {
				this.moduleAttached({ bridgeId, moduleId: child.__id__ })
			}

			if (instance.__pendingReadyOpts__) {
				const pendingReadyOpts = instance.__pendingReadyOpts__
				delete instance.__pendingReadyOpts__
				this.moduleReady(pendingReadyOpts)
			}
		}
		finally {
			instance.__componentAttaching__ = false
		}
	}

	moduleReady(opts) {
		const { bridgeId, moduleId, propBindings, eventPath } = opts
		const instance = this.instances[bridgeId]?.[moduleId]

		if (!instance) {
			return
		}

		if (Array.isArray(eventPath)) {
			instance.__eventPath__ = eventPath
		}
		
		// 插槽的渲染父节点负责组件关系，属性表达式则在声明方的数据中求值。
		if (propBindings) {
			const ownerId = instance.__ownerId__ || instance.__parentId__
			const owner = this.instances[bridgeId]?.[ownerId]
			if (owner) {
				owner.__childPropsBindings__ ||= {}
				owner.__childPropsBindings__[moduleId] = propBindings
				instance.__propBindingParentId__ = ownerId
			}
		}

		if (instance.__type__ === ComponentModule.type) {
			if (instance.__isComponent__ && !instance.__componentAttached__) {
				instance.__pendingReadyOpts__ = opts
				return
			}
			if (instance.__componentReadied__) {
				return
			}
			const pageInstance = this.getPageInstance(bridgeId)
			if (instance.__isComponent__ && pageInstance?.__pageLoadPending__) {
				instance.__pendingReadyOpts__ = opts
				return
			}
			const parent = this.instances[bridgeId]?.[instance.__parentId__]
			if (parent?.__isComponent__ && !parent.__componentReadied__) {
				instance.__pendingReadyOpts__ = opts
				return
			}
			delete instance.__pendingReadyOpts__
			// Mark ready before invoking user code so re-entrant messages cannot
			// dispatch the lifetime twice.
			instance.__componentReadied__ = true
			instance.componentReadied()
			this.flushPendingEvents(instance)
			instance.flushInitSetDataCallbacks?.()
			
			// 检查是否可以调用页面的 onReady
			if (pageInstance) {
				this.checkAndCallPageReady(bridgeId, pageInstance.__id__)
			}

			const children = Object.values(this.instances[bridgeId] || {})
				.filter(child => child?.__parentId__ === moduleId && child.__pendingReadyOpts__)
				.sort(compareRenderOrder)
			for (const child of children) {
				if (child.__pendingReadyOpts__) this.moduleReady(child.__pendingReadyOpts__)
			}
		}
	}

	pageAttached(opts) {
		const { bridgeId } = opts
		const pageInstance = this.getPageInstance(bridgeId)
		if (!pageInstance?.__pageLoadPending__) {
			return
		}

		pageInstance.pageAttached()
		const state = this.getPageState(bridgeId)
		if (state.pendingShow && !state.hidden) {
			this.pageShow({ bridgeId, moduleId: pageInstance.__id__ })
		}

		// mR can arrive before the page-root mounted acknowledgement. Release
		// those ready callbacks only after onLoad/onShow, parent before child.
		this.getInstancesInTreeOrder(bridgeId)
			.filter(instance => instance?.__isComponent__ && instance.__pendingReadyOpts__)
			.forEach((instance) => {
				if (instance.__pendingReadyOpts__) this.moduleReady(instance.__pendingReadyOpts__)
			})
	}

	isDescendantInstance(candidate, ancestor, bridgeId) {
		let current = candidate
		while (current?.__parentId__) {
			if (current.__parentId__ === ancestor.__id__) {
				return true
			}
			current = this.instances[bridgeId]?.[current.__parentId__]
		}
		return false
	}

	moduleUnmounted(opts) {
		const { bridgeId, moduleId } = opts
		const instance = this.instances[bridgeId]?.[moduleId]

		if (!instance) {
			return
		}

		if (instance.__type__ === ComponentModule.type) {
			if ((!instance.__isComponent__ || instance.__componentAttached__) && !instance.__componentDetached__) {
				instance.__componentDetached__ = true
				instance.componentDetached()
			}
		}
		this.clearChildPropBindings(bridgeId, instance)
		delete this.instances[bridgeId][moduleId]
	}

	pageShow(opts) {
		const { bridgeId } = opts
		const state = this.getPageState(bridgeId)
		state.hidden = false
		state.pendingShow = true
		const instances = this.instances[bridgeId]

		// 首次进入时模块可能不存在
		if (!instances) {
			return
		}
		const pageInstance = this.getPageInstance(bridgeId)
		if (!pageInstance?.initd) {
			return
		}
		if (state.shown) {
			state.pendingShow = false
			return
		}
		state.shown = true
		state.pendingShow = false

		const pageInstances = []

		const orderedInstances = this.getInstancesInTreeOrder(bridgeId)

		orderedInstances.forEach((instance) => {
			if (!instance) {
				return
			}
			if (instance.__type__ === PageModule.type) {
				pageInstances.push(instance)
			}
			else if (instance.__type__ === ComponentModule.type) {
				if (!instance.__isComponent__) {
					pageInstances.push(instance)
				}
				else if (instance.__componentAttached__ && !instance.__pageShown__) {
					instance.__pageShown__ = true
					instance.pageShow()
				}
			}
		})

		// 在循环结束后，统一调用页面的 pageShow 方法
		pageInstances.forEach((instance) => {
			instance.pageShow()
		})

		if (state.pendingReady) {
			this.pageReady({ ...opts, moduleId: pageInstance.__id__ })
		}
	}

	pageReady(opts) {
		const { bridgeId, moduleId } = opts
		const state = this.getPageState(bridgeId)
		state.pendingReady = true
		const instance = this.instances[bridgeId]?.[moduleId]

		if (!instance) {
			return
		}

		if (state.hidden || !state.shown || state.ready) {
			return
		}
		
		// 标记页面准备就绪，但延迟调用 onReady
		// 等待所有组件的 ready 执行完毕后再调用
		instance.__pageReadyPending__ = true
		instance.flushInitSetDataCallbacks?.()
		
		// 检查是否所有组件都已经准备就绪
		this.checkAndCallPageReady(bridgeId, moduleId)
	}

	/**
	 * 检查并调用页面的 onReady
	 * 确保所有组件的 ready 都已执行完毕
	 */
	/**
	 * 获取指定 bridgeId 下的页面实例
	 */
	getPageInstance(bridgeId) {
		const instances = this.instances[bridgeId]
		if (!instances) {
			return null
		}

		return Object.values(instances).find(instance => {
			return instance && (
				instance.__type__ === PageModule.type || 
				(instance.__type__ === ComponentModule.type && !instance.__isComponent__)
			)
		})
	}

	checkAndCallPageReady(bridgeId, moduleId) {
		const state = this.getPageState(bridgeId)
		const instance = this.instances[bridgeId]?.[moduleId]
		if (!instance || !instance.__pageReadyPending__ || !state.shown || state.ready) {
			return
		}

		const instances = this.instances[bridgeId]
		if (!instances) {
			// 没有组件，直接调用页面 onReady
			instance.__pageReadyPending__ = false
			state.pendingReady = false
			state.ready = true
			instance.pageReady()
			return
		}

		// 检查是否还有组件未准备就绪
		const pendingComponents = Object.values(instances).filter(componentInstance => {
			return componentInstance && 
				componentInstance.__type__ === ComponentModule.type && 
				componentInstance.__isComponent__ &&
				componentInstance.initd &&
				!componentInstance.__componentReadied__
		})

		if (pendingComponents.length === 0) {
			// 所有组件都已准备就绪，调用页面 onReady
			instance.__pageReadyPending__ = false
			state.pendingReady = false
			state.ready = true
			instance.pageReady()
		}
	}

	pageHide(opts) {
		const { bridgeId } = opts
		const state = this.getPageState(bridgeId)
		state.hidden = true
		state.pendingShow = false
		if (!state.shown) {
			return
		}
		state.shown = false
		const instances = this.instances[bridgeId]
		if (!instances) {
			return
		}

		const pageInstances = []

		const orderedInstances = this.getInstancesInTreeOrder(bridgeId)

		orderedInstances.forEach((instance) => {
			if (!instance) {
				return
			}
			if (instance.__type__ === PageModule.type) {
				pageInstances.push(instance)
			}
			else if (instance.__type__ === ComponentModule.type) {
				if (!instance.__isComponent__) {
					pageInstances.push(instance)
				}
				else if (instance.__componentAttached__ && instance.__pageShown__) {
					instance.__pageShown__ = false
					instance.pageHide()
				}
			}
		})

		// 在循环结束后，统一调用页面的 pageHide 方法
		pageInstances.forEach((instance) => {
			if (!instance) {
				return
			}
			instance.pageHide()
		})
	}

	pageUnload(opts) {
		const { bridgeId } = opts
		const instances = this.instances[bridgeId]

		if (!instances) {
			this.wxmlTrees.delete(bridgeId)
			this.pageStates.delete(bridgeId)
			router.remove(bridgeId)
			return
		}
		const state = this.getPageState(bridgeId)
		if (state.unloading) {
			return
		}
		state.unloading = true

		const pageInstance = this.getPageInstance(bridgeId)
		// WeChat dispatches the page's onUnload before tearing down its component
		// subtree. The page root itself detaches after every descendant.
		pageInstance?.pageUnload()

		const customComponents = this.getInstancesInTreeOrder(bridgeId, { postOrder: true })
			.filter(instance => instance?.__type__ === ComponentModule.type && instance.__isComponent__)

		customComponents.forEach((instance) => {
			if (instance.__componentAttached__ && !instance.__componentDetached__) {
				instance.__componentDetached__ = true
				instance.componentDetached()
			}
		})

		if (pageInstance?.__type__ === ComponentModule.type && !pageInstance.__componentDetached__) {
			pageInstance.__componentDetached__ = true
			pageInstance.componentDetached()
		}
		else if (pageInstance?.__type__ === PageModule.type) {
			pageInstance.pageDetached?.()
		}

		router.remove(bridgeId)

		delete this.instances[bridgeId]
		this.wxmlTrees.delete(bridgeId)
		this.pageStates.delete(bridgeId)
	}

	getInstancesInTreeOrder(bridgeId, { postOrder = false } = {}) {
		const instances = Object.values(this.instances[bridgeId] || {}).filter(Boolean)
		const byId = new Map(instances.map(instance => [instance.__id__, instance]))
		const childrenByParentId = new Map()
		const roots = []

		for (const instance of instances) {
			if (instance.__parentId__ && byId.has(instance.__parentId__)) {
				const children = childrenByParentId.get(instance.__parentId__) || []
				children.push(instance)
				childrenByParentId.set(instance.__parentId__, children)
			}
			else {
				roots.push(instance)
			}
		}

		roots.sort(compareRenderOrder)
		for (const children of childrenByParentId.values()) children.sort(compareRenderOrder)

		const ordered = []
		const visited = new Set()
		const visit = (instance) => {
			if (!instance || visited.has(instance)) {
				return
			}
			visited.add(instance)
			if (!postOrder) {
				ordered.push(instance)
			}
			for (const child of childrenByParentId.get(instance.__id__) || []) {
				visit(child)
			}
			if (postOrder) {
				ordered.push(instance)
			}
		}

		roots.forEach(visit)
		// Keep malformed/orphaned cycles observable and deterministic instead of
		// silently dropping them from lifecycle delivery.
		instances.forEach(visit)
		return ordered
	}

	pageScroll(opts) {
		const { bridgeId, moduleId, scrollTop } = opts
		const instance = this.instances[bridgeId]?.[moduleId]

		if (!instance) {
			return
		}
		instance.pageScrollTop({ scrollTop })
	}

	pagePullDownRefresh({ bridgeId }) {
		this.getPageInstance(bridgeId)?.pagePullDownRefresh()
	}

	pageReachBottom({ bridgeId }) {
		this.getPageInstance(bridgeId)?.pageReachBottom()
	}

	pageShareAppMessage({ bridgeId, ...options }) {
		return this.getPageInstance(bridgeId)?.pageShareAppMessage(options)
	}

	pageTabItemTap({ bridgeId, ...item }) {
		this.getPageInstance(bridgeId)?.pageTabItemTap(item)
	}

	pageResize(opts) {
		const { bridgeId, size } = opts
		const instances = this.instances[bridgeId]

		if (!instances) {
			return
		}

		const pageInstances = []
		const orderedInstances = this.getInstancesInTreeOrder(bridgeId)

		orderedInstances.forEach((instance) => {
			if (!instance) {
				return
			}
			if (instance.__type__ === PageModule.type) {
				pageInstances.push(instance)
			}
			else if (instance.__type__ === ComponentModule.type) {
				if (!instance.__isComponent__) {
					pageInstances.push(instance)
				}
				else if (instance.__componentAttached__) {
					instance.pageResize(size)
				}
			}
		})

		pageInstances.forEach(instance => instance.pageResize(size))
	}

	componentError(opts) {
		const { bridgeId, moduleId, error } = opts
		const instance = this.instances[bridgeId]?.[moduleId]

		if (!instance) {
			return
		}

		if (instance.__type__ === ComponentModule.type) {
			instance.componentError(error)
		}
		reportAppError(error)
	}

	componentRouteDone(opts) {
		const { bridgeId } = opts
		const instances = this.instances[bridgeId]

		if (!instances) {
			return
		}

		this.getInstancesInTreeOrder(bridgeId)
			.forEach((instance) => {
				if (instance?.__type__ === ComponentModule.type && (!instance.__isComponent__ || instance.__componentAttached__)) {
					instance.componentRouteDone()
				}
			})
	}

	/**
	 * 调用业务 js 方法
	 * @param {*} opts
	 */
	async triggerEvent(opts) {
		const { bridgeId, moduleId, methodName, event } = opts

		if (methodName === undefined) {
			return
		}

		const instances = this.instances[bridgeId]
		if (!instances) {
			console.warn(`[service] No instances found for bridgeId: ${bridgeId}`)
			return
		}

		const instance = instances[moduleId]
		if (!instance) {
			console.warn(`[service] triggerEvent ${bridgeId} ${moduleId} ${methodName}, instance is not exist`)
			return
		}

		if (
			instance.__type__ === ComponentModule.type
			&& instance.__isComponent__
			&& !instance.__componentReadied__
		) {
			return this.queuePendingEvent(instance, {
				instance,
				bridgeId,
				moduleId,
				methodName,
				event,
			})
		}

		return this.dispatchEvent({
			instance,
			bridgeId,
			moduleId,
			methodName,
			event,
		})
	}
}

export default new Runtime()
