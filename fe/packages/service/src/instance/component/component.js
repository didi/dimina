import { filterRenderData } from '../../core/pure-data'
import { cloneDeep, isFunction, normalizePropertyDefinition, parsePath, resolvePropertyValue } from '@dimina/common'
import { createSelectorQuery } from '../../api/core/wxml/selector-query'
import { createIntersectionObserver } from '../../api/core/wxml/intersection-observer'
import { createMediaQueryObserver } from '../../api/core/wxml/media-query-observer'
import { invokeAPI } from '../../api/common'
import message from '../../core/message'
import runtime from '../../core/runtime'
import { applyDataUpdates, invokeDataObservers, invokePropertyChanges } from '../../core/data-update'
import { emptyEventChannel } from '../../core/event-channel'
import { invokeSafely, invokeSafelyAll } from '../../core/safe-callback'
import { beginUpdateBatch, createUpdateCallback, endUpdateBatch, enqueueUpdate } from '../../core/update-queue'
import { deepEqual, isChildComponent, matchComponent, resolveComponentExport, resolveEventBinding, syncUpdateChildrenProps } from '../../core/utils'

// 组件生命周期
const componentLifetimes = ['created', 'attached', 'ready', 'moved', 'detached', 'error']
// 组件所在页面的生命周期
const pageLifetimes = ['show', 'hide', 'resize', 'routeDone']

function decodeQueryValue(value) {
	if (typeof value !== 'string') {
		return value
	}
	try {
		return decodeURIComponent(value)
	}
	catch {
		return value
	}
}

/**
 * https://developers.weixin.qq.com/miniprogram/dev/reference/api/Component.html
 */
export class Component {
	constructor(module, opts) {
		this.initd = false
		this.opts = opts
		if (opts.targetInfo) {
			this.id = opts.targetInfo.id ?? ''
			this.dataset = opts.targetInfo.dataset
			this.__targetInfo__ = opts.targetInfo
		}
		this.is = opts.path
		this.route = opts.path
		this.query = opts.query
		if (!module.isComponent) {
			this.options = cloneDeep(opts.query || {})
		}
		this.renderer = 'webview'
		this.bridgeId = opts.bridgeId
		if (this.id === undefined) {
			this.id = module.isComponent ? '' : opts.bridgeId
		}
		this.behaviors = module.behaviors
		this.data = cloneDeep(module.noReferenceData)

		Object.defineProperty(this, 'properties', {
			get() {
				return this.data
			},
			enumerable: true,
			configurable: false
		})

		this.__isComponent__ = module.isComponent
		this.__type__ = module.type
		this.__id__ = this.opts.moduleId
		this.__info__ = module.moduleInfo
		this.__pageLifetimeMethods__ = Object.create(null)
		this.__eventAttr__ = opts.eventAttr
		this.__eventPath__ = null
		this.__pageId__ = opts.pageId
		this.__parentId__ = opts.parentId
		this.__ownerId__ = opts.ownerId || opts.parentId
		this.__isCustomTabBar__ = opts.isCustomTabBar === true
		
		// 初始化关系相关属性
		this.__relations__ = new Map() // 存储关系节点
		this.__relationPaths__ = new Map() // 存储关系路径映射
		this.__parentRelationLinks__ = new Map()
		
		this.__pendingInitSetDataCallbacks__ = [] // 初始化期间 setData 回调缓存
	
		// 保存子组件 properties 绑定关系（用于同步更新）
		// 格式：{ childModuleId: { childPropName: parentDataKey } }
		this.__childPropsBindings__ = {}
		this.__pendingSyncedProps__ = {}
		this.__initialPropertyObserversInvoked__ = false
		this.__initialPropertyNames__ = new Set(opts.propertyNames || Object.keys(opts.properties || {}))
		this.__initialPropertyChanges__ = []
		this.__initialPropertyValues__ = {}
		this.__propertySchemas__ = Object.fromEntries(
			Object.entries(this.__info__.properties || {}).map(([name, definition]) => [name, normalizePropertyDefinition(definition)]),
		)
	}

