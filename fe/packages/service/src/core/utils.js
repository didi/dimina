import { filterRenderData } from './pure-data'
import { camelCaseToUnderscore, cloneDeep, deepEqual, get, isFunction, isNil, normalizePropertyDefinition, propertyBindingPathMatches, propertyBindingPaths, toCamelCase } from '@dimina/common'
import { invokeDataObservers, invokePropertyChanges, parseDataPath } from './data-update'
import { deferChildProperties } from './update-queue'

const queue = []
let isFlushing = false

export function nextTick(fn) {
	queue.push(fn)
	if (!isFlushing) {
		isFlushing = true
		Promise.resolve().then(flushQueue)
	}
}

function flushQueue() {
	isFlushing = false
	while (queue.length > 0) {
		const cb = queue.shift()
		if (cb) {
			cb()
		}
	}
}

export { deepEqual }

export function filterData(obj) {
	if (isNil(obj)) {
		return obj
	}
	if (isFunction(obj)) {
		return obj
	}
	if (obj instanceof Date) {
		return obj.getTime()
	}
	if (Array.isArray(obj)) {
		return obj.map(item => filterData(item))
	}
	if (typeof obj !== 'object') {
		return obj
	}

	return Object.entries(obj).reduce((acc, [key, value]) => {
		acc[key] = filterData(value)
		return acc
	}, {})
}

/**
 * https://developers.weixin.qq.com/miniprogram/dev/reference/api/Component.html
 *
 * @param {{type, optionalTypes, value, observer}} properties
 */
export function serializeProps(properties) {
	if (properties) {
		const props = {}
		for (const key in properties) {
			const schema = normalizePropertyDefinition(properties[key])
			props[key] = {
				// 第一个类型是主类型，后续类型是只做严格匹配的 optionalTypes。
				type: [schema.type, ...schema.optionalTypes].map(convertToStringType),
				default: schema.value,
			}

			// 标记处理 observer 字段
			// if (item.observer) {
			// 	props[key].observer = true
			// }
		}
		return props
	}
}

const TYPE_TO_STRING_MAP = new Map([
	[String, 's'],
	[Number, 'n'],
	[Boolean, 'b'],
	[Object, 'o'],
	[Array, 'a'],
])

/**
 * 属性的类型可以为 String Number Boolean Object Array 其一，也可以为 null 表示不限制类型。
 * 将实际类型转换成字符串方便传输
 * @param {*} type
 */
function convertToStringType(type) {
	// 检查输入是否为数组
	if (Array.isArray(type)) {
		// 如果是数组，则遍历并转换每个元素
		return type.map(item => convertToStringType(item))
	}
	else {
		// 否则，检查并返回对应的字符串类型
		// 处理 null 或空字符串
		if (type === null || type === '') {
			return null
		}

		// 从映射表中获取类型
		const stringType = TYPE_TO_STRING_MAP.get(type)
		if (stringType) {
			return stringType
		}
		console.warn(`[service] ignore unknown props type ${type}`)
		return null
	}
}

/**
 * 在一次 setData 中，遍历所有变化的 key 并触发 observers，保证每个 observer 最多触发一次
 * https://developers.weixin.qq.com/miniprogram/dev/framework/custom-component/observer.html
 * @param {string[]} changedKeys 本次 setData 变化的所有 key
 * @param {object} observers 组件定义的 observers 对象
 * @param {object} data 更新后的完整数据
 * @param {object} ctx 组件实例（this）
 */
export function invokeObserversOnce(changedKeys, observers, data, ctx) {
	const changedPaths = changedKeys.map(parseDataPath).filter(Boolean)
	invokeDataObservers(ctx || {}, changedPaths, data, { observers })
}

/**
 * 触发数据监听器，一次 setData 最多触发每个监听器一次
 * https://developers.weixin.qq.com/miniprogram/dev/framework/custom-component/observer.html
 * @param {*} changedKey
 * @param {*} observers
 * @param {*} data
 * @param {*} ctx
 */
export function filterInvokeObserver(changedKey, observers, data, ctx) {
	const changedPath = parseDataPath(changedKey)
	if (changedPath) {
		invokeDataObservers(ctx || {}, [changedPath], data, { observers })
	}
}