	init({ deferInitialData = false, deferPageLoad = false } = {}) {
		this.#initCustomMethods()
		if (this.__isComponent__) {
			const initialProperties = this.opts.properties || {}
			for (const [key, schema] of Object.entries(this.__propertySchemas__)) {
				const absentValue = resolvePropertyValue(schema, undefined, { absent: true })
				this.data[key] = absentValue
				if (this.__initialPropertyNames__.has(key)) {
					const value = this.normalizePropertyValue(key, initialProperties[key], {
						applyFilter: false,
					})
					this.__initialPropertyValues__[key] = value
					this.__initialPropertyChanges__.push({
						propertyName: key,
						oldValue: undefined,
						path: [key],
						value,
					})
				}
			}
		}
		else if (Object.keys(this.__propertySchemas__).length > 0) {
			const pageQuery = this.opts.query || {}
			for (const [key, schema] of Object.entries(this.__propertySchemas__)) {
				const absentValue = resolvePropertyValue(schema, undefined, { absent: true })
				this.data[key] = absentValue
				if (Object.prototype.hasOwnProperty.call(pageQuery, key)) {
					const decoded = decodeQueryValue(pageQuery[key])
					const value = this.normalizePropertyValue(key, decoded, {
						applyFilter: false,
					})
					this.__initialPropertyValues__[key] = value
					this.__initialPropertyChanges__.push({
						propertyName: key,
						oldValue: absentValue,
						path: [key],
						value,
					})
				}
			}
		}

		this.#initLifecycle()
		this.#initRelations()
		this.#initComponentExport()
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

	/**
	 * 初始化组件导出功能
	 * 处理 wx://component-export behavior
	 */
	#initComponentExport() {
		// 检查是否使用了 wx://component-export behavior
		if (this.hasBehavior('wx://component-export')) {
			// 如果组件定义了 export 方法，将其绑定到组件实例
			if (this.__info__.export && isFunction(this.__info__.export)) {
				this.export = this.__info__.export.bind(this)
			}
		}
	}

	/**
	 * 初始化组件间关系
	 */
	#initRelations() {
		const relations = this.__info__.relations
		if (!relations || typeof relations !== 'object') {
			return
		}