export function resolveEventBinding(eventAttr = {}, type = '') {
	const normalizedType = type.trim()
	if (!normalizedType) {
		return
	}

	const compactType = normalizedType.replace(/-/g, '').toLowerCase()
	const candidates = [
		normalizedType,
		toCamelCase(normalizedType),
		camelCaseToUnderscore(normalizedType),
		compactType,
	]

	for (const candidate of candidates) {
		if (candidate && eventAttr[candidate] !== undefined) {
			const binding = eventAttr[candidate]
			if (typeof binding === 'string') {
				return { bind: binding }
			}
			if (binding && typeof binding === 'object') {
				return binding
			}
		}
	}
}

export function resolveEventHandler(eventAttr = {}, type = '', { capture = false } = {}) {
	const binding = resolveEventBinding(eventAttr, type)
	if (!binding) {
		return
	}
	return capture
		? (binding.captureCatch ?? binding.captureBind)
		: (binding.catch ?? binding.bind)
}

export function invokeBehaviorObservers(ctx, changedKeys) {
	const info = ctx.__info__ || {}
	if (!info.behaviorObservers) {
		return
	}

	const changedPaths = changedKeys.map(parseDataPath).filter(Boolean)
	invokeDataObservers(ctx, changedPaths, ctx.data, {
		behaviorObserverList: info.behaviorObserverList,
		behaviorObservers: info.behaviorObservers,
	})
}

export function invokePropertyObservers(ctx, changedKeys, oldValues) {
	runPropertyObservers(ctx, changedKeys, oldValues)
}

export function collectPropertyObservers(ctx, changedKeys, oldValues) {
	return changedKeys.map(prop => ({
		propertyName: prop,
		oldValue: oldValues[prop],
		path: [prop],
		value: ctx.data[prop],
	}))
}

export function runPropertyObservers(ctx, changedKeys, oldValues) {
	invokePropertyChanges(ctx, collectPropertyObservers(ctx, changedKeys, oldValues))
}

/**
 * https://developers.weixin.qq.com/miniprogram/dev/framework/custom-component/behaviors.html
 * 
 * 同名字段的覆盖和组合规则：
 * 1. properties 和 methods: 组件覆盖 behavior, 靠后的 behavior 覆盖靠前的, 引用者覆盖被引用者
 * 2. data: 对象类型深度合并, 其他类型按优先级覆盖
 * 3. 生命周期和 observers: 不覆盖, 按顺序执行 (被引用的 > 引用者 > 靠前的 > 靠后的)
 * 4. 同一个 behavior 被多次引用时不会重复执行
 * 
 * @param {*} obj
 * @param {*} behaviors
 */
export function mergeBehaviors(obj, behaviors) {
	if (!Array.isArray(behaviors)) {
		return
	}

	// 字段在 behavior 每次出现的位置都会重新参与覆盖；生命周期和 observers 只注册一次。
	const processedBehaviors = new WeakMap()
	const activeBehaviors = new WeakSet()
	const componentProperties = obj.properties
	const componentData = obj.data
	const componentMethods = obj.methods
	const componentRelations = obj.relations
	const hasComponentExport = Object.prototype.hasOwnProperty.call(obj, 'export')
	const componentExport = obj.export
	let behaviorProperties
	let behaviorData
	let behaviorMethods
	let behaviorRelations
	let behaviorExport

	/**
	 * 深度合并对象类型的 data 字段
	 * @param {object} target 目标对象
	 * @param {object} source 源对象
	 * @returns {object} 合并后的对象
	 */
	function deepMergeData(target, source) {
		const result = Array.isArray(target) ? [...target] : { ...target }
		
		for (const key in source) {
			if (Object.prototype.hasOwnProperty.call(source, key)) {
				const targetValue = result[key]
				const sourceValue = source[key]

				// exparser clones the existing object-like value (including null as
				// an empty object) before recursively merging a higher-priority object.
				if (
					typeof targetValue === 'object'
					&& sourceValue !== null
					&& typeof sourceValue === 'object'
					&& !Array.isArray(sourceValue)
				) {
					result[key] = deepMergeData(targetValue, sourceValue)
				} else {
					// 其他情况直接覆盖(遵循优先级规则)
					result[key] = sourceValue
				}
			}
		}
		
		return result
	}

	/**
	 * 递归合并单个 behavior
	 * @param {object} target 目标对象
	 * @param {object} behavior behavior 对象
	 */
	function merge(target, behavior) {
		// 处理内置 behavior 字符串
		if (typeof behavior === 'string') {
			handleBuiltinBehavior(target, behavior)
			return
		}

		// 检查 behavior 是否为有效的对象
		if (!behavior || typeof behavior !== 'object') {
			return
		}
		
		// 与 exparser prepare 一样在循环引用时停止继续递归。
		if (activeBehaviors.has(behavior)) {
			return
		}
		activeBehaviors.add(behavior)
		const callbacksAlreadyProcessed = processedBehaviors.has(behavior)

		// 先递归处理嵌套的 behaviors(被引用的 behavior 优先于引用者 behavior)
		if (Array.isArray(behavior.behaviors)) {
			behavior.behaviors.forEach(b => merge(target, b))
		}

		// 先累积 behavior 字段；全部 behavior 处理完后再叠加组件自身字段。
		if (behavior.properties) {
			behaviorProperties = { ...behaviorProperties, ...behavior.properties }
		}

		// 合并 data
		// 规则: 组件本身覆盖 behavior, 对象类型深度合并, 其他类型按优先级覆盖
		if (behavior.data) {
			behaviorData = deepMergeData(behaviorData || {}, behavior.data)
		}

		if (!callbacksAlreadyProcessed) {
			processedBehaviors.set(behavior, true)

			// 合并生命周期函数
			// 规则: 不覆盖, 按顺序执行 (被引用的 > 引用者 > 靠前的 > 靠后的)
			const lifetimes = ['created', 'attached', 'ready', 'moved', 'detached', 'error']
			target.behaviorLifetimes = target.behaviorLifetimes || {}

			for (const lifetime of lifetimes) {
				const lifecycleMethod = behavior.lifetimes?.[lifetime] !== undefined
					? behavior.lifetimes[lifetime]
					: behavior[lifetime]
				if (isFunction(lifecycleMethod)) {
					target.behaviorLifetimes[lifetime] = target.behaviorLifetimes[lifetime] || []
					target.behaviorLifetimes[lifetime].push(lifecycleMethod)
				}
			}

			// 合并 observers
			// 规则: 不覆盖, 按顺序执行 (被引用的 > 引用者 > 靠前的 > 靠后的)
			if (behavior.observers) {
				target.behaviorObservers = target.behaviorObservers || {}
				target.behaviorObserverList = target.behaviorObserverList || []

				for (const observerKey in behavior.observers) {
					if (!target.behaviorObservers[observerKey]) {
						target.behaviorObservers[observerKey] = []
					}
					target.behaviorObservers[observerKey].push(behavior.observers[observerKey])
					target.behaviorObserverList.push({
						key: observerKey,
						observer: behavior.observers[observerKey],
					})
				}
			}
		}

		// 合并 methods
		// 规则: 组件本身覆盖 behavior, 靠后的 behavior 覆盖靠前的, 引用者覆盖被引用者
		if (behavior.methods) {
			behaviorMethods = { ...behaviorMethods, ...behavior.methods }
		}

		// 合并 relations
		// 规则: 靠后的覆盖靠前的
		if (behavior.relations) {
			behaviorRelations = { ...behaviorRelations, ...behavior.relations }
		}

		// 合并 export 方法 (用于 wx://component-export)
		// 规则: 靠后的覆盖靠前的
		if (behavior.export) {
			behaviorExport = behavior.export
		}

		// 合并 pageLifetimes (页面生命周期)
		// 规则: 不覆盖, 按顺序执行
		if (!callbacksAlreadyProcessed && behavior.pageLifetimes) {
			target.behaviorPageLifetimes = target.behaviorPageLifetimes || {}
			const pageLifetimes = ['show', 'hide', 'resize', 'routeDone']
			
			for (const lifetime of pageLifetimes) {
				if (isFunction(behavior.pageLifetimes[lifetime])) {
					target.behaviorPageLifetimes[lifetime] = target.behaviorPageLifetimes[lifetime] || []
					target.behaviorPageLifetimes[lifetime].push(behavior.pageLifetimes[lifetime])
				}
			}
		}

		activeBehaviors.delete(behavior)
	}

	/**
	 * 处理内置 behavior
	 * @param {object} target 目标对象
	 * @param {string} behaviorName behavior 名称
	 */
	function handleBuiltinBehavior(target, behaviorName) {
		switch (behaviorName) {
			case 'wx://component-export':
				// wx://component-export behavior 不需要额外的合并操作
				// 只需要确保 behaviors 数组中包含这个 behavior
				break
			case 'wx://form-field':
				// exparser 为 form-field 自动注入公开的 name/value 属性，组件
				// 自身声明的同名属性仍会在最终合并时覆盖这里的定义。
				behaviorProperties = {
					...behaviorProperties,
					name: { type: String },
					value: { type: null },
				}
				break
			case 'wx://form-field-group':
			case 'wx://form-field-button':
			case 'wx://label-target':
			case 'wx://style-filter':
			case 'wx://request-filter':
				// 这些 behavior 的关系/事件语义由运行时组件树维护。
				break
			default:
				console.warn(`[service] 未知的内置 behavior: ${behaviorName}`)
		}
	}

	// 按顺序合并所有 behaviors (靠前的先执行)
	behaviors.forEach(behavior => merge(obj, behavior))

	// exparser prepares ancestors in declaration order, then the component
	// definition itself. Therefore later behaviors override earlier ones,
	// referrers override nested behaviors, and the component always wins last.
	if (behaviorProperties || componentProperties) {
		obj.properties = { ...behaviorProperties, ...componentProperties }
	}
	if (behaviorData || componentData) {
		obj.data = deepMergeData(behaviorData || {}, componentData || {})
	}
	if (behaviorMethods || componentMethods) {
		obj.methods = { ...behaviorMethods, ...componentMethods }
	}
	if (behaviorRelations || componentRelations) {
		obj.relations = { ...behaviorRelations, ...componentRelations }
	}
	if (hasComponentExport) {
		obj.export = componentExport
	}
	else if (behaviorExport) {
		obj.export = behaviorExport
	}
}