		// 遍历所有关系配置
		for (const [relationPath] of Object.entries(relations)) {
			// 解析关系路径，处理相对路径
			const relative = relationPath.startsWith('./') || relationPath.startsWith('../')
			const resolvedPath = relative ? parsePath(this.is, relationPath) : relationPath
			this.__relationPaths__.set(relationPath, resolvedPath)
			
			// 初始化该关系的节点数组
			if (!this.__relations__.has(relationPath)) {
				this.__relations__.set(relationPath, [])
			}
		}
	}

	#matchesRelation(path, config, target) {
		if (config.target) return target.hasBehavior?.(config.target)
		const resolved = this.__relationPaths__.get(path)
		return target.is === resolved || target.is === (resolved.startsWith('/') ? resolved.slice(1) : `/${resolved}`)
	}

	#findParentRelation(path, config) {
		const instances = runtime.instances[this.bridgeId]
		const parentType = config.type === 'parent'
		let parent = instances?.[this.__parentId__]
		const visited = new Set()
		while (parent && parent !== this && !visited.has(parent)) {
			visited.add(parent)
			if (parent instanceof Component && parent.__componentAttached__ && this.#matchesRelation(path, config, parent)) {
				for (const [targetPath, targetConfig] of Object.entries(parent.__info__?.relations || {})) {
					if (targetConfig.type === (parentType ? 'child' : 'descendant')
						&& parent.#matchesRelation(targetPath, targetConfig, this)) {
						return { parent, path: targetPath, config: targetConfig }
					}
				}
			}
			if (parentType) break
			parent = instances?.[parent.__parentId__]
		}
	}

	#updateParentRelations(detaching = false) {
		const relations = this.__info__.relations
		if (!relations) return
		const entries = Object.entries(relations)
		for (const type of ['parent', 'ancestor']) {
			for (const [path, config] of entries) {
				if (config.type !== type) continue
				const previous = this.__parentRelationLinks__.get(path)
				const next = detaching ? undefined : this.#findParentRelation(path, config)
				if (next && previous?.parent === next.parent && previous.path === next.path) {
					this.#callRelationPair('linkChanged', config, next)
					continue
				}
				this.__relations__.set(path, next ? [next.parent] : [])
				if (next) {
					this.__parentRelationLinks__.set(path, next)
				}
				else {
					this.__parentRelationLinks__.delete(path)
				}
				if (previous) {
					const stillLinked = [...this.__parentRelationLinks__.values()]
						.some(link => link.parent === previous.parent && link.path === previous.path)
					if (!stillLinked) {
						const children = previous.parent.__relations__.get(previous.path)
						const index = children.indexOf(this)
						if (index !== -1) children.splice(index, 1)
					}
					this.#callRelationPair('unlinked', config, previous)
				}
				if (next) {
					const children = next.parent.__relations__.get(next.path)
					if (!children.includes(this)) children.push(this)
					this.#callRelationPair('linked', config, next)
				}
				else if (!detaching) {
					invokeSafely(this, config.linkFailed, [], 'relation linkFailed callback')
				}
			}
		}
	}

	#callRelationPair(event, config, link) {
		invokeSafely(link.parent, link.config[event], [this], `relation ${event} callback`)
		invokeSafely(this, config[event], [link.parent], `relation ${event} callback`)
	}

	/**
	 * https://developers.weixin.qq.com/miniprogram/dev/framework/performance/tips/runtime_setData.html
	 * @param {*} data
	 */
	setData(data, callback) {
		const update = applyDataUpdates(this, data, callback)
		if (!update) {
			return
		}

		if (!this.initd) {
			if (update.hasRenderWork !== false) {
				this.__pendingInitSetDataCallbacks__.push(...update.callbacks)
			}
			invokePropertyChanges(this, update.propertyChanges)
			return
		}

		if (update.hasRenderWork !== false) {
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

		// exparser runs property observers after the data observer/update phase.
		invokePropertyChanges(this, update.propertyChanges)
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
			// A component can define its own setData wrapper. Apply through the runtime implementation.
			Component.prototype.setData.call(this, {})
		}
	}

	/**
	 * https://developers.weixin.qq.com/miniprogram/dev/framework/custom-component/lifetimes.html
	 */
	#initLifecycle() {
		componentLifetimes.forEach((method) => {
			const lifecycleMethod = this.__info__.lifetimes?.[method] !== undefined
				? this.__info__.lifetimes[method]
				: this.__info__[method]
			if (!isFunction(lifecycleMethod)) {
				return
			}
			this[method] = lifecycleMethod.bind(this)
		})
		pageLifetimes.forEach((method) => {
			const lifecycleMethod = this.__info__.pageLifetimes?.[method]
			if (isFunction(lifecycleMethod)) {
				this.__pageLifetimeMethods__[method] = lifecycleMethod.bind(this)
			}
		})
	}

	/**
	 * 开发者自定义函数
	 * Component 构造器的主要区别是：方法需要放在 methods: { } 里面
	 */
	#initCustomMethods() {
		const methods = this.__info__.methods
		for (const attr in methods) {
			if (isFunction(methods[attr])) {
				this[attr] = methods[attr].bind(this)
			}
		}
	}

	#invokeInitialPropertyObservers() {
		if (!this.__info__.properties || this.__initialPropertyObserversInvoked__) {
			return
		}

		const changedPaths = this.__initialPropertyChanges__.map(change => change.path)
		if (changedPaths.length > 0) {
			invokeDataObservers(this, changedPaths)
			invokePropertyChanges(this, this.__initialPropertyChanges__)
		}
		this.__initialPropertyObserversInvoked__ = true
	}

	#applyInitialProperties() {
		for (const [key, incomingValue] of Object.entries(this.__initialPropertyValues__)) {
			const oldValue = this.data[key]
			const value = this.normalizePropertyValue(key, incomingValue, { oldValue })
			this.data[key] = value
			const change = this.__initialPropertyChanges__.find(item => item.propertyName === key)
			if (change) {
				change.oldValue = oldValue
				change.value = value
			}
		}
	}

	#invokeInitLifecycle({ deferPageLoad = false } = {}) {
		if (this.__isComponent__) {
			// exparser creates the component with declared defaults, then applies
			// incoming template properties and their observers after created.
			this.componentCreated()
			this.#applyInitialProperties()
			this.#invokeInitialPropertyObservers()
		}
		else {
			// 使用 Component 构造器创建的页面生命周期
			this.componentCreated()
			this.#applyInitialProperties()
			this.#invokeInitialPropertyObservers()
			// Component 构造的页面根实例在页面节点树创建阶段进入 attached。
			this.componentAttached()

			if (deferPageLoad) {
				this.__pageLoadPending__ = true
			}
			else {
				this.pageAttached()
			}
		}
		if (this.__isComponent__) {
			this.initd = true
		}
	}

	pageAttached() {
		if (this.__isComponent__ || this.initd) {
			return
		}
		this.__pageLoadPending__ = false
		this.initd = true
		invokeSafely(this, this.onLoad, [this.opts.query || {}], 'onLoad')
	}

	/**
	 * 触发观察者函数
	 * triggerObserver
	 */
	tOAssigned({ data, assigned }) {
		return this.tO(data, assigned)
	}

	tO(data, assigned) {
		const incomingData = typeof this.normalizePropertyValues === 'function'
			? this.normalizePropertyValues(data, { applyFilter: false })
			: data
		const nextData = {}
		const appliedData = {}
		for (const [prop, incomingValue] of Object.entries(incomingData)) {
			const explicitlyAssigned = assigned?.includes(prop)
			if (explicitlyAssigned) delete this.__pendingSyncedProps__?.[prop]
			if (
				this.__pendingSyncedProps__
				&& Object.prototype.hasOwnProperty.call(this.__pendingSyncedProps__, prop)
				&& deepEqual(this.__pendingSyncedProps__[prop], incomingValue)
			) {
				if (!this.hasPropertyFilter?.(prop)) {
					this.data[prop] = incomingValue
				}
				appliedData[prop] = this.data[prop]
				delete this.__pendingSyncedProps__[prop]
				continue
			}
			const value = typeof this.normalizePropertyValue === 'function'
				? this.normalizePropertyValue(prop, incomingValue)
				: incomingValue
			nextData[prop] = value
			appliedData[prop] = value
		}

		if (Object.keys(nextData).length === 0) {
			return appliedData
		}

		const propertyChanges = []
		const changedPaths = []
		// 保存旧值并更新数据，收集观察者
		for (const [prop, val] of Object.entries(nextData)) {
			// 保存旧值
			const oldVal = this.data[prop]
			// 更新数据
			this.data[prop] = val
			changedPaths.push([prop])
			propertyChanges.push({ propertyName: prop, oldValue: oldVal, path: [prop], value: val })
		}

		invokeDataObservers(this, changedPaths)
		invokePropertyChanges(this, propertyChanges)
		return appliedData
	}

	hasPropertyFilter(prop) {
		const definition = this.__info__.properties?.[prop]
		return !!definition && typeof definition === 'object' && definition.filter != null
	}

	normalizePropertyValue(prop, value, { absent = false, applyFilter = true, oldValue = this.data[prop], path = [prop] } = {}) {
		const schema = this.__propertySchemas__[prop]
		if (!schema) {
			return value
		}

		const normalizedValue = resolvePropertyValue(schema, value, { absent })
		if (absent || !applyFilter || !this.hasPropertyFilter(prop)) {
			return normalizedValue
		}

		const definition = this.__info__.properties[prop]
		const filter = isFunction(definition.filter)
			? definition.filter
			: this.__info__.methods?.[definition.filter]
		if (!isFunction(filter)) {
			return normalizedValue
		}

		const filteredValue = invokeSafely(this, filter, [normalizedValue, oldValue, path], 'property filter')
		return filteredValue === undefined ? normalizedValue : filteredValue
	}

	normalizePropertyValues(data, { applyFilter = true } = {}) {
		const normalized = {}
		for (const [prop, value] of Object.entries(data || {})) {
			normalized[prop] = this.normalizePropertyValue(prop, value, { applyFilter })
		}
		return normalized
	}

	getPageId() {
		if (this.__isComponent__) {
			return this.__pageId__ || runtime.getPageInstance(this.bridgeId)?.__id__ || this.__id__
		}
		return this.__id__
	}

	getTabBar(callback) {
		const pageId = this.getPageId()
		const instances = Object.values(runtime.instances[this.bridgeId] || {})
		const tabBar = instances.find(item =>
			item?.__isComponent__
			&& item.__isCustomTabBar__
			&& isChildComponent(item, pageId, instances),
		) || null
		if (isFunction(callback)) {
			callback(tabBar)
		}
		return tabBar
	}

	/**
	 * 检查组件是否具有 behavior （检查时会递归检查被直接或间接引入的所有behavior）
	 * https://developers.weixin.qq.com/miniprogram/dev/framework/custom-component/behaviors.html
	 */
	hasBehavior(behavior) {
		const _hasBehavior = function (behaviors) {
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
	 * 创建一个 SelectorQuery 对象，选择器选取范围为这个组件实例内
	 */
	createSelectorQuery() {
		return createSelectorQuery().in(this)
	}

	getOpenerEventChannel() {
		if (this.__isComponent__) return runtime.getPageInstance(this.bridgeId)?.getOpenerEventChannel() ?? emptyEventChannel
		return this.opts.openerEventChannel ?? emptyEventChannel
	}

	/**
	 * https://developers.weixin.qq.com/miniprogram/dev/framework/custom-component/events.html#获取组件实例
	 * 使用选择器选取子组件实例对象，返回匹配到的第一个组件实例对象
	 */
	selectComponent(selector) {
		const rendered = runtime.queryComponents(this, selector, true)
		if (rendered) return resolveComponentExport(rendered[0], this)
		const children = Object.values(runtime.instances[this.bridgeId])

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
	 * 使用选择器选取子组件实例对象，返回匹配到的全部组件实例对象组成的数组
	 */
	selectAllComponents(selector) {
		const rendered = runtime.queryComponents(this, selector)
		if (rendered) return rendered.map(component => resolveComponentExport(component, this))
		const children = Object.values(runtime.instances[this.bridgeId])

		// 遍历所有组件查找匹配的子组件
		return children.filter(item =>
			isChildComponent(item, this.__id__, children) && matchComponent(selector, item),
		).map(component => resolveComponentExport(component, this))
	}

	/**
	 * 选取当前组件节点所在的组件实例（即组件的引用者），返回它的组件实例对象
	 */
	selectOwnerComponent() {
		const owner = runtime.instances[this.bridgeId]?.[this.__ownerId__]
		return resolveComponentExport(owner, this)
	}

	/**
	 * 创建一个 IntersectionObserver 对象，选择器选取范围为这个组件实例内
	 * https://developers.weixin.qq.com/miniprogram/dev/reference/api/Component.html#createIntersectionObserver-Object-options
	 */
	createIntersectionObserver(options) {
		return createIntersectionObserver(this, options)
	}

	/**
	 * 立刻执行 callback，其中的多个 setData 之间不会触发界面绘制
	 * （只有某些特殊场景中需要，如用于在不同组件同时 setData 时进行界面绘制同步）
	 * https://developers.weixin.qq.com/miniprogram/dev/reference/api/Component.html#groupSetData-Function-callback
	 * @param {Function} callback 回调函数，在此函数中进行的多个 setData 调用会被合并
	 */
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

	/**
	 * 创建一个 MediaQueryObserver 对象，选择器范围限定在当前组件。
	 */
	createMediaQueryObserver(options) {
		return createMediaQueryObserver(this, options)
	}

	/**
	 * 获取这个关系所对应的所有关联节点
	 * https://developers.weixin.qq.com/miniprogram/dev/framework/custom-component/relations.html
	 */
	getRelationNodes(relationPath) {
		// exparser 对未声明的 relation 返回 null，已声明但未建立关系时返回空数组。
		const relationNodes = this.__relations__.get(relationPath)
		if (!relationNodes) {
			return null
		}
		
		if (relationNodes.length < 2) return [...relationNodes]
		return runtime.orderRelationNodes(this.bridgeId, relationNodes)
	}

	/**
	 * 执行关键帧动画。
	 */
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

	/**
	 * 清除关键帧动画。
	 */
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

	/**
	 * 触发组件所在页面的事件逻辑
	 * https://developers.weixin.qq.com/miniprogram/dev/framework/custom-component/events.html
	 * @param {*} methodName
	 * @param {*} detail // detail对象，提供给事件监听函数
	 * @param {*} options // 触发事件的选项
	 */
	triggerEvent(methodName, detail, options = {}) {
		if (!methodName) {
			return
		}
		const type = methodName.trim()
		if (!type) {
			return
		}

		const normalizedOptions = {
			bubbles: options.bubbles === true,
			composed: options.composed === true,
			capturePhase: options.capturePhase === true,
		}
		const target = {
			id: this.id,
			dataset: this.dataset || {},
		}
		let stopped = false
		let defaultPrevented = false
		const event = {
			type,
			timeStamp: Date.now(),
			detail,
			bubbles: normalizedOptions.bubbles,
			composed: normalizedOptions.composed,
			currentTarget: null,
			target,
			preventDefault() {
				defaultPrevented = true
			},
			stopPropagation() {
				stopped = true
			},
		}
		Object.defineProperty(event, 'defaultPrevented', {
			enumerable: true,
			get: () => defaultPrevented,
		})

		const eventPath = Component.prototype.getCustomEventPath.call(this, normalizedOptions.composed)
		const dispatch = (node, capture) => {
			const binding = resolveEventBinding(node.eventAttr, type)
			if (!binding) {
				return
			}

			const methodName = capture
				? (binding.captureCatch ?? binding.captureBind)
				: (binding.catch ?? binding.bind)
			if (!methodName) {
				return
			}

			event.currentTarget = node.currentTarget
			event.target = node.target || target
			event.mark = node.mark || {}
			const instance = runtime.instances[this.bridgeId]?.[node.moduleId]
			if (!instance) return

			// Service custom events run in the current stack, including attached.
			// Only render-originated events need runtime.triggerEvent's ready queue.
			const result = runtime.dispatchEvent({
				instance,
				bridgeId: this.bridgeId,
				moduleId: node.moduleId,
				methodName,
				event,
			})
			const isCatch = capture ? Boolean(binding.captureCatch) : Boolean(binding.catch)
			if (isCatch) {
				event.stopPropagation()
			}
			if (result === false) {
				event.preventDefault()
				event.stopPropagation()
			}
		}

		// exparser 的捕获阶段与 bubbles 无关：只要显式开启 capturePhase，
		// 就先按根 -> 目标的顺序执行 capture-bind/capture-catch。
		if (normalizedOptions.capturePhase) {
			for (let i = eventPath.length - 1; i >= 0 && !stopped; i--) {
				dispatch(eventPath[i], true)
			}
		}

		if (stopped) {
			return
		}

		// 普通阶段始终检查目标节点；bubbles 只控制是否继续走祖先节点。
		const bubblePath = normalizedOptions.bubbles ? eventPath : eventPath.slice(0, 1)
		for (const node of bubblePath) {
			dispatch(node, false)
			if (stopped) {
				break
			}
		}
	}

	getCustomEventPath(composed) {
		const tree = runtime.wxmlTrees.get(this.bridgeId)
		const host = tree?.components.get(this.__id__)
		if (host) {
			return tree.eventPath(host, composed).map(({ node, target, mark }) => ({
				moduleId: node.scopeId,
				eventAttr: node.eventAttr || {},
				currentTarget: tree.targetInfo(node),
				target: tree.targetInfo(target),
				mark,
			}))
		}
		const eventPath = [{
			moduleId: this.__pageId__,
			eventAttr: this.__eventAttr__ || {},
			currentTarget: {
				id: this.id,
				dataset: this.dataset || {},
			},
		}]

		if (Array.isArray(this.__eventPath__)) {
			const renderPath = this.__eventPath__.filter(node => node?.moduleId).map((node) => {
				const hostInstance = node.isComponentHost && node.nodeModuleId
					? runtime.instances[this.bridgeId]?.[node.nodeModuleId]
					: null
				return {
					moduleId: node.moduleId,
					nodeModuleId: node.nodeModuleId,
					isComponentHost: node.isComponentHost === true,
					eventAttr: node.eventAttr || {},
					currentTarget: {
						id: hostInstance?.id ?? node.targetInfo?.id,
						dataset: hostInstance?.dataset || node.targetInfo?.dataset || {},
					},
				}
			})

			// Vue 不会把组件指令传透到 Fragment 根节点。对多根组件，
			// renderPath 仍能记录内部普通节点，但可能缺少组件宿主；
			// 用 service 已有的物理组件链补齐，并插入到该组件内部节点之后。
			const instances = runtime.instances[this.bridgeId] || {}
			const visited = new Set([this.__id__])
			let insertionCursor = 0
			let parent = instances[this.__parentId__]
			while (parent?.__isComponent__ && !visited.has(parent.__id__)) {
				visited.add(parent.__id__)
				const hostIndex = renderPath.findIndex(node => (
					node.isComponentHost && node.nodeModuleId === parent.__id__
				))
				if (hostIndex >= 0) {
					insertionCursor = Math.max(insertionCursor, hostIndex + 1)
				}
				else if (Object.keys(parent.__eventAttr__ || {}).length > 0) {
					let lastInternalIndex = -1
					for (let i = 0; i < renderPath.length; i++) {
						if (renderPath[i].moduleId === parent.__id__) {
							lastInternalIndex = i
						}
					}
					const insertAt = Math.max(insertionCursor, lastInternalIndex + 1)
					renderPath.splice(insertAt, 0, {
						moduleId: parent.__pageId__,
						nodeModuleId: parent.__id__,
						isComponentHost: true,
						eventAttr: parent.__eventAttr__,
						currentTarget: {
							id: parent.id,
							dataset: parent.dataset || {},
						},
					})
					insertionCursor = insertAt + 1
				}
				parent = instances[parent.__parentId__]
			}

			for (const node of renderPath) {
				if (composed || node.moduleId === this.__pageId__) {
					eventPath.push(node)
				}
			}
			return eventPath
		}

		// 旧 render 层或单元测试没有提供 WXML 节点路径时，仍可以沿组件
		// 实例树派发。这条兼容路径不能表示组件内部普通节点，但保留了
		// 组件宿主的 composed 边界语义。
		const instances = runtime.instances[this.bridgeId] || {}
		const visited = new Set([this.__id__])
		let parent = instances[this.__parentId__]
		while (parent?.__isComponent__ && !visited.has(parent.__id__)) {
			visited.add(parent.__id__)
			if (composed || parent.__pageId__ === this.__pageId__) {
				eventPath.push({
					moduleId: parent.__pageId__,
					eventAttr: parent.__eventAttr__ || {},
					currentTarget: {
						id: parent.id,
						dataset: parent.dataset || {},
					},
				})
			}
			parent = instances[parent.__parentId__]
		}
		return eventPath
	}

	pageReady() {
		if (!this.__isComponent__) {
			if (!this.__componentReadied__) {
				this.__componentReadied__ = true
				this.componentReadied()
			}
			invokeSafely(this, this.onReady, [], 'onReady')
		}
	}

	/**
	 * 页面退出时执行
	 */
	pageUnload() {
		if (!this.__isComponent__) {
			invokeSafely(this, this.onUnload, [], 'onUnload')
		}
	}

	pageScrollTop(opts) {
		if (!this.__isComponent__) {
			const { scrollTop } = opts
			invokeSafely(this, this.onPageScroll, [{ scrollTop }], 'onPageScroll')
		}
	}

	pagePullDownRefresh() {
		if (!this.__isComponent__) {
			invokeSafely(this, this.onPullDownRefresh, [], 'onPullDownRefresh')
		}
	}

	pageReachBottom() {
		if (!this.__isComponent__) {
			invokeSafely(this, this.onReachBottom, [], 'onReachBottom')
		}
	}

	pageShareAppMessage(options = {}) {
		if (!this.__isComponent__) {
			return invokeSafely(this, this.onShareAppMessage, [options], 'onShareAppMessage')
		}

		return undefined
	}

	pageTabItemTap(item = {}) {
		if (!this.__isComponent__) {
			invokeSafely(this, this.onTabItemTap, [item], 'onTabItemTap')
		}
	}

	// --- 组件所在页面的生命周期 ---
	/**
	 * 组件所在的页面被展示时执行
	 */
	pageShow() {
		invokeSafelyAll(this, this.__info__.behaviorPageLifetimes?.show, [], 'page show lifetime')
		invokeSafely(this, this.__pageLifetimeMethods__.show, [], 'page show lifetime')
		if (!this.__isComponent__) {
			invokeSafely(this, this.onShow, [], 'onShow')
		}
	}

	/**
	 * 组件所在的页面被隐藏时执行
	 */
	pageHide() {
		invokeSafelyAll(this, this.__info__.behaviorPageLifetimes?.hide, [], 'page hide lifetime')
		invokeSafely(this, this.__pageLifetimeMethods__.hide, [], 'page hide lifetime')
		if (!this.__isComponent__) {
			invokeSafely(this, this.onHide, [], 'onHide')
		}
	}

	/**
	 * 组件所在的页面尺寸变化时执行
	 * @param {object} size
	 */
	pageResize(size) {
		invokeSafelyAll(this, this.__info__.behaviorPageLifetimes?.resize, [size], 'page resize lifetime')
		invokeSafely(this, this.__pageLifetimeMethods__.resize, [size], 'page resize lifetime')
		if (!this.__isComponent__) {
			invokeSafely(this, this.onResize, [size], 'onResize')
		}
	}

	// 组件所在页面路由动画完成时执行
	componentRouteDone() {
		invokeSafelyAll(this, this.__info__.behaviorPageLifetimes?.routeDone, [], 'page routeDone lifetime')
		invokeSafely(this, this.__pageLifetimeMethods__.routeDone, [], 'page routeDone lifetime')
	}

	// --- 组件的生命周期 ---
	/**
	 * 在组件实例刚刚被创建时执行
	 */
	componentCreated() {
		invokeSafelyAll(this, this.__info__.behaviorLifetimes?.created, [], 'created lifetime')
		invokeSafely(this, this.created, [], 'created lifetime')
	}

	/**
	 * 在组件实例进入页面节点树时执行
	 */
	componentAttached() {
		invokeSafelyAll(this, this.__info__.behaviorLifetimes?.attached, [], 'attached lifetime')
		invokeSafely(this, this.attached, [], 'attached lifetime')
		
		// 建立组件间关系
		this.#updateParentRelations()
	}

	/**
	 * 在组件在视图层布局完成后执行
	 */
	componentReadied() {
		invokeSafelyAll(this, this.__info__.behaviorLifetimes?.ready, [], 'ready lifetime')
		invokeSafely(this, this.ready, [], 'ready lifetime')
	}

	/**
	 * 在组件实例被移动到节点树另一个位置时执行
	 */
	componentMoved() {
		invokeSafelyAll(this, this.__info__.behaviorLifetimes?.moved, [], 'moved lifetime')
		invokeSafely(this, this.moved, [], 'moved lifetime')
		
		this.#updateParentRelations()
	}

	/** Called after the component leaves the rendered tree. */
	componentDetached() {
		this.__componentAttached__ = false
		invokeSafelyAll(this, this.__info__.behaviorLifetimes?.detached, [], 'detached lifetime')
		invokeSafely(this, this.detached, [], 'detached lifetime')
		this.#updateParentRelations(true)
		this.initd = false
	}

	/**
	 * 每当组件方法抛出错误时执行
	 * @param {*} error
	 */
	componentError(error) {
		invokeSafelyAll(this, this.__info__.behaviorLifetimes?.error, [error], 'error lifetime', false)
		invokeSafely(this, this.error, [error], 'error lifetime', false)
	}
}