export function resolveComponentExport(component, owner) {
	if (!component) return null
	if (component.hasBehavior?.('wx://component-export') && isFunction(component.export)) {
		const result = component.export(owner)
		if (result !== undefined) return result
	}
	return component
}

/**
 * 检查一个组件是否是指定组件的子组件(包括深层嵌套)
 * ComponentA (__id__: 'a')
  └─ ComponentB (__id__: 'b', __parentId__: 'a')
      └─ ComponentC (__id__: 'c', __parentId__: 'b', class: 'target')
 * @param {object} component 待检查的组件
 * @param {string} parentId 父组件ID
 * @param {Array} allComponents 所有组件列表
 * @returns {boolean} 是否为子组件
 */
export function isChildComponent(component, parentId, allComponents) {
	let parent = component
	while (parent && parent.__parentId__) {
		if (parent.__parentId__ === parentId) {
			return true
		}
		// 向上查找父组件
		parent = allComponents.find(item => item.__id__ === parent.__parentId__)
	}
	return false
}

/**
 * 根据选择器匹配组件
 * @param {string} selector 选择器
 * @param {object} item 待匹配的组件
 * @returns {boolean} 是否匹配
 */
export function matchComponent(selector, item) {
	if (!selector || !item) {
		return false
	}

	// ID 选择器 #id
	if (selector.startsWith('#')) {
		const id = selector.slice(1)
		return item.id === id
	}
	
	// 类选择器 .class
	if (selector.startsWith('.')) {
		const className = selector.slice(1)
		return item.__targetInfo__?.class
			&& item.__targetInfo__.class.split(' ').includes(className)
	}
	
	// 属性选择器 [attr=value]
	if (selector.startsWith('[') && selector.endsWith(']')) {
		const attrMatch = selector.slice(1, -1).match(/^(\w+)(?:=["']?([^"']*)["']?)?$/)
		if (attrMatch) {
			const [, attrName, attrValue] = attrMatch
			const dataset = item.__targetInfo__?.dataset || {}
			
			// 如果只指定了属性名，检查属性是否存在
			if (attrValue === undefined) {
				return Object.prototype.hasOwnProperty.call(dataset, attrName)
			}
			
			// 如果指定了属性值，检查属性值是否匹配
			return dataset[attrName] === attrValue
		}
		return false
	}
	
	// 标签选择器 tag-name
	// 匹配组件的路径名或组件名
	if (item.is) {
		const componentName = item.is.split('/').pop() // 获取路径的最后一部分
		return componentName === selector || item.is === selector
	}
	
	return false
}

/**
 * 检查表达式的依赖是否发生变化
 * @param {object} bindingInfo 绑定信息对象（包含 expression, dependencies, isSimple）
 * @param {Array<Array<string | number>>} changedPaths 变化的数据路径
 * @returns {boolean} 是否有依赖变化
 */
function hasDependencyChanged(bindingInfo, changedPaths) {
	const paths = propertyBindingPaths(bindingInfo)
	const dependencies = paths.length || bindingInfo.dependencyPaths ? paths : (bindingInfo.dependencies || []).map(name => [name])
	return dependencies.some(dependency =>
		changedPaths.some(path => propertyBindingPathMatches(dependency, path)),
	)
}

const unevaluatedBinding = Symbol('unevaluated property binding')
const bindingEvaluators = new WeakMap()

/**
 * 计算表达式的新值
 * @param {object} bindingInfo 绑定信息对象（包含 expression, dependencies, isSimple）
 * @param {object} parentData 父组件的完整数据
 * @returns {*} 计算后的值
 */
function evaluateExpression(bindingInfo, parentData) {
	if (!bindingInfo || !bindingInfo.expression) {
		return undefined
	}
	
	if (bindingInfo.isSimple) {
		// 简单绑定：直接获取值
		return get(parentData, bindingInfo.expression)
	}
	
	// 复杂表达式：创建一个安全的求值环境
	try {
		let evaluator = bindingEvaluators.get(bindingInfo)
		if (evaluator?.expression !== bindingInfo.expression) {
			// eslint-disable-next-line no-new-func
			const evaluate = new Function('data', `with(data) { return ${bindingInfo.expression} }`)
			evaluator = { expression: bindingInfo.expression, evaluate }
			bindingEvaluators.set(bindingInfo, evaluator)
		}
		return evaluator.evaluate(parentData)
	} catch (error) {
		console.warn('[service] 计算表达式失败:', bindingInfo.expression, error)
		return unevaluatedBinding
	}
}

/**
 * 同步更新子组件的 properties
 * 在父组件/页面 setData 时，同步更新所有受影响的子组件，确保 selectComponent 能立即获取到最新值
 * 完全依赖编译器提供的绑定关系，支持复杂表达式
 * @param {object} parent 父组件或页面实例
 * @param {object} allInstances 所有组件实例对象（来自 runtime.instances[bridgeId]）
 * @param {object} changedData 父组件变化的数据（新值）
 */
export function syncUpdateChildrenProps(parent, allInstances, changedData, changes) {
	if (!parent.__childPropsBindings__) return []
	const bindingsByChild = Object.entries(parent.__childPropsBindings__)
	if (!bindingsByChild.length) return []
	const syncedChildren = []
	const changedPaths = changes?.map(change => change.path) || Object.keys(changedData).map(parseDataPath).filter(Boolean)

	for (const [childId, bindings] of bindingsByChild) {
		const child = allInstances?.[childId]
		if ((child?.__ownerId__ || child?.__parentId__) !== parent.__id__) continue
		const childProperties = child.__info__?.properties || {}
		const updateData = {}
		const affected = []
		let needsRender = false
		for (const [name, bindingInfo] of Object.entries(bindings)) {
			const propName = Object.hasOwn(childProperties, name) ? name : toCamelCase(name)
			if (!Object.hasOwn(childProperties, propName)) continue
			if (bindingInfo.renderOnly) {
				needsRender ||= changedPaths.some(path => bindingInfo.renderRoots?.includes(path[0]))
				continue
			}
			if (!hasDependencyChanged(bindingInfo, changedPaths)) continue

			// Render can suppress an echo. The next assignment supersedes its
			// pending value even when this entire transaction goes to Render.
			delete child.__pendingSyncedProps__?.[propName]
			affected.push(propName)
			if (needsRender && !child.hasPropertyFilter?.(propName)) continue

			const value = evaluateExpression(bindingInfo, parent.data)
			if (value === unevaluatedBinding) {
				// Keep mixed bindings in one observer transaction. Render has
				// access to template expressions that Service cannot evaluate.
				needsRender = true
				continue
			}
			updateData[propName] = cloneDeep(value)
		}
		if (!affected.length || deferChildProperties(parent.bridgeId, child, affected, updateData, needsRender)) continue

		// 如果有数据需要更新，直接触发子组件 observers，确保属性驱动的行为在 service 侧即时生效
		const incomingData = child.normalizePropertyValues?.(updateData, { applyFilter: false }) || updateData
		const appliedData = child.tO?.(incomingData)
		const normalizedData = appliedData || child.normalizePropertyValues?.(incomingData) || incomingData
		child.__pendingSyncedProps__ = child.__pendingSyncedProps__ || {}
		Object.assign(child.__pendingSyncedProps__, incomingData)
		syncedChildren.push({ child, data: filterRenderData(normalizedData, child.__info__?.options?.pureDataPattern) })
	}

	return syncedChildren
}
