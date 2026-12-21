import { arrayBufferToBase64, base64ToArrayBuffer, decodeCanvasRle32, CANVAS_ACTIVE_PROP, CANVAS_CONTRACT_CHANGE_EVENT, CANVAS_NODE_PROP, CANVAS_OWNER_PROP, canvasPixelBudgetError, cloneDeep, deepEqual, get, getDataAttributes, normalizePropertyValues as normalizeMiniProgramPropertyValues, propertyBindingPathMatches, propertyBindingPaths, resolvePackageAsset, resolvePropertyValue, set, toCamelCase, uuid } from '@dimina/common'
import { APPLY_ACCESSORY_DIRECTIVES, Components, deepToRaw, getExternalClassBindings, invokeWxsChangeObservers } from '@dimina/components'
import {
	computed,
	createApp,
	createBlock,
	createCommentVNode,
	createElementBlock,
	createElementVNode,
	createTextVNode,
	createVNode,
	cloneVNode,
	Fragment,
	getCurrentInstance,
	h,
	inject,
	isReactive,
	nextTick,
	normalizeClass,
	normalizeStyle,
	onBeforeMount,
	onMounted,
	onScopeDispose,
	onUnmounted,
	onUpdated,
	openBlock,
	provide,
	reactive,
	renderList,
	renderSlot,
	resolveComponent,
	resolveDirective,
	resolveDynamicComponent,
	shallowRef,
	Suspense,
	Teleport,
	toDisplayString,
	triggerRef,
	watch,
	watchEffect,
	withCtx,
	withDirectives,
} from 'vue'
import loader from './loader'
import message from './message'
import { CanvasTextureUpload } from './canvas-texture-upload'
import { CanvasBufferReferences } from './canvas-buffer-references'
import { WebGLFramePresentation } from './webgl-frame-presentation'
import { resolveCanvasExportSize } from './canvas-export-limits'
import { createMiniProgramSlots } from './slots'
import { planKeyedRelationMoves } from './keyed-relation-moves'
import { invokeMapContext } from './map-context'
import { FontFaceLoader } from './font-face'
import { initializeTemplateBinding, PropertyBindingBucket, resolveTemplateBinding, resolveTemplateModel, resolveTemplateProperties } from './template-binding'
import { collectRenderedWxmlTree, findRenderedNode } from './rendered-wxml-tree'
import { createPageScrollController } from './page-scroll'

const COMPONENT_HOST_ATTRIBUTE = 'data-dd-component-host'
const STYLE_ISOLATION_ATTRIBUTE = 'data-dd-style-isolation'
const STYLE_HOST_ATTRIBUTE = 'data-dd-style-host'
const WXML_STYLE_PROP = 'diminaWxmlStyle'
const GENERICS_PROP = 'diminaGenerics'
const GENERIC_SCOPE = Symbol('componentGenerics')
const virtualHostDirectives = new WeakMap()

function EmptyGeneric() {
	return null
}

function registerGenericComponents(instance, components) {
	// 同一份组件定义可同时使用不同的抽象节点。Vue 初始化完选项后，只扩充当前
	// 实例的局部注册表，让编译产物直接创建目标 VNode，保留声明者、插槽和 dynamicProps。
	onBeforeMount(() => {
		instance.components = { ...components, ...(instance.components || instance.type.components) }
	})
}

function bindTemplateRender(render, data, instance) {
	// WXML reads instance-local data, including names reserved by Vue such as $root.
	// Generated slot outlets and model listeners also need the Vue instance.
	const context = new Proxy(data, {
		get(target, key) {
			if (key === '$slots') return instance.$slots
			if (key === '$syncModel') return instance.$syncModel?.bind(instance)
			return Reflect.get(target, key)
		},
	})
	return (_ctx, ...args) => render.call(context, context, ...args)
}

function isScalarProperty(value) {
	const type = typeof value
	return value === null || type === 'string' || type === 'number' || type === 'boolean'
}

function normalizeStyleIsolation(value) {
	if (value === 'shared' || value === 'page-shared') {
		return 'shared'
	}
	if (value === 'apply-shared' || value === 'page-apply-shared') {
		return 'apply-shared'
	}
	return 'isolated'
}

function acceptsGlobalStyles(styleIsolation) {
	return styleIsolation === 'apply-shared' || styleIsolation === 'shared'
}

function markComponentHost(vnode, styleIsolation, styleScopeId) {
	if (!vnode || typeof vnode !== 'object') {
		return vnode
	}
	return cloneVNode(vnode, {
		[COMPONENT_HOST_ATTRIBUTE]: '',
		[STYLE_ISOLATION_ATTRIBUTE]: styleIsolation,
		[STYLE_HOST_ATTRIBUTE]: styleScopeId,
	})
}

function addStyleHostToken(element, styleScopeId) {
	const tokens = new Set((element.getAttribute(STYLE_HOST_ATTRIBUTE) || '').split(/\s+/).filter(Boolean))
	tokens.add(styleScopeId)
	element.setAttribute(STYLE_HOST_ATTRIBUTE, [...tokens].join(' '))
}

function normalizeEventAttributes(attrs = {}) {
	const eventAttr = {}
	for (const [attrName, handler] of Object.entries(attrs)) {
		const match = attrName.match(/^(capture-)?(bind|catch)(?::)?(.+)$/)
		if (!match || handler === undefined || handler === null || handler === '') {
			continue
		}

		const [, capture, listenerType, eventType] = match
		const bindingType = capture
			? (listenerType === 'catch' ? 'captureCatch' : 'captureBind')
			: listenerType
		eventAttr[eventType] = eventAttr[eventType] || {}
		eventAttr[eventType][bindingType] = handler
	}
	return eventAttr
}

function orderEventBindingRecords(records = []) {
	const remaining = [...records]
	const ordered = []
	while (remaining.length > 0) {
		// 多个 Vue 组件可能共用一个根 DOM。若 A.owner === B.target，
		// A 在 B 的组件内部，冒泡时应先于 B 执行。
		const innerIndex = remaining.findIndex(candidate => !remaining.some(other => (
			other !== candidate && other.owner === candidate.target
		)))
		ordered.push(...remaining.splice(innerIndex >= 0 ? innerIndex : 0, 1))
	}
	return ordered
}

function isElementNode(node) {
	return node?.nodeType === 1 && typeof node.setAttribute === 'function'
}

function hasOwnPageStyleScope(element, pageScopeId, addedScopes) {
	return pageScopeId && element.hasAttribute(pageScopeId) && !addedScopes.get(element)?.has(pageScopeId)
}

function applyStyleScopeAttributes(root, scopeIds, inheritedAccess, pageScopeId, addedScopes) {
	if (!isElementNode(root)) {
		return
	}

	const visit = (element, canReceiveInheritedStyles) => {
		const isComponentHost = element.hasAttribute(COMPONENT_HOST_ATTRIBUTE)
		const hostAcceptsGlobalStyles = isComponentHost
			&& acceptsGlobalStyles(normalizeStyleIsolation(element.getAttribute(STYLE_ISOLATION_ATTRIBUTE)))
		const isPageOwnedNode = hasOwnPageStyleScope(element, pageScopeId, addedScopes)
		const receivesGlobalStyles = canReceiveInheritedStyles || hostAcceptsGlobalStyles || isPageOwnedNode
		let added = addedScopes.get(element)
		if (receivesGlobalStyles) {
			for (const scopeId of scopeIds) {
				if (element.hasAttribute(scopeId)) continue
				element.setAttribute(scopeId, '')
				added ||= new Set()
				added.add(scopeId)
			}
			if (added) addedScopes.set(element, added)
		} else if (added) {
			for (const scopeId of added) {
				element.removeAttribute(scopeId)
			}
			addedScopes.delete(element)
		}
		const childAccess = isComponentHost ? hostAcceptsGlobalStyles : receivesGlobalStyles
		for (const child of element.children) {
			visit(child, childAccess)
		}
	}

	visit(root, inheritedAccess)
}

function canReceiveStylesFromParent(node, ownerRoot, pageScopeId, addedScopes, rootAccess) {
	if (node === ownerRoot) return rootAccess
	let current = node.parentElement
	while (current) {
		if (current.hasAttribute(COMPONENT_HOST_ATTRIBUTE)) {
			return acceptsGlobalStyles(
				normalizeStyleIsolation(current.getAttribute(STYLE_ISOLATION_ATTRIBUTE)),
			)
		}
		if (hasOwnPageStyleScope(current, pageScopeId, addedScopes)) {
			return true
		}
		if (current === ownerRoot) return rootAccess
		current = current.parentElement
	}
	return false
}

function observeStyleScopeRoot(root, scopeIds, pageScopeId, addedScopes, rootAccess) {
	if (!isElementNode(root) || scopeIds.length === 0) {
		return null
	}
	applyStyleScopeAttributes(root, scopeIds, rootAccess, pageScopeId, addedScopes)

	const syncChanges = (records) => {
		if (!records.length) return
		const changed = new Set()
		for (const record of records) {
			if (record.type === 'attributes') {
				changed.add(record.target)
				continue
			}
			for (const node of record.addedNodes) {
				if (isElementNode(node)) changed.add(node)
			}
		}
		for (const node of changed) {
			if (!root.contains(node)) continue
			applyStyleScopeAttributes(
				node,
				scopeIds,
				canReceiveStylesFromParent(node, root, pageScopeId, addedScopes, rootAccess),
				pageScopeId,
				addedScopes,
			)
		}
	}
	const observer = new MutationObserver(syncChanges)
	observer.observe(root, {
		childList: true,
		subtree: true,
		attributes: true,
		attributeFilter: [COMPONENT_HOST_ATTRIBUTE, STYLE_ISOLATION_ATTRIBUTE],
	})
	return {
		flush: () => syncChanges(observer.takeRecords()),
		disconnect: () => observer.disconnect(),
	}
}

function collectVNodeRootElements(vnode, result = [], isComponentBoundary) {
	if (!vnode) {
		return result
	}
	if (Array.isArray(vnode)) {
		for (const child of vnode) collectVNodeRootElements(child, result, isComponentBoundary)
		return result
	}
	if (vnode.component?.subTree) {
		if (isComponentBoundary?.(vnode.component)) return result
		return collectVNodeRootElements(vnode.component.subTree, result, isComponentBoundary)
	}
	if (vnode.suspense?.activeBranch) {
		return collectVNodeRootElements(vnode.suspense.activeBranch, result, isComponentBoundary)
	}
	if (vnode.type === Fragment || vnode.type === Teleport) {
		return collectVNodeRootElements(vnode.children, result, isComponentBoundary)
	}
	if (isElementNode(vnode.el) && !result.includes(vnode.el)) {
		result.push(vnode.el)
	}
	return result
}

function usePageStyleScopes(instance, scopeIds, pageScopeId) {
	const normalizedScopeIds = [...new Set(scopeIds.filter(Boolean))]
	// Keep the scope attributes Vue applied for lexical page ownership intact.
	const addedScopes = new WeakMap()
	const pending = new Set()
	const observers = new Set()
	let clearFrameScopes
	let portalTarget
	let portalStyles

	// A portal lives outside the page subtree. Start its scope traversal with
	// the declaring component's access, including for children inserted later.
	function observeRoot(root, styleIsolation) {
		const rootAccess = styleIsolation === undefined || acceptsGlobalStyles(styleIsolation)
		const observer = observeStyleScopeRoot(root, normalizedScopeIds, pageScopeId, addedScopes, rootAccess)
		if (!observer) return () => {}
		observers.add(observer)
		return () => {
			observer.disconnect()
			observers.delete(observer)
		}
	}
	function getPortalTarget() {
		if (portalTarget) return portalTarget
		// Keep the page's typography and CSS variables without inheriting a
		// transformed or clipped body's containing block for fixed elements.
		portalTarget = document.createElement('div')
		portalTarget.className = 'dd-page dd-root-portal-page'
		for (const id of normalizedScopeIds) portalTarget.setAttribute(id, '')
		const sync = () => {
			portalTarget.style.cssText = document.body.style.cssText
			portalTarget.style.setProperty('display', 'contents', 'important')
		}
		sync()
		portalStyles = new MutationObserver(sync)
		portalStyles.observe(document.body, { attributes: true, attributeFilter: ['style'] })
		document.documentElement.appendChild(portalTarget)
		return portalTarget
	}
	provide('dimina-portal', { getTarget: getPortalTarget, observeRoot })

	// Child mounted hooks run before the page's. Later inserts can also be
	// measured before MutationObserver has delivered their scope changes.
	provide('dimina-after-style-sync', (measure) => {
		if (!clearFrameScopes) {
			pending.add(measure)
			return
		}
		for (const observer of observers) observer.flush()
		measure()
	})
	onMounted(() => {
		clearFrameScopes = installPageFrameStyleScopes(normalizedScopeIds)
		for (const root of collectVNodeRootElements(instance.subTree)) observeRoot(root)
		for (const measure of pending) measure()
		pending.clear()
	})
	onUnmounted(() => {
		pending.clear()
		for (const observer of observers) observer.disconnect()
		observers.clear()
		portalStyles?.disconnect()
		portalTarget?.remove()
		clearFrameScopes?.()
	})
}

function installPageFrameStyleScopes(scopeIds) {
	const pageFrame = document.body?.classList.contains('dd-page') ? document.body : null
	if (!pageFrame) {
		return () => {}
	}

	const addedScopeIds = [...new Set(scopeIds.filter(Boolean))]
		.filter((scopeId) => {
			if (pageFrame.hasAttribute(scopeId)) {
				return false
			}
			pageFrame.setAttribute(scopeId, '')
			return true
		})

	return () => {
		for (const scopeId of addedScopeIds) {
			pageFrame.removeAttribute(scopeId)
		}
	}
}

function hasVNodeProp(vnodeProps, name) {
	if (!vnodeProps) return false
	if (Object.prototype.hasOwnProperty.call(vnodeProps, name)) return true
	const kebabName = name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)
	return Object.prototype.hasOwnProperty.call(vnodeProps, kebabName)
}

function getVNodeProp(vnodeProps, name) {
	if (!vnodeProps) return undefined
	if (Object.prototype.hasOwnProperty.call(vnodeProps, name)) return vnodeProps[name]
	const kebabName = name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)
	return vnodeProps[kebabName]
}

export function applyWxmlStyleProperty(propertySchemas, values, vnode) {
	const normalizedValues = { ...values }
	if (propertySchemas?.style && hasVNodeProp(vnode?.props, WXML_STYLE_PROP)) {
		normalizedValues.style = getVNodeProp(vnode.props, WXML_STYLE_PROP)
	}
	delete normalizedValues[WXML_STYLE_PROP]
	return normalizedValues
}

export function normalizeStaticBooleanAttributes(propertySchemas, values, vnode) {
	const normalizedValues = { ...values }
	const dynamicProps = new Set(vnode?.dynamicProps || [])

	for (const [name, schema] of Object.entries(propertySchemas || {})) {
		if (schema.type !== Boolean || normalizedValues[name] !== '' || !hasVNodeProp(vnode?.props, name)) {
			continue
		}

		const kebabName = name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)
		if (!dynamicProps.has(name) && !dynamicProps.has(kebabName)) {
			// Vue compiles a valueless custom-component attribute (for example
			// <t-button loading>) to an empty string. WXML treats the static
			// presence of a declared Boolean property as true. Dynamic bindings
			// still use normal mini-program type conversion, where '' is false.
			normalizedValues[name] = true
		}
	}

	return normalizedValues
}

function renderTemplateList(source, renderItem, cache, index) {
	const numeric = typeof source === 'number'
	if (numeric) {
		// WXML iterates i = 0; i < source; i++, while Vue starts numeric ranges at 1
		// and only accepts integers. Non-finite data must not hang the renderer.
		source = Number.isFinite(source) && source > 0 ? Math.ceil(source) : 0
	}
	if (!numeric && renderItem.length !== 3) return renderList(source, renderItem, cache, index)
	// The compiler reserves a third parameter to keep an outer loop index
	// visible when an inner loop shadows it. Vue only supplies it for objects.
	return renderList(source, (item, key, position, cached) => (
		renderItem(numeric ? item - 1 : item, key, renderItem.length === 3 ? position ?? key : position, cached)
	), cache, index)
}

function renderWxmlSlot(...args) {
	return cloneVNode(renderSlot(...args), { diminaSlotBoundary: true })
}

function withWxmlDirectives(vnode, directives) {
	const type = vnode.type
	const tag = type?.__tagName
	// 逻辑节点和页面配置没有宿主元素。保留属性和事件，避免向插槽或模板内容透传 DOM 指令。
	if (type === EmptyGeneric || tag === 'block' || tag === 'template' || tag === 'page-meta' || tag === 'navigation-bar') {
		return vnode
	}
	// virtualHost 没有可绑定指令的宿主。保留实例需要的绑定，不占用业务属性名，
	// 也不向内部元素转发样式、事件或数据。
	if (type?.__diminaVirtualHost) {
		virtualHostDirectives.set(vnode, directives)
		return vnode
	}
	const owner = vnode.ctx
	const registry = owner?.appContext.directives
	// 编译时抽象节点按自定义组件生成。实际目标是内置组件时，不能把它当成
	// 自定义组件的事件边界，也不能让属性依赖和 style 的副本落到 DOM。
	if (tag && owner?.provides[GENERIC_SCOPE]) {
		if (directives.some(([dir]) => dir === registry['c-prop-bindings'])) {
			directives = directives.filter(([dir]) => dir !== registry['c-prop-bindings'])
		}
		if (vnode.props && Object.hasOwn(vnode.props, 'dimina-wxml-style')) {
			vnode = createVNode(vnode, {})
			delete vnode.props['dimina-wxml-style']
		}
	}
	if (registry) {
		let prepared
		for (let i = 0; i < directives.length; i++) {
			const [dir, value] = directives[i]
			let entry
			if (tag && dir === registry['c-event-node'] && value === 'component') entry = [dir, 'node']
			// DOM 根节点还含有运行时注入的 data-*。WXS 只读取声明在 WXML 上的数据。
			else if (dir === registry['c-wxs-change']) entry = [dir, value, vnode.props || {}]
			// 在渲染时读取外部类属性，模板数据未变化时也能跟随调用方更新。
			else if (dir === registry['c-class'] && owner.provides.externalClasses?.length) {
				entry = [dir, getExternalClassBindings(owner)]
			}
			if (entry) {
				prepared ||= directives.slice()
				prepared[i] = entry
			}
		}
		if (prepared) directives = prepared
	}
	// 工具栏要等到 Teleport 内的元素创建。保留声明方上下文，让接收方只绑定一次。
	if (tag === 'keyboard-accessory') {
		return createVNode(vnode, {
			diminaApplyDirectives: { [APPLY_ACCESSORY_DIRECTIVES]: withCtx(target => withDirectives(target, directives)) },
		})
	}
	return withDirectives(vnode, directives)
}

// Keep these aliases in sync with @vue/compiler-core helperNameMap/aliasHelper output.
const VUE_RUNTIME_HELPERS = {
	_Fragment: Fragment,
	_createTextVNode: createTextVNode,
	_createVNode: createVNode,
	_createBlock: createBlock,
	_createCommentVNode: createCommentVNode,
	_createElementBlock: createElementBlock,
	_createElementVNode: createElementVNode,
	_createSlots: createMiniProgramSlots,
	_normalizeClass: normalizeClass,
	_normalizeStyle: normalizeStyle,
	_openBlock: openBlock,
	_renderList: renderTemplateList,
	_renderSlot: renderWxmlSlot,
	_resolveComponent: resolveComponent,
	_resolveDirective: resolveDirective,
	_resolveDynamicComponent: resolveDynamicComponent,
	_toDisplayString: toDisplayString,
	_withCtx: withCtx,
	_withDirectives: withWxmlDirectives,
}

const CANVAS_NODE_TYPE = 'dimina-canvas-node'

// Path snapshots only accept path-construction methods. Keeping this allowlist
// separate prevents malformed bridge data from invoking arbitrary context methods.
const CANVAS_PATH_STEP_METHOD_NAMES = [
	'closePath', 'moveTo', 'lineTo', 'rect', 'arc', 'arcTo',
	'quadraticCurveTo', 'bezierCurveTo',
]
const CANVAS_PATH_STEP_METHODS = new Set(CANVAS_PATH_STEP_METHOD_NAMES)

const CANVAS_DIRECT_METHODS = new Set([
	'beginPath', ...CANVAS_PATH_STEP_METHOD_NAMES,
	'clearRect', 'fillRect', 'strokeRect',
	'fillText', 'strokeText',
	'save', 'restore',
	'translate', 'rotate', 'scale', 'transform', 'setTransform',
])

// 只是给 context 上某个属性赋值的 action
const CANVAS_PROPERTY_ACTIONS = {
	setGlobalAlpha: 'globalAlpha',
	setLineCap: 'lineCap',
	setLineJoin: 'lineJoin',
	setLineWidth: 'lineWidth',
	setMiterLimit: 'miterLimit',
	setTextAlign: 'textAlign',
	setGlobalCompositeOperation: 'globalCompositeOperation',
	setLineDashOffset: 'lineDashOffset',
	setShadowBlur: 'shadowBlur',
	setShadowColor: 'shadowColor',
	setShadowOffsetX: 'shadowOffsetX',
	setShadowOffsetY: 'shadowOffsetY',
}

const CANVAS_FONT_SIZE_PATTERN = /\d+\.?\d*px/

const TYPED_ARRAY_CTORS = {
	Int8Array,
	Uint8Array,
	Uint8ClampedArray,
	Int16Array,
	Uint16Array,
	Int32Array,
	Uint32Array,
	Float32Array,
	Float64Array,
}

const WEBGL_PARAMETER_NAMES = [
	'VERSION',
	'SHADING_LANGUAGE_VERSION',
	'VENDOR',
	'RENDERER',
	'MAX_VIEWPORT_DIMS',
	'ALIASED_POINT_SIZE_RANGE',
	'ALIASED_LINE_WIDTH_RANGE',
	'COMPRESSED_TEXTURE_FORMATS',
	'MAX_TEXTURE_SIZE',
	'MAX_CUBE_MAP_TEXTURE_SIZE',
	'MAX_RENDERBUFFER_SIZE',
	'MAX_VERTEX_ATTRIBS',
	'MAX_TEXTURE_IMAGE_UNITS',
	'MAX_VERTEX_TEXTURE_IMAGE_UNITS',
	'MAX_COMBINED_TEXTURE_IMAGE_UNITS',
	'MAX_VERTEX_UNIFORM_VECTORS',
	'MAX_FRAGMENT_UNIFORM_VECTORS',
	'MAX_VARYING_VECTORS',
	'RED_BITS',
	'GREEN_BITS',
	'BLUE_BITS',
	'ALPHA_BITS',
	'DEPTH_BITS',
	'STENCIL_BITS',
	'SUBPIXEL_BITS',
	'SAMPLE_BUFFERS',
	'SAMPLES',
	'MAX_3D_TEXTURE_SIZE',
	'MAX_ARRAY_TEXTURE_LAYERS',
	'MAX_COLOR_ATTACHMENTS',
	'MAX_DRAW_BUFFERS',
	'MAX_ELEMENT_INDEX',
	'MAX_ELEMENTS_INDICES',
	'MAX_ELEMENTS_VERTICES',
	'MAX_FRAGMENT_INPUT_COMPONENTS',
	'MAX_SAMPLES',
	'MAX_SERVER_WAIT_TIMEOUT',
	'MAX_TEXTURE_LOD_BIAS',
	'MAX_TRANSFORM_FEEDBACK_INTERLEAVED_COMPONENTS',
	'MAX_TRANSFORM_FEEDBACK_SEPARATE_ATTRIBS',
	'MAX_TRANSFORM_FEEDBACK_SEPARATE_COMPONENTS',
	'MAX_UNIFORM_BLOCK_SIZE',
	'MAX_UNIFORM_BUFFER_BINDINGS',
	'MAX_VARYING_COMPONENTS',
	'MAX_VERTEX_OUTPUT_COMPONENTS',
	'UNIFORM_BUFFER_OFFSET_ALIGNMENT',
]

const WEBGL_PRECISION_NAMES = [
	'LOW_FLOAT',
	'MEDIUM_FLOAT',
	'HIGH_FLOAT',
	'LOW_INT',
	'MEDIUM_INT',
	'HIGH_INT',
]

function collectNumericConstants(value) {
	const constants = {}
	const visited = new Set()
	for (let current = value; current && current !== Object.prototype; current = Object.getPrototypeOf(current)) {
		for (const name of Object.getOwnPropertyNames(current)) {
			// WebGL enums can contain lowercase characters, e.g. ASTC's 6x6 formats.
			if (visited.has(name) || !/^[A-Z][A-Za-z0-9_]*$/.test(name)) {
				continue
			}
			visited.add(name)
			try {
				if (typeof value[name] === 'number') {
					constants[name] = value[name]
				}
			}
			catch {
				// Ignore host object properties that cannot be read in this WebView.
			}
		}
	}
	return constants
}

function collectCallableMethods(value) {
	const methods = new Set()
	for (let current = value; current && current !== Object.prototype; current = Object.getPrototypeOf(current)) {
		for (const name of Object.getOwnPropertyNames(current)) {
			if (name === 'constructor') continue
			try {
				if (typeof value[name] === 'function') methods.add(name)
			}
			catch {
				// Some host properties cannot be read on this WebKit version.
			}
		}
	}
	return [...methods]
}

function serializeCanvasResult(value, resolveResourceId, compact = false) {
	if (value === null || value === undefined || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
		return value
	}
	const resourceId = resolveResourceId?.(value)
	if (resourceId) {
		return { __canvasResourceId: resourceId }
	}
	if (ArrayBuffer.isView(value)) {
		if (compact && value.byteLength >= 1024) {
			const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
			return { __canvasTypedArray: value.constructor.name, base64: arrayBufferToBase64(bytes.slice().buffer) }
		}
		return {
			__canvasTypedArray: value.constructor.name,
			data: Array.from(value instanceof DataView ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength) : value),
		}
	}
	if (Array.isArray(value)) {
		return value.map(item => serializeCanvasResult(item, resolveResourceId, compact))
	}
	if (typeof value === 'object') {
		const result = {}
		const keys = new Set(Object.keys(value))
		for (const key of ['alpha', 'antialias', 'depth', 'desynchronized', 'failIfMajorPerformanceCaveat', 'powerPreference', 'premultipliedAlpha', 'preserveDrawingBuffer', 'stencil', 'name', 'precision', 'rangeMax', 'rangeMin', 'size', 'type']) {
			if (key in value) {
				keys.add(key)
			}
		}
		for (const key of keys) {
			const serialized = serializeCanvasResult(value[key], resolveResourceId, compact)
			if (serialized !== undefined) {
				result[key] = serialized
			}
		}
		return result
	}
	return undefined
}

function readCanvas2DState(context, stateSequences = {}) {
	const state = []
	for (const [prop, sequence] of Object.entries(stateSequences)) {
		let value
		try {
			value = context[prop]
		}
		catch {
			continue
		}
		if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) {
			state.push({ prop, sequence, value })
		}
	}
	return state
}

function describeWebGLContext(context, includeExtensionConstants = true) {
	if (!context) {
		return null
	}
	const constants = collectNumericConstants(context)
	const parameters = {}
	for (const name of WEBGL_PARAMETER_NAMES) {
		const pname = context[name]
		if (typeof pname !== 'number') {
			continue
		}
		try {
			parameters[pname] = serializeCanvasResult(context.getParameter(pname))
		}
		catch {
			// A capability is optional when the current WebGL version does not expose it.
		}
	}

	let supportedExtensions = []
	try {
		supportedExtensions = context.getSupportedExtensions?.() || []
	}
	catch {
		// Treat an unavailable extension list as empty.
	}
	const extensions = {}
	for (const name of supportedExtensions) {
		if (!includeExtensionConstants) {
			extensions[name] = { constants: {} }
			continue
		}
		try {
			const extension = context.getExtension(name)
			extensions[name] = {
				constants: extension ? collectNumericConstants(extension) : {},
				methods: extension ? collectCallableMethods(extension) : [],
			}
		}
		catch {
			extensions[name] = { constants: {} }
		}
	}

	const shaderPrecisionFormats = {}
	for (const shaderName of ['VERTEX_SHADER', 'FRAGMENT_SHADER']) {
		for (const precisionName of WEBGL_PRECISION_NAMES) {
			const shaderType = context[shaderName]
			const precisionType = context[precisionName]
			if (typeof shaderType !== 'number' || typeof precisionType !== 'number') {
				continue
			}
			try {
				const format = context.getShaderPrecisionFormat(shaderType, precisionType)
				if (format) {
					shaderPrecisionFormats[`${shaderType}:${precisionType}`] = serializeCanvasResult(format)
				}
			}
			catch {
				// Keep unsupported precision combinations out of the snapshot.
			}
		}
	}

	let contextAttributes = null
	try {
		contextAttributes = serializeCanvasResult(context.getContextAttributes?.())
	}
	catch {
		// Context attributes remain unknown if the host does not expose them.
	}

	return {
		supported: true,
		constants,
		methods: collectCallableMethods(context),
		parameters,
		contextAttributes,
		supportedExtensions,
		extensions,
		shaderPrecisionFormats,
		drawingBufferWidth: context.drawingBufferWidth,
		drawingBufferHeight: context.drawingBufferHeight,
		contextLost: Boolean(context.isContextLost?.()),
	}
}

function probeWebGLCapabilities() {
	const capabilities = {}
	for (const contextType of ['webgl', 'webgl2']) {
		const canvas = document.createElement('canvas')
		canvas.width = 1
		canvas.height = 1
		let context = null
		try {
			context = canvas.getContext(contextType)
			if (!context && contextType === 'webgl') {
				context = canvas.getContext('experimental-webgl')
			}
		}
		catch {
			// WebGL can be disabled by the WebView or device policy.
		}
		capabilities[contextType] = context ? describeWebGLContext(context) : { supported: false }
		try {
			context?.getExtension?.('WEBGL_lose_context')?.loseContext?.()
		}
		catch {
			// The temporary probe context will be reclaimed normally.
		}
	}
	return capabilities
}

function isCanvasElement(element) {
	return element?.tagName?.toLowerCase() === 'canvas'
}

function resolveCanvasNodeElement(element) {
	if (isCanvasElement(element)) {
		return element
	}
	const canvas = element?.[CANVAS_NODE_PROP]
	// DOM contract 必须仍指向这个宿主里的真实 canvas；卸载或错误复用后的陈旧引用不能登记。
	return isCanvasElement(canvas) && element.contains?.(canvas) ? canvas : null
}

class Runtime {
	constructor() {
		this.app = null
		this.fonts = new FontFaceLoader(window)
		this.pageId = null
		this.instance = new Map()
		this.moduleIds = new WeakMap()
		this.moduleRootIds = new WeakMap()
		this.renderedTrees = new Map()
		this.wxmlSnapshots = new Map()
		this.wxmlNativeIds = new WeakMap()
		this.wxmlPublishPending = null
		window.__diminaEventInfo = (target, currentTarget, moduleId, componentEvent) => this.nativeEventInfo(target, currentTarget, moduleId, componentEvent)
		window.__diminaGetWxsScope = moduleId => this.resolveInstanceElementScope(this.instance.get(moduleId)) || document.body
		this.setupData = new Map()
		this.initializedModules = new Set()
		this.preInitUpdates = new Map()
		this.objectPropertySnapshots = new WeakMap()
		this.propertyAssignments = new Map()
		this.propertyAssignmentOrder = 0
		this.intersectionObservers = new Map()
		this.mediaQueryObservers = new Map()
		this.componentAnimations = new Map()
		this.performanceObservers = new Map()
		this.canvasNodes = new Map()
		this.canvasTextureUpload = new CanvasTextureUpload()
		this.canvasResources = new Map()
		this.canvasRafIds = new Map()
		this.canvasFrameStreams = new Map()
		this.canvasCapabilities = null
		this.resourceLoadIds = new Map()
		this._pageReRenderPending = false
		// 队列和回放状态都按真实 canvas 元素隔离；canvas-id 只在组件作用域内唯一。
		// WeakMap 让卸载后的画布及其队列、save/clip 状态可以一起回收。
		this.canvasDrawQueues = new WeakMap()
		// 每块画布当前批次的基线 save 帧，draw(reserve) 靠它在不动像素的前提下回到默认绘图状态。
		this.canvasBatchFrames = new WeakMap()
		// DOM 解析本身也可能异步等待节点。按页面/组件作用域先排住「解析 + 操作」，否则先发的
		// 请求还在等 MutationObserver 时，后发请求可能先找到节点并越过它执行。
		this.canvasScopeQueues = new Map()
		this.canvasImageTimeout = 10000
		// 追踪"mC 已发出但 service 侧 created 尚未完成"的组件 setup
		// key: moduleId, value: Promise（created 完成时 resolve）
		this._pendingSetups = new Map()
		// 等待特定 moduleId 的 instance 注册到 instance map 的 resolvers
		// key: moduleId, value: resolve[]
		this._instanceWaiters = new Map()
		this.handleBeforeUnload = this.handleBeforeUnload.bind(this)

		this.installVueRuntimeHelpers()
		window.addEventListener('beforeunload', this.handleBeforeUnload)
	}

	installVueRuntimeHelpers(target = window) {
		Object.assign(target, VUE_RUNTIME_HELPERS)
	}

	handleBeforeUnload() {
		this.fonts.reset()
		if (this.intersectionObservers.size > 0) {
			for (const observers of this.intersectionObservers.values()) {
				observers.forEach(observer => observer.disconnect())
			}
			this.intersectionObservers.clear()
		}
		for (const { mediaQueryList, listener } of this.mediaQueryObservers.values()) {
			mediaQueryList.removeEventListener?.('change', listener)
			mediaQueryList.removeListener?.(listener)
		}
		this.mediaQueryObservers.clear()
		for (const animations of this.componentAnimations.values()) {
			animations.forEach(animation => animation.cancel())
		}
		this.componentAnimations.clear()
		for (const observer of this.performanceObservers.values()) {
			observer.disconnect()
		}
		this.performanceObservers.clear()
		for (const nodeId of [...this.canvasNodes.keys()]) this.disposeCanvasNode(nodeId)
		for (const frameId of this.canvasRafIds.values()) {
			cancelAnimationFrame(frameId)
		}
		this.canvasRafIds.clear()
		this.canvasFrameStreams.clear()
		this.canvasScopeQueues.clear()
		this.resourceLoadIds.clear()
		this.wxmlSnapshots.clear()
		this.wxmlPublishPending = null
		this.wxmlNativeIds = new WeakMap()
	}

	registerResourceLoad(bridgeId, resourceLoadId) {
		this.fonts.reset()
		if (!bridgeId) return
		if (typeof resourceLoadId === 'string' && resourceLoadId) {
			this.resourceLoadIds.set(bridgeId, resourceLoadId)
		}
		else {
			this.resourceLoadIds.delete(bridgeId)
		}
	}

	createDomReadyBody(bridgeId, resourceLoadId = this.resourceLoadIds.get(bridgeId)) {
		const body = { bridgeId }
		if (typeof resourceLoadId === 'string' && resourceLoadId) body.resourceLoadId = resourceLoadId
		return body
	}

	syncReactiveState(state, nextState = {}) {
		for (const key in state) {
			if (!(key in nextState)) {
				delete state[key]
			}
		}

		Object.assign(state, nextState)
	}

	/**
	 * 首次渲染
	 * [Container] resourceLoaded -> [Service] firstRender -> [Render] firstRender
	 * @param {*} opts
	 */
	firstRender(opts) {
		const { bridgeId, pagePath, pageId, query, resourceLoadId, componentStyleIsolations, pageLoad } = opts
		this.bridgeId = bridgeId
		this.templateComponentRegistries = new Map()

		const options = this.makeOptions({
			path: pagePath,
			bridgeId,
			pageId,
			query,
			resourceLoadId,
			componentStyleIsolations,
		})

		if (this.app != null) {
			this.app.unmount()
			this.app = null
		}
		if (pageLoad && !loader.activatePageStyles(pageLoad)) return
		this.wxmlPublishPending = null
		this.wxmlSnapshots.clear()
		this.app = createApp(options.app)
		const runtimeRef = this
		this.app.config.globalProperties.$syncModel = function (path, value) {
			if (typeof path !== 'string' || !path) return
			const model = resolveTemplateModel(this.$, path)
			const moduleId = model && runtimeRef.moduleIds.get(model.instance)
			if (!moduleId) return
			message.send({
				type: 'modelUpdate',
				target: 'service',
				body: { bridgeId, moduleId, path: model.path, value },
			})
		}
		this.app.mixin({
			mounted: () => this.queueWxmlTree(bridgeId),
			updated: () => this.queueWxmlTree(bridgeId),
		})
		// 全量加载基础组件，是否有必要可优化为按需加载组件
		this.app.use(Components)

		this.registerTplComponentsByPath(opts.pagePath, bridgeId)

		this.app.mount(document.body)
	}

	registerTplComponentsByPath(path, bridgeId, visited = new Set()) {
		if (visited.has(path)) {
			return
		}
		visited.add(path)

		const module = loader.getModuleByPath(path)
		if (!module?.moduleInfo) {
			return
		}

		const { usingComponents = {} } = module.moduleInfo
		for (const [name, component] of Object.entries(this.createTemplateComponents(path, bridgeId))) {
			this.app.component(name, component)
		}

		for (const componentPath of Object.values(usingComponents)) {
			this.registerTplComponentsByPath(componentPath, bridgeId, visited)
		}
	}

	createTemplateComponents(path, bridgeId) {
		this.templateComponentRegistries ||= new Map()
		const key = `${bridgeId}\u0000${path}`
		if (this.templateComponentRegistries.has(key)) return this.templateComponentRegistries.get(key)
		const registry = {}
		this.templateComponentRegistries.set(key, registry)
		const module = loader.getModuleByPath(path)
		if (!module?.moduleInfo) return registry
		const { id, tplComponents = {}, usingComponents = {}, componentPlaceholder = {} } = module.moduleInfo
		const components = this.createComponent(path, bridgeId, usingComponents, new Map(), componentPlaceholder)
		for (const [name, render] of Object.entries(tplComponents)) {
			registry[`dd-${name}`] = this.createTplComponent({ id, components, render, templateComponents: registry })
		}
		return registry
	}

	createTplComponent({ id, components, render, templateComponents }) {
		return {
			__diminaTemplate: true,
			inheritAttrs: false,
			__scopeId: `data-v-${id}`,
			components,
			props: {
				data: Object,
				diminaTemplatePaths: Object,
			},
			setup(props, { expose }) {
				const owner = inject('dimina-template-owner', null)
				const scope = owner?.provides
				if (scope?.path) {
					provide('path', scope.path)
					provide(scope.path, scope[scope.path])
					provide('info', scope.info)
					provide('externalClasses', scope.externalClasses)
					expose({ props: owner.exposed?.props, sId: owner.exposed?.sId })
				}
				const generics = scope?.[GENERIC_SCOPE] ?? inject(GENERIC_SCOPE, null)
				if (generics?.id === id) {
					provide(GENERIC_SCOPE, generics)
					registerGenericComponents(getCurrentInstance(), generics.components)
				}
				if (templateComponents) provide('dimina-template-components', templateComponents)
				const state = reactive({})
				watchEffect(() => {
					const newData = props.data || {}
					for (const key in state) {
						if (!(key in newData)) delete state[key]
					}
					Object.assign(state, newData)
				})
				return bindTemplateRender(render, state, getCurrentInstance().proxy)
			},
		}
	}

	// Component create -> Page create -> Page attached -> Component attached -> Component ready -> Page ready
	// Component attached -> Page onLoad -> Page onShow -> Component ready -> onReady
	makeOptions(opts) {
		const { path, bridgeId, pageId, resourceLoadId, componentStyleIsolations = [] } = opts
		const pageModule = loader.getModuleByPath(path)
		const {
			id,
			appStyleScopeId,
			sharedStyleScopeIds = [],
			usingComponents,
			componentPlaceholder = {},
			tplComponents,
			customTabBar,
		} = pageModule.moduleInfo
		const pageRender = pageModule.moduleInfo.render
		const customTabBarComponentName = customTabBar?.componentName
		const hasCustomTabBar = typeof customTabBarComponentName === 'string'
			&& Object.prototype.hasOwnProperty.call(usingComponents || {}, customTabBarComponentName)
		this.pageId = pageId
		const that = this
		const rootCom = 'dd-page'
		const sId = `data-v-${id}`
		// Component definitions can override the compiler's static sharing guess.
		const sharedScopes = new Set(sharedStyleScopeIds)
		for (const [scopeId, styleIsolation] of componentStyleIsolations) {
			if (styleIsolation === 'shared') sharedScopes.add(scopeId)
			else sharedScopes.delete(scopeId)
		}
		const globalStyleScopeIds = [
			appStyleScopeId ? `data-v-${appStyleScopeId}` : null,
			sId,
			...Array.from(sharedScopes, scopeId => `data-v-${scopeId}`),
		].filter(Boolean)
		const components = this.createComponent(path, bridgeId, usingComponents, new Map(), componentPlaceholder)
		const domReadyBody = this.createDomReadyBody(bridgeId, resourceLoadId)
		return {
			id,
			tplComponents,
			app: {
				render: () => {
					const _component_dd_page = resolveComponent(rootCom)
					return h(Suspense, {
						onResolve: () => {
							message.invoke({
								type: 'domReady',
								target: 'container',
								body: domReadyBody,
							})
						},
					}, {
						default: () => h(_component_dd_page),
						// fallback: () => h('div', 'Loading...'),
					})
				},
				components: {
					[rootCom]: {
						name: path,
						__scopeId: sId,
						async setup(_props, { expose }) {
							expose()
							const vueInstance = getCurrentInstance()
							provide('bridgeId', bridgeId)
							provide('pagePath', path)
							provide('path', path)
							provide('dimina-template-components', that.createTemplateComponents(path, bridgeId))
							provide(path, {
								id: that.pageId,
							})
							provide('info', {
								id: that.pageId,
								sId,
							})
							const instance = vueInstance.proxy
							instance.__page__ = true
							that.setModuleInstance(that.pageId, instance)
							usePageStyleScopes(vueInstance, globalStyleScopeIds, sId)

							let pageScrollController
							const sendPageEvent = (type, detail = {}) => message.send({
								type, target: 'service', body: { bridgeId, moduleId: pageId, ...detail },
							})

							onMounted(() => {
								pageScrollController = createPageScrollController({
									config: pageModule.moduleInfo.pageConfig,
									onScroll: scrollTop => sendPageEvent('pageScroll', { scrollTop }),
									onReachBottom: () => sendPageEvent('pageReachBottom'),
									onPullDownRefresh: () => sendPageEvent('pagePullDownRefresh'),
								})
								that.pageScrollController = pageScrollController
								nextTick(() => {
									that.publishWxmlTree(bridgeId)
									message.send({
										type: 'pageAttached',
										target: 'service',
										body: {
											bridgeId,
											moduleId: that.pageId,
										},
									})
									message.send({
										type: 'pageReady',
										target: 'service',
										body: {
											bridgeId,
											moduleId: that.pageId,
										},
									})
								})
							})

							onUnmounted(() => {
								pageScrollController?.dispose()
								if (that.pageScrollController === pageScrollController) that.pageScrollController = null
							})

							const data = reactive({})
							that.setupData.set(that.pageId, data)
							const initData = await message.wait(that.pageId)
							that.applyInitialData(that.pageId, data, initData)
							const render = bindTemplateRender(pageRender, data, instance)
							if (!hasCustomTabBar) return render
							return (...args) => {
								const pageVNode = render(...args)
								const CustomTabBar = resolveComponent(`dd-${customTabBarComponentName}`)
								return h(Fragment, null, [pageVNode, h(CustomTabBar)])
							}
					},
					components,
					},
				},

			},
		}
	}

	getParentModuleId(vueInstance) {
		let parent = vueInstance?.parent
		while (parent) {
			const moduleId = this.moduleIds.get(parent.proxy)
			if (moduleId) {
				return moduleId
			}
			parent = parent.parent
		}
	}

	applyInitialData(moduleId, data, initData) {
		const entries = Object.entries(initData)
		for (let i = 0; i < entries.length; i++) {
			const [key, value] = entries[i]
			set(data, key, value)
		}

		const pendingUpdate = this.preInitUpdates.get(moduleId)
		if (pendingUpdate) {
			const pendingData = pendingUpdate.data || pendingUpdate
			if ((pendingUpdate.changes || []).length > 0) {
				for (const change of pendingUpdate.changes) {
					set(data, change.path, change.value)
				}
			}
			else {
				for (const [key, value] of Object.entries(pendingData)) {
					set(data, key, value)
				}
			}
			this.preInitUpdates.delete(moduleId)
		}

		this.initializedModules.add(moduleId)
		return pendingUpdate
	}

	setModuleInstance(moduleId, instance) {
		if (!instance) {
			return
		}
		this.instance.set(moduleId, instance)
		this.moduleIds.set(instance, moduleId)
		if (this._instanceWaiters.has(moduleId)) {
			this._instanceWaiters.get(moduleId).forEach(resolve => resolve(instance))
			this._instanceWaiters.delete(moduleId)
		}
	}

	deleteModuleInstance(moduleId) {
		const instance = this.instance.get(moduleId)
		if (instance) {
			this.moduleIds.delete(instance)
		}
		this.instance.delete(moduleId)
	}

	registerModuleRoots(moduleId, roots) {
		for (const root of roots) {
			const moduleIds = this.moduleRootIds.get(root) || []
			if (!moduleIds.includes(moduleId)) {
				moduleIds.push(moduleId)
				this.moduleRootIds.set(root, moduleIds)
			}
		}
	}

	unregisterModuleRoots(moduleId, roots) {
		for (const root of roots) {
			const moduleIds = this.moduleRootIds.get(root)
			if (!moduleIds) {
				continue
			}
			const nextModuleIds = moduleIds.filter(id => id !== moduleId)
			if (nextModuleIds.length > 0) {
				this.moduleRootIds.set(root, nextModuleIds)
			}
			else {
				this.moduleRootIds.delete(root)
			}
		}
	}

	getRenderParentModuleId(roots, moduleId, preferredParentId) {
		for (const root of roots) {
			if (this.moduleRootIds.get(root)?.includes(preferredParentId)) return preferredParentId
			let element = root.parentElement
			while (element) {
				const moduleIds = this.moduleRootIds.get(element) || []
				const parentId = moduleIds.includes(preferredParentId) ? preferredParentId : moduleIds.find(id => id !== moduleId)
				if (parentId) {
					return parentId
				}
				element = element.parentElement
			}
		}
	}

	registerRenderedComponent(bridgeId, moduleId, roots, parentId) {
		let tree = this.renderedTrees.get(bridgeId)
		if (!tree) {
			const observer = new MutationObserver(records => this.handleRenderedMoves(bridgeId, records))
			observer.observe(document.body, { childList: true, subtree: true })
			tree = { nodes: new Map(), observer, dirty: false, mounted: [] }
			this.renderedTrees.set(bridgeId, tree)
		}
		tree.nodes.set(moduleId, { roots, parentId })
		tree.dirty = true
	}

	unregisterRenderedComponent(bridgeId, moduleId) {
		const tree = this.renderedTrees.get(bridgeId)
		if (!tree) return
		tree.nodes.delete(moduleId)
		if (tree.nodes.size === 0) {
			tree.observer.disconnect()
			this.renderedTrees.delete(bridgeId)
		}
	}

	queueRenderedMount(bridgeId, moduleId, getReadyBody) {
		const tree = this.renderedTrees.get(bridgeId)
		tree.mounted.push({ moduleId, getReadyBody })
		if (tree.mounted.length > 1) return
		nextTick(() => {
			if (this.renderedTrees.get(bridgeId) !== tree) return
			this.publishRenderedTree(bridgeId)
			this.publishWxmlTree(bridgeId)
			const mounted = tree.mounted.splice(0).filter(({ moduleId }) => tree.nodes.has(moduleId))
			// Each DOM commit attaches the full subtree before acknowledging layout.
			for (const { moduleId } of mounted) {
				const record = tree.nodes.get(moduleId)
				if (!record) continue
				const { roots, parentId } = record
				const renderedParent = this.getRenderParentModuleId(roots, moduleId, parentId)
				message.send({
					type: 'mA',
					target: 'service',
					body: { bridgeId, moduleId, parentId: renderedParent || parentId },
				})
			}
			mounted.sort((a, b) => (tree.nodes.get(a.moduleId)?.order ?? Infinity) - (tree.nodes.get(b.moduleId)?.order ?? Infinity))
			for (const { moduleId, getReadyBody } of mounted) {
				if (!tree.nodes.has(moduleId)) continue
				message.send({
					type: 'mR',
					target: 'service',
					body: { bridgeId, moduleId, ...getReadyBody() },
				})
			}
		})
	}

	handleRenderedMoves(bridgeId, records) {
		const removed = new Set()
		for (const record of records) {
			for (const node of record.removedNodes) {
				// Empty text nodes are the boundary markers of Vue fragments.
				if (node.nodeType === Node.ELEMENT_NODE || node.nodeValue === '') removed.add(node)
			}
		}
		if (!removed.size) return
		const movedNodes = new Set()
		const affectedParents = new Set()
		for (const record of records) {
			for (const node of record.addedNodes) {
				if (!removed.has(node) || !node.isConnected) continue
				movedNodes.add(node)
				affectedParents.add(record.target)
			}
		}
		if (!movedNodes.size) return

		const tree = this.renderedTrees.get(bridgeId)
		if (!tree) return
		const moved = new Set()
		const collect = (node) => {
			for (const id of this.moduleRootIds.get(node) || []) if (tree.nodes.has(id)) moved.add(id)
		}
		for (const node of movedNodes) {
			if (node.nodeType !== Node.ELEMENT_NODE) continue
			collect(node)
			node.querySelectorAll(`[${COMPONENT_HOST_ATTRIBUTE}]`).forEach(collect)
		}
		const recordsByParent = new Map()
		for (const parent of affectedParents) {
			if (parent.querySelector?.(`[${COMPONENT_HOST_ATTRIBUTE}]`)) recordsByParent.set(parent, [])
		}
		if (!moved.size && !recordsByParent.size) return
		for (const record of records) recordsByParent.get(record.target)?.push(record)
		this.publishRenderedTree(bridgeId, moved, recordsByParent)
	}

	publishRenderedTree(bridgeId, moved, recordsByParent) {
		const tree = this.renderedTrees.get(bridgeId)
		if (!tree) return
		if (!moved) {
			const records = tree.observer.takeRecords()
			if (records.length) this.handleRenderedMoves(bridgeId, records)
		}
		if (!tree.dirty && !moved?.size && !recordsByParent) return
		const nodes = [...tree.nodes].map(([moduleId, record]) => {
			const { roots } = record
			const root = roots.find(element => element.isConnected)
			const parentId = this.getRenderParentModuleId(roots, moduleId, record.parentId) || record.parentId
			return { moduleId, root, parentId, previousOrder: record.order }
		})
		nodes.sort((a, b) => {
			if (a.root === b.root) return 0
			if (!a.root || !b.root) return a.root ? -1 : 1
			const position = a.root.compareDocumentPosition(b.root)
			return position & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1
		})
		let moveSteps
		if (recordsByParent?.size) {
			const page = this.instance.get(this.pageId)?.$
			const roots = page ? [page.subTree] : nodes.map(({ moduleId }) => this.instance.get(moduleId)?.$?.subTree)
			const plan = planKeyedRelationMoves(roots, recordsByParent, nodes, this.moduleIds)
			for (const id of plan.covered) moved.delete(id)
			moveSteps = plan.steps
		}
		if (!tree.dirty && !moved?.size && !moveSteps?.length) return
		tree.dirty = false
		message.send({
			type: 'mT',
			target: 'service',
			body: {
				bridgeId,
				nodes: nodes.map(({ moduleId, parentId }, order) => {
					tree.nodes.get(moduleId).order = order
					return { moduleId, parentId, order }
				}),
				moved: moved ? [...moved] : [],
				moveSteps,
			},
		})
	}

	collectCustomEventPath(root, targetModuleId) {
		const eventPath = []
		let element = root
		while (element) {
			for (const record of orderEventBindingRecords(element._ddEventBindings)) {
				const moduleId = this.moduleIds.get(record.owner)
				const nodeModuleId = this.moduleIds.get(record.target)
				if (!moduleId) {
					continue
				}

				const isComponentHost = record.nodeType === 'component'
				// Vue 会把组件宿主与组件内部的单根节点折叠到同一 DOM
				// 元素上。事件从宿主节点开始，不应反向进入目标组件自身的内部根节点。
				if (element === root && !isComponentHost && moduleId === targetModuleId) {
					continue
				}
				// 目标组件宿主的绑定已通过 mC 传入 service，这里只保留祖先路径。
				if (isComponentHost && nodeModuleId === targetModuleId) {
					continue
				}

				eventPath.push({
					moduleId,
					nodeModuleId,
					isComponentHost,
					eventAttr: record.eventAttr,
					targetInfo: {
						id: element.id,
						dataset: { ...element.dataset, ...element._ds },
					},
				})
			}
			element = element.parentElement
		}
		return eventPath
	}

	queueWxmlTree(bridgeId) {
		if (bridgeId !== this.bridgeId || this.wxmlPublishPending) return
		const pending = nextTick(() => {
			if (this.wxmlPublishPending === pending) this.publishWxmlTree(bridgeId)
		})
		this.wxmlPublishPending = pending
	}

	publishWxmlTree(bridgeId) {
		// Mount, query and setData callbacks can consume the same Vue commit
		// before the queued mixin callback runs. Only the first needs a walk.
		if (bridgeId !== this.bridgeId) return
		const previous = this.wxmlSnapshots.get(bridgeId)
		if (!this.wxmlPublishPending && previous) return
		this.wxmlPublishPending = null
		const page = this.instance.get(this.pageId)?.$
		if (!page) return
		const { snapshot, update } = collectRenderedWxmlTree(
			page, this.pageId, this.moduleIds, this.wxmlNativeIds, collectVNodeRootElements, previous,
		)
		this.wxmlSnapshots.set(bridgeId, snapshot)
		if (update) message.send({ type: 'mW', target: 'service', body: { bridgeId, ...update } })
	}

	nativeEventInfo(target, currentTarget, moduleId, componentEvent) {
		const snapshot = this.wxmlSnapshots.get(this.bridgeId)
		if (!snapshot) return
		const listener = findRenderedNode(snapshot, currentTarget, moduleId)
		if (componentEvent && listener) {
			// 组件本身的 mark 可能在本轮属性更新中变化，由事件派发时的属性提供。
			return { mark: snapshot.tree.collectMarks(snapshot.tree.nodes.get(listener.parentId)) }
		}
		const start = findRenderedNode(snapshot, target)
		if (!start || !listener) return
		const entry = snapshot.tree.eventPath(start, true).find(item => item.node.nodeId === listener.nodeId)
		if (!entry) return
		const root = entry.target.roots?.find(element => element.nodeType === 1)
		return {
			target: { ...snapshot.tree.targetInfo(entry.target), offsetLeft: root?.offsetLeft || 0, offsetTop: root?.offsetTop || 0 },
			currentTargetDataset: entry.node.dataset,
			mark: entry.mark,
		}
	}

	createComponent(path, bridgeId, usingComponents, componentCache = new Map(), componentPlaceholder = {}) {
		if (!usingComponents || Object.keys(usingComponents).length === 0) {
			return
		}

		const components = {}
		const that = this

		for (const [componentName, componentPath] of Object.entries(usingComponents)) {
			let resolvedComponentPath = componentPath
			let cacheKey = `${path}\0${resolvedComponentPath}`
			let cachedComponent = componentCache.get(cacheKey)
			if (cachedComponent) {
				components[`dd-${componentName}`] = cachedComponent
				continue
			}

			let module = loader.getModuleByPath(resolvedComponentPath)
			if (!module?.moduleInfo) {
				const placeholderName = componentPlaceholder[componentName]
				const placeholderPath = placeholderName && usingComponents[placeholderName]
				if (placeholderPath) {
					resolvedComponentPath = placeholderPath
					cacheKey = `${path}\0${resolvedComponentPath}`
					cachedComponent = componentCache.get(cacheKey)
					if (cachedComponent) {
						components[`dd-${componentName}`] = cachedComponent
						continue
					}
					module = loader.getModuleByPath(resolvedComponentPath)
				}
			}

			// Cache component options by declaring path and resolved target/placeholder path. Registering
			// the option before walking its children closes self and mutual cycles,
			// while retaining the lexical declaring path used by setup below.
			if (!module?.moduleInfo) {
				continue
			}

			const {
				id,
				usingComponents: subUsing,
				componentPlaceholder: subPlaceholder = {},
				componentGenerics: subGenerics = {},
				customTabBar,
			} = module.moduleInfo
			const sId = `data-v-${id}`
			const styleIsolation = normalizeStyleIsolation(module.styleIsolation ?? module.moduleInfo.styleIsolation)
			const isVirtualHost = module.moduleInfo.virtualHost === true
			const genericEntries = Object.entries(subGenerics || {})

			// setup -> beforeCreate -> beforeMount
			const componentOptions = {
				name: resolvedComponentPath,
				__scopeId: sId,
				__diminaVirtualHost: isVirtualHost,
				inheritAttrs: !isVirtualHost,
				components: undefined,
				props: {
					...module.props,
					[WXML_STYLE_PROP]: { type: null },
					[GENERICS_PROP]: { type: null },
				},
				async setup(props, { attrs, expose }) {
					const parentInfo = inject('info')
					const parentPath = inject('path')
					const vueInstance = getCurrentInstance()
					if (genericEntries.length) {
						const parent = vueInstance.vnode.ctx?.provides[GENERIC_SCOPE] ?? inject(GENERIC_SCOPE, null)
						const targets = Object.create(null)
						const components = {}
						for (const [name, definition] of genericEntries) {
							const passed = props[GENERICS_PROP]?.[name]
							const value = typeof passed === 'string' ? passed : ''
							const target = (value.startsWith('generic:') ? parent?.targets[value.slice(8)] : value) || definition?.default
							targets[name] = target
							const tag = `dd-${name}`
							let resolved
							if (target?.startsWith('builtin:')) {
								resolved = vueInstance.appContext.components[`dd-${target.slice(8)}`]
							}
							else if (target) {
								resolved = that.createComponent(resolvedComponentPath, bridgeId, { [name]: target }, componentCache)[tag]
							}
							components[tag] = resolved || EmptyGeneric
						}
						provide(GENERIC_SCOPE, { id, targets, components })
						registerGenericComponents(vueInstance, components)
					}
					// External classes belong to the component that lexically declared the
					// child vnode. Slots can change the nearest Vue parent, so prefer the
					// vnode scope over the injected render-parent scope.
					const externalClassScopeId = vueInstance.vnode.scopeId || parentInfo.sId

					expose({
						props,
						sId: externalClassScopeId,
					})
					const vueParentId = that.getParentModuleId(vueInstance)
					const parentId = vueParentId || parentInfo.id
					const ownerId = that.moduleIds.get(vueInstance.vnode.ctx?.proxy) || vueInstance.vnode.ctx?.provides.info?.id || parentId
					const pageInfo = inject(path, null)
					// Slot content keeps the lexical event owner from the component that
					// declared it, even when Vue renders it below a different component.
					// A globally reused template may not have that lexical provider, so only
					// then fall back to the nearest runtime component/page instance.
					const pageId = pageInfo?.id || parentId
					const pagePath = pageInfo ? path : parentPath
					const moduleId = `${id}_${uuid()}`
					provide('info', {
						id: moduleId,
						sId,
						styleIsolation,
					})
					provide('path', resolvedComponentPath)
					provide('dimina-template-components', that.createTemplateComponents(resolvedComponentPath, bridgeId))
					provide(resolvedComponentPath, {
						id: moduleId,
						pagePath, // 声明该组件的页面或组件路径
						pageId,
					})
					const instance = vueInstance.proxy
					that.setModuleInstance(moduleId, instance)
					const normalizeCurrentProperties = () => normalizeMiniProgramPropertyValues(
						module.propertySchemas,
						normalizeStaticBooleanAttributes(
							module.propertySchemas,
							applyWxmlStyleProperty(module.propertySchemas, props, vueInstance.vnode),
							vueInstance.vnode,
						),
						{
							isAbsent: name => (
								!hasVNodeProp(vueInstance.vnode.props, name)
								&& !(name === 'style' && hasVNodeProp(vueInstance.vnode.props, WXML_STYLE_PROP))
							),
							warn: warning => console.warn('[system]', '[render]', warning),
						},
					)
					const propertySnapshots = computed(() => {
						const values = normalizeCurrentProperties()
						const reactiveNames = new Set()
						for (const [name, value] of Object.entries(values)) {
							if (!isReactive(value)) {
								values[name] = cloneDeep(value)
								continue
							}
							values[name] = that.snapshotObjectProperty(value)
							reactiveNames.add(name)
						}
						return { values, reactiveNames }
					})

					const externalClasses = []
					for (const [k, v] of Object.entries(module.props ?? {})) {
						if (v.cls) {
							// 自定义组件的外部样式类，通过 v-c-class 自定义指令处理
							externalClasses.push(k)
						}
					}
					provide('externalClasses', externalClasses)

					// 这里只把宿主节点的事件绑定登记给逻辑层；派发由 ComponentHost 的 useTouchEvents
					// 负责，tap 和普通组件一样由触摸序列合成，catch 才能通过共享的停止标记切断祖先。
					// 用原生 click 在这里派发的话，tap 会排在祖先的合成 tap 之后，后代 catchtap 拦不住祖先。
					const eventAttr = normalizeEventAttributes(attrs)

					const initialProperties = propertySnapshots.value.values
					const renderProperties = data => module.filterRenderData ? module.filterRenderData(data) : data
					const propertyNames = Object.keys(module.propertySchemas || {}).filter(name => (
						hasVNodeProp(vueInstance.vnode.props, name)
						|| (name === 'style' && hasVNodeProp(vueInstance.vnode.props, WXML_STYLE_PROP))
					))

					// Service lifecycle dispatch is synchronous. Register the one-shot data
					// listener before mC so a same-stack response cannot be lost.
					const initDataPromise = message.waitAndSend(moduleId, {
						type: 'mC', // createInstance + componentCreated
						target: 'service',
						body: {
							bridgeId,
							moduleId,
							path: resolvedComponentPath,
							isCustomTabBar: customTabBar === true,
							pageId,
							parentId,
							ownerId,
							eventAttr,
							targetInfo: {
								dataset: getDataAttributes(attrs, deepToRaw),
								id: attrs.id,
								class: attrs.class,
							},
							properties: initialProperties,
							propertyNames,
							propBindings: null, // 挂载后与事件路径一同发送
						},
					})

					// Track the component until its initial data has returned from service.
					let _pendingResolved = false
					let _resolvePending
					const _pendingResolve = () => {
						if (_pendingResolved) {
							return
						}
						_pendingResolved = true
						_resolvePending?.()
					}
					that._pendingSetups.set(moduleId, new Promise(r => (_resolvePending = r)))

					const pendingAssignments = []
					const assignmentRevision = shallowRef()
					const serviceSyncedProperties = new Set()
					const bindingDirective = vueInstance.appContext.directives['c-prop-bindings']
					const vnodeBindings = resolveTemplateProperties(
						virtualHostDirectives.get(vueInstance.vnode)?.find(([dir]) => dir === bindingDirective)?.[1]
							?? vueInstance.vnode.dirs?.find(binding => binding.dir === bindingDirective)?.value,
						vueInstance.vnode.ctx,
					)
					if (isVirtualHost) {
						const change = vueInstance.appContext.directives['c-wxs-change']
						const notifyChanges = () => {
							const vnode = vueInstance.vnode
							const value = virtualHostDirectives.get(vnode)?.find(([dir]) => dir === change)?.[1]
							if (value) invokeWxsChangeObservers(null, { value, instance: vnode.ctx?.proxy }, vnode)
						}
						onMounted(notifyChanges)
						onUpdated(notifyChanges)
					}
					const registerAssignments = bindings => that.registerPropertyAssignments(
						ownerId, moduleId, module.propertySchemas, bindings, (assignment) => {
							for (const name of assignment.names) serviceSyncedProperties.delete(name)
							if (assignment.replay && pendingAssignments.length === 0) {
								const updates = Object.fromEntries(assignment.values)
								previousNormalizedProps = { ...previousNormalizedProps, ...updates }
								publishPropertyUpdates(updates, assignment.names)
							}
							else {
								pendingAssignments.push(assignment)
								triggerRef(assignmentRevision)
							}
						},
						(names) => {
							for (const name of names) serviceSyncedProperties.add(name)
							triggerRef(assignmentRevision)
						},
					)
					let unregisterAssignments = registerAssignments(vnodeBindings)
					onScopeDispose(() => unregisterAssignments?.())

					let registeredRoots
					const registerRoots = () => {
						const roots = collectVNodeRootElements(vueInstance.subTree)
						if (roots.length === registeredRoots?.length && roots.every((root, i) => root === registeredRoots[i])) return
						that.unregisterModuleRoots(moduleId, registeredRoots || [])
						registeredRoots = roots
						that.registerModuleRoots(moduleId, roots)
						that.registerRenderedComponent(bridgeId, moduleId, roots, parentId)
						// A virtual host can share DOM roots with another mini-program component.
						const hostRoots = isVirtualHost
							? collectVNodeRootElements(vueInstance.subTree, [], child => that.moduleIds.has(child.proxy))
							: roots
						for (const root of hostRoots) {
							if (!root.hasAttribute(COMPONENT_HOST_ATTRIBUTE)) root.setAttribute(COMPONENT_HOST_ATTRIBUTE, '')
							if (root.getAttribute(STYLE_ISOLATION_ATTRIBUTE) !== styleIsolation) {
								root.setAttribute(STYLE_ISOLATION_ATTRIBUTE, styleIsolation)
							}
							if (!isVirtualHost) {
								addStyleHostToken(root, id)
							}
						}
					}
					onUpdated(() => {
						if (!isVirtualHost && registeredRoots?.length === 1 && registeredRoots[0] === instance.$el) return
						registerRoots()
						if (that.renderedTrees.get(bridgeId)?.dirty) {
							nextTick(() => that.publishRenderedTree(bridgeId))
						}
					})

					onMounted(() => {
						registerRoots()
						const propBindings = vnodeBindings ?? (isVirtualHost ? undefined : instance.$el?._propBindings)
						unregisterAssignments ||= registerAssignments(propBindings)
						const eventPathStart = isVirtualHost
							? (instance.$el?.parentElement || registeredRoots?.[0]?.parentElement || null)
							: instance.$el
						that.queueRenderedMount(bridgeId, moduleId, () => ({
							propBindings: propBindings && Object.fromEntries(
								Object.entries(propBindings).map(([name, { read, resolvePaths, scopes, scopeNames, ...binding }]) => [name, binding]),
							),
							eventPath: that.collectCustomEventPath(eventPathStart, moduleId),
						}))
					})

					let unregisterFormControl
					onUnmounted(() => {
						unregisterFormControl?.()
						that.unregisterModuleRoots(moduleId, registeredRoots || [])
						that.unregisterRenderedComponent(bridgeId, moduleId)
						message.send({
							type: 'mU',
							target: 'service',
							body: {
								bridgeId,
								moduleId,
							},
						})
						that.deleteModuleInstance(moduleId)
						that.setupData.delete(moduleId)
						that.initializedModules.delete(moduleId)
						that.preInitUpdates.delete(moduleId)
						that._pendingSetups.delete(moduleId)
						_pendingResolve()
					})

					const data = reactive({})
					that.setupData.set(moduleId, data)
					if (module.builtinBehaviors?.has('wx://form-field')) {
						unregisterFormControl = inject('registerFormControl', undefined)?.({
							getName: () => Object.prototype.hasOwnProperty.call(data, 'name') ? data.name : props.name,
							getValue: () => Object.prototype.hasOwnProperty.call(data, 'value') ? data.value : props.value,
						})
					}
					let previousNormalizedProps = initialProperties
					let propertiesBeforeInit = {}
					Object.assign(data, cloneDeep(renderProperties(initialProperties)))

					const publishPropertyUpdates = (updates, assigned) => {
						if (Object.keys(updates).length === 0) return

						const visibleUpdates = renderProperties(updates)
						Object.assign(data, cloneDeep(visibleUpdates))
						if (propertiesBeforeInit) {
							Object.assign(propertiesBeforeInit, visibleUpdates)
						}

						message.send({
							type: 't',
							target: 'service',
							body: {
								bridgeId,
								moduleId,
								methodName: assigned.length ? 'tOAssigned' : 'tO',
								event: assigned.length ? { data: updates, assigned } : updates,
							},
						})
						if (assigned.length) {
							that.notifyPropertyAssignments(moduleId, assigned.map(name => [name]), undefined, data, true)
						}
					}

					watch(
						[propertySnapshots, assignmentRevision],
						([{ values: newProps, reactiveNames }]) => {
							const syncedProperties = new Set(serviceSyncedProperties)
							serviceSyncedProperties.clear()
							const assignments = pendingAssignments.splice(0)
							const groups = assignments.map(() => ({ data: {}, assigned: new Set() }))
							const latest = groups.at(-1) || { data: {} }
							for (const [name, value] of Object.entries(newProps)) {
								// Service has already sent the filtered value in this batch.
								// Keep that data and do not echo the raw parent property back.
								if (syncedProperties.has(name)) continue
								const previous = previousNormalizedProps[name]
								// A new snapshot represents an object assignment, even when its contents are equal.
								const changed = reactiveNames.has(name) ? value !== previous : !deepEqual(value, previous)
								let assigned = false
								const scalar = isScalarProperty(value)
								if (assignments.length && (scalar || changed)) {
									for (let i = assignments.length - 1; i >= 0; i--) {
										const assignment = assignments[i]
										if (!assignment.names.includes(name)) continue
										// Only the final object snapshot is available. Keep it
										// with the last assignment that actually touched it.
										if (!scalar) {
											groups[i].data[name] = value
											assigned = true
											break
										}
										const captured = assignment.values?.has(name)
										if (changed && assigned && !captured) continue
										groups[i].data[name] = captured ? assignment.values.get(name) : value
										groups[i].assigned.add(name)
										assigned = true
									}
								}
								if (changed && !assigned) latest.data[name] = value
							}
							previousNormalizedProps = newProps
							if (groups.length === 0) {
								publishPropertyUpdates(latest.data, [])
								return
							}
							for (const [index, group] of groups.entries()) {
								const ordered = assignments[index].names.filter(name => group.assigned.has(name))
								const data = { ...Object.fromEntries(ordered.map(name => [name, group.data[name]])), ...group.data }
								publishPropertyUpdates(data, ordered)
							}
						},
					)

					const initData = await initDataPromise
					that._pendingSetups.delete(moduleId)
					_pendingResolve()
					// The initial Service reply can still contain the props sent with mC.
					that.applyInitialData(moduleId, data, renderProperties({ ...initData, ...cloneDeep(propertiesBeforeInit) }))
					propertiesBeforeInit = null
					const render = bindTemplateRender(module.moduleInfo.render, data, instance)
					if (isVirtualHost) return render
					return (...args) => markComponentHost(render(...args), styleIsolation, id)
				},
			}
			componentCache.set(cacheKey, componentOptions)
			componentOptions.components = this.createComponent(
				resolvedComponentPath,
				bridgeId,
				subUsing,
				componentCache,
				subPlaceholder,
			) || {}
			components[`dd-${componentName}`] = componentOptions
		}
		return components
	}

	updateModule(opts) {
		const { moduleId, data, changes = [] } = opts
		const setupData = this.setupData.get(moduleId)

		if (setupData) {
			if (!this.initializedModules.has(moduleId)) {
				const pendingUpdate = this.preInitUpdates.get(moduleId) || { data: {}, changes: [] }
				Object.assign(pendingUpdate.data, data)
				pendingUpdate.changes.push(...changes)
				this.preInitUpdates.set(moduleId, pendingUpdate)
			}
			if (changes.length === 0) {
				for (const key in data) {
					set(setupData, key, data[key])
				}
			}
			const bindings = this.propertyAssignments.get(moduleId)
			const ranges = bindings ? opts.propertyAssignments : undefined
			const captureData = ranges?.length > 1 ? setupData : undefined
			const applyChanges = (start, end, synced) => {
				let paths
				for (let i = start; i < end; i++) {
					const { path, value } = changes[i]
					const rootKey = path[0]
					set(setupData, path, value)
					this.invalidateObjectProperties(setupData[rootKey], path)
					if (bindings?.has(rootKey)) {
						paths ||= []
						paths.push(path)
					}
				}
				if (paths) this.notifyPropertyAssignments(moduleId, paths, synced, setupData, !!captureData)
			}
			let cursor = 0
			for (const [start, end, synced] of ranges || []) {
				if (start > cursor) applyChanges(cursor, start)
				applyChanges(start, end, synced)
				cursor = end
			}
			if (cursor < changes.length) applyChanges(cursor, changes.length)
		}
		else {
			console.warn('[system]', '[render]', `module ${moduleId} is not exist.`)
		}
		this.schedulePageReRender()
	}

	registerPropertyAssignments(ownerId, moduleId, schemas, bindings, notify, onServiceSynced) {
		if (!bindings || !schemas) return
		const ownerBindings = this.propertyAssignments.get(ownerId) || new Map()
		const registrations = []
		const propertyOrder = new Map()
		const registrationOrder = this.propertyAssignmentOrder++
		const notifyInTemplateOrder = (entries, data, capture) => {
			const names = [...entries.keys()].sort((a, b) => propertyOrder.get(a) - propertyOrder.get(b))
			const replay = [...entries.values()].some(({ entry }) => entry.binding.renderOnly || (capture && entry.binding.read))
			let values
			if (capture || replay) {
				values = new Map()
				for (const name of names) {
					const { entry, resolved } = entries.get(name)
					try {
						if (!resolved && !entry.binding.read && !entry.readPath) continue
						const raw = resolved ? resolved.read() : entry.binding.read ? entry.binding.read() : get(data, entry.readPath)
						const value = resolvePropertyValue(entry.schema, raw)
						if (isScalarProperty(value)) values.set(name, value)
					}
					catch {
						// Vue's render remains the fallback if a binding cannot be evaluated here.
					}
				}
			}
			notify({ names, values, replay: replay && values.size === names.length })
		}
		for (const [name, binding] of Object.entries(bindings)) {
			const prop = Object.hasOwn(schemas, name) ? name : toCamelCase(name)
			if (!Object.hasOwn(schemas, prop)) continue
			propertyOrder.set(prop, propertyOrder.size)
			const [readPath] = propertyBindingPaths({ expression: binding.expression })
			const paths = binding.renderOnly ? (binding.renderRoots || []).map(root => [root]) : propertyBindingPaths(binding)
			initializeTemplateBinding(binding, this.setupData.get(ownerId))
			for (const path of paths) {
				let entries = ownerBindings.get(path[0])
				if (!entries) {
					entries = new PropertyBindingBucket()
					ownerBindings.set(path[0], entries)
				}
				const entry = { moduleId, prop, path, readPath, binding, schema: schemas[prop], registrationOrder, notify: notifyInTemplateOrder, onServiceSynced }
				entries.add(entry)
				registrations.push(entry)
			}
		}
		if (registrations.length === 0) return

		this.propertyAssignments.set(ownerId, ownerBindings)
		return () => {
			for (const entry of registrations) {
				const root = entry.path[0]
				const entries = ownerBindings.get(root)
				entries.delete(entry)
				if (entries.entries.size === 0) ownerBindings.delete(root)
			}
			if (ownerBindings.size === 0) this.propertyAssignments.delete(ownerId)
		}
	}

	notifyPropertyAssignments(ownerId, paths, synced, data, capture) {
		const ownerBindings = this.propertyAssignments.get(ownerId)
		if (!ownerBindings) return
		let affected
		let serviceSynced
		let resolvedBindings
		let keyIndexes
		for (const path of paths) {
			const bucket = ownerBindings.get(path[0])
			if (!bucket) continue
			for (const entry of bucket.candidates(path)) {
				const { moduleId, prop, notify, binding, onServiceSynced } = entry
				if (synced?.[moduleId]?.includes(prop)) {
					if (onServiceSynced) {
						serviceSynced ||= new Map()
						const names = serviceSynced.get(onServiceSynced) || new Set()
						names.add(prop)
						serviceSynced.set(onServiceSynced, names)
					}
					continue
				}
				let resolved
				if (binding.renderOnly) {
					resolvedBindings ||= new Map()
					keyIndexes ||= new WeakMap()
					if (!resolvedBindings.has(binding)) {
						try {
							resolvedBindings.set(binding, resolveTemplateBinding(binding, data, keyIndexes))
						}
						catch {
							resolvedBindings.set(binding, undefined)
						}
					}
					resolved = resolvedBindings.get(binding)
					if (!resolved) continue
					if (entry.row !== undefined) bucket.move(entry, resolved.order[0])
					const pathMatched = resolved.paths.some(dep => propertyBindingPathMatches(dep, path))
					const indexMatched = resolved.indexPaths.some(dep => path.length <= dep.length && propertyBindingPathMatches(dep, path))
					if (!pathMatched && !indexMatched) continue
				}
				else if (!propertyBindingPathMatches(entry.path, path)) continue

				affected ||= new Map()
				let match = affected.get(notify)
				if (!match) {
					match = { notify, entries: new Map(), order: [], registrationOrder: entry.registrationOrder }
					affected.set(notify, match)
				}
				if (resolved?.order.length) {
					match.order = resolved.order
					match.loopGroup = binding.scopes[0].group
				}
				match.entries.set(prop, { entry, resolved })
			}
		}
		for (const [notify, names] of serviceSynced || []) notify([...names])
		if (!affected) return
		const ordered = [...affected.values()]
		const groupOrders = new Map()
		for (const match of ordered) {
			if (!match.loopGroup) continue
			const first = groupOrders.get(match.loopGroup) ?? match.registrationOrder
			groupOrders.set(match.loopGroup, Math.min(first, match.registrationOrder))
		}
		ordered.sort((a, b) => {
			if (!a.loopGroup || a.loopGroup !== b.loopGroup) {
				return (groupOrders.get(a.loopGroup) ?? a.registrationOrder)
					- (groupOrders.get(b.loopGroup) ?? b.registrationOrder)
			}
			for (let i = 0; i < Math.min(a.order.length, b.order.length); i++) {
				if (a.order[i] !== b.order[i]) return a.order[i] - b.order[i]
			}
			return a.registrationOrder - b.registrationOrder
		})
		for (const { notify, entries } of ordered) notify(entries, data, capture)
	}

	snapshotObjectProperty(value) {
		let entry = this.objectPropertySnapshots.get(value)
		if (!entry) {
			const revision = shallowRef()
			const snapshot = computed(() => {
				// Track both reactive reads and explicit setData writes that keep the same value.
				void revision.value
				return cloneDeep(value)
			})
			entry = { revision, snapshot }
			this.objectPropertySnapshots.set(value, entry)
		}
		return entry.snapshot.value
	}

	invalidateObjectProperties(value, path) {
		// The assigned path dirties bound objects along that path. Sibling
		// objects keep their cached snapshots.
		for (let i = 1; value !== null && typeof value === 'object'; i++) {
			const revision = this.objectPropertySnapshots.get(value)?.revision
			if (revision) {
				triggerRef(revision)
			}
			if (i >= path.length || !Object.hasOwn(value, path[i])) {
				break
			}
			value = value[path[i]]
		}
	}

	schedulePageReRender() {
		if (this._pageReRenderPending) return
		this._pageReRenderPending = true
		nextTick(() => {
			this._pageReRenderPending = false
			document.dispatchEvent(new CustomEvent('pageReRender'))
		})
	}

	updateModules(opts) {
		const { bridgeId, updates = [], callbackIds = [] } = opts
		updates.forEach(update => this.updateModule(update))
		// A nested write can change a bound dataset or mark without changing its
		// object identity. Vue may skip updated, so join the same pending commit.
		if (updates.some(update => update.changes?.some(({ path }) => path.length > 1))) {
			this.queueWxmlTree(bridgeId)
		}

		if (callbackIds.length > 0) {
			nextTick(() => {
				this.publishWxmlTree(bridgeId)
				callbackIds.forEach((id) => {
					message.send({
						type: 'triggerCallback',
						target: 'service',
						body: {
							bridgeId,
							id,
						},
					})
				})
			})
		}
	}

	/**
	 * 等待特定 moduleId 的 Vue instance 注册到 this.instance map，
	 * 用于 addIntersectionObserver 调用早于 setup 执行的场景（如 Page.onLoad）
	 */
	_waitForInstance(moduleId, timeout = 500) {
		const existing = this.instance.get(moduleId)
		if (existing) {
			return Promise.resolve(existing)
		}
		return new Promise((resolve) => {
			const waiters = this._instanceWaiters.get(moduleId) || []
			waiters.push(resolve)
			this._instanceWaiters.set(moduleId, waiters)
			setTimeout(() => {
				// 超时：从等待队列中移除并 resolve undefined
				const w = this._instanceWaiters.get(moduleId)
				if (w) {
					const idx = w.indexOf(resolve)
					if (idx !== -1) w.splice(idx, 1)
					if (w.length === 0) this._instanceWaiters.delete(moduleId)
				}
				resolve(undefined)
			}, timeout)
		})
	}

	resolveInstanceElementScope(instance) {
		const el = instance?.$el
		if (!el) return null
		if (el.nodeType === 1) return el
		const roots = collectVNodeRootElements(instance.$?.subTree)
		if (roots.length === 0) return el
		return {
			nodeType: 1,
			parentElement: el.parentElement || roots[0]?.parentElement || null,
			matches: selector => roots.some(root => root.matches?.(selector)),
			querySelector(selector) {
				for (const root of roots) {
					if (root.matches?.(selector)) return root
					const found = root.querySelector?.(selector)
					if (found) return found
				}
				return null
			},
			querySelectorAll(selector) {
				const matched = []
				const seen = new Set()
				for (const root of roots) {
					if (root.matches?.(selector) && !seen.has(root)) {
						seen.add(root)
						matched.push(root)
					}
					for (const node of root.querySelectorAll?.(selector) || []) {
						if (!seen.has(node)) {
							seen.add(node)
							matched.push(node)
						}
					}
				}
				return matched
			},
		}
	}

	async waitForEl(instance, timeout = 500) {
		if (!instance) {
			return
		}
		if (instance.__page__) {
			return document.body
		}
		const resolved = this.resolveInstanceElementScope(instance)
		if (resolved) {
			return resolved
		}

		return new Promise((resolve) => {
			const observer = new MutationObserver((_, obs) => {
				const next = this.resolveInstanceElementScope(instance)
				if (next) {
					obs.disconnect() // 停止观察
					resolve(next)
				}
			})

			const parentEl = instance.$parent?.$el
			if (!parentEl || parentEl.nodeType === Node.COMMENT_NODE || parentEl.nodeType === Node.TEXT_NODE) {
				observer.observe(document.body, { childList: true, subtree: true })
			}
			else {
				observer.observe(parentEl, { childList: true })
			}

			// 设置超时处理
			setTimeout(() => {
				observer.disconnect() // 超时后停止观察
				resolve()
			}, timeout)
		})
	}

	async waitForElement(parent, selector, method, timeout = 500) {
		if (!parent[method]) {
			console.warn('[system]', '[render]', `waitForElement method ${method} in ${parent.nodeType}`)
			return null
		}
		const elements = parent[method](selector)
		if (this.hasMatchedElements(elements)) {
			return elements
		}
		return new Promise((resolve) => {
			const observer = new MutationObserver((_, obs) => {
				const elements = parent[method](selector)
				if (this.hasMatchedElements(elements)) {
					obs.disconnect()
					resolve(elements)
				}
			})

			observer.observe(parent, { childList: true, subtree: true })

			setTimeout(() => {
				observer.disconnect()
				resolve()
			}, timeout)
		})
	}

	hasMatchedElements(elements) {
		if (!elements) {
			return false
		}
		if (elements instanceof NodeList || Array.isArray(elements)) {
			return elements.length > 0
		}
		return true
	}

	getCanvasNodeId(canvas) {
		if (!canvas.__diminaCanvasNodeId) {
			Object.defineProperty(canvas, '__diminaCanvasNodeId', {
				value: `canvas_${uuid()}`,
				configurable: true,
			})
		}
		return canvas.__diminaCanvasNodeId
	}

	getCanvasCapabilities() {
		if (!this.canvasCapabilities) {
			this.canvasCapabilities = { ...probeWebGLCapabilities(), typedArrayEncodings: ['rle32-v1'], deferredGLErrors: true, asyncBufferCreation: true, animationFrameStream: 1 }
		}
		return this.canvasCapabilities
	}

	publishCanvasCapabilities(bridgeId) {
		message.send({
			type: 'canvasCapabilities',
			target: 'service',
			body: {
				bridgeId,
				capabilities: this.getCanvasCapabilities(),
			},
		})
	}

	registerCanvasNode(canvas, type = canvas.getAttribute?.('type') || '2d', bridgeId) {
		const nodeId = this.getCanvasNodeId(canvas)
		const isNewNode = !this.canvasNodes.has(nodeId)
		const rect = canvas.getBoundingClientRect?.()
		const width = Math.round(rect?.width || 0)
		const height = Math.round(rect?.height || 0)
		const layoutError = canvasPixelBudgetError(width, height, { allowZero: true })
		if (isNewNode && !layoutError && width > 0 && height > 0) {
			if (canvas.width !== width) {
				canvas.width = width
			}
			if (canvas.height !== height) {
				canvas.height = height
			}
		}

		if (isNewNode) {
			this.canvasNodes.set(nodeId, {
				nodeId,
				canvas,
				contexts: new Map(),
				resourceIds: new Set(),
				bridgeId,
			})
		}
		const node = this.canvasNodes.get(nodeId)
		if (isNewNode && bridgeId && /^(webgl2?|experimental-webgl)$/.test(type)
			&& window.DiminaRenderBridge?.publishTransfer && canvas.transferControlToOffscreen) {
			const offscreen = canvas.transferControlToOffscreen()
			// This message and the selector callback share the same Worker FIFO.
			window.DiminaRenderBridge.publishTransfer({
				type: 'canvasTransfer', target: 'service',
				body: { bridgeId, nodeId, canvas: offscreen },
			}, [offscreen])
			node.transferred = true
		}
		return {
			webOffscreen: node.transferred === true,
			__diminaNodeType: CANVAS_NODE_TYPE,
			nodeId,
			type,
			width: canvas.width ?? (!layoutError && width > 0 ? width : 300),
			height: canvas.height ?? (!layoutError && height > 0 ? height : 150),
			webglCapabilities: this.getCanvasCapabilities(),
		}
	}

	createOffscreenCanvas({ bridgeId, params }) {
		const { nodeId, width = 300, height = 150, type = '2d' } = params
		// 超预算的尺寸只能来自不做前置检查的旧版基础库。抛出去会变成 webview 的未捕获异常，
		// 而这条链上其余入口都把失败收敛成告警；节点不创建，后续操作走 not-found 兜底。
		const budgetError = canvasPixelBudgetError(width, height, { allowZero: true })
		if (budgetError) {
			console.warn('[system]', '[render]', `createOffscreenCanvas ${nodeId} rejected: ${budgetError}`)
			return
		}
		const canvas = document.createElement('canvas')
		canvas.width = width
		canvas.height = height
		this.canvasNodes.set(nodeId, {
			nodeId,
			canvas,
			type,
			contexts: new Map(),
			resourceIds: new Set(),
			bridgeId,
		})
		if (type === 'webgl' || type === 'experimental-webgl' || type === 'webgl2') {
			this.publishCanvasCapabilities(bridgeId)
		}
	}

	createGameCanvas({ bridgeId, params }) {
		const { nodeId, width = 300, height = 150, type = '2d' } = params
		const budgetError = canvasPixelBudgetError(width, height, { allowZero: true })
		if (budgetError) {
			console.warn('[system]', '[render]', `createGameCanvas ${nodeId} rejected: ${budgetError}`)
			return
		}
		const existing = this.canvasNodes.get(nodeId)
		if (existing) {
			return
		}

		const canvas = document.createElement('canvas')
		canvas.width = width
		canvas.height = height
		canvas.setAttribute('data-dimina-game-canvas', '')
		Object.assign(canvas.style, {
			display: 'block',
			position: 'fixed',
			inset: '0',
			width: '100%',
			height: '100%',
			touchAction: 'none',
		})

		const serializeTouch = (touch) => ({
			identifier: touch.identifier,
			clientX: touch.clientX,
			clientY: touch.clientY,
			pageX: touch.pageX,
			pageY: touch.pageY,
			force: Number.isFinite(touch.force) ? touch.force : 0,
		})
		const handlers = new Map()
		const sendGameTouch = (eventType, touches, changedTouches, timeStamp) => {
			message.send({
				type: 'gameTouch',
				target: 'service',
				body: {
					bridgeId,
					eventType,
					touches,
					changedTouches,
					timeStamp,
				},
			})
		}
		for (const eventType of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) {
			const handler = (event) => {
				if (event.cancelable) {
					event.preventDefault()
				}
				sendGameTouch(
					eventType,
					Array.from(event.touches || [], serializeTouch),
					Array.from(event.changedTouches || [], serializeTouch),
					event.timeStamp,
				)
			}
			handlers.set(eventType, handler)
			canvas.addEventListener(eventType, handler, { passive: false })
		}

		// 微信开发者工具会把模拟器里的鼠标操作转换成小游戏触摸事件。
		// Web 容器做同样的兼容。触摸处理器已经 preventDefault，因此移动端
		// 不会再派发兼容 mouse 事件，也就不会产生一触双发。
		let mouseActive = false
		let mouseHoverEnabled = false
		const mouseEventTypes = {
			mousedown: 'touchstart',
			mousemove: 'touchmove',
			mouseup: 'touchend',
			mouseleave: 'touchcancel',
		}
		for (const [mouseType, touchType] of Object.entries(mouseEventTypes)) {
			const handler = (event) => {
				if (mouseType === 'mousedown') {
					if (event.button !== 0) return
					mouseActive = true
					mouseHoverEnabled = true
				}
				else if (mouseType === 'mousemove' && !mouseHoverEnabled) {
					return
				}
				else if (mouseType !== 'mousemove' && !mouseActive) {
					return
				}

				if (event.cancelable) event.preventDefault()
				const touch = serializeTouch({
					identifier: 0,
					clientX: event.clientX,
					clientY: event.clientY,
					pageX: event.pageX,
					pageY: event.pageY,
					force: mouseActive ? 0.5 : 0,
				})
				const ended = touchType === 'touchend' || touchType === 'touchcancel'
				sendGameTouch(touchType, ended ? [] : [touch], [touch], event.timeStamp)
				if (ended) mouseActive = false
			}
			handlers.set(mouseType, handler)
			canvas.addEventListener(mouseType, handler, { passive: false })
		}

		document.body.append(canvas)
		this.canvasNodes.set(nodeId, {
			nodeId,
			canvas,
			type,
			contexts: new Map(),
			resourceIds: new Set(),
			bridgeId,
			cleanup: () => {
				for (const [eventType, handler] of handlers) {
					canvas.removeEventListener(eventType, handler)
				}
				canvas.remove()
			},
		})
		this.publishCanvasCapabilities(bridgeId)
		// 小游戏没有 Page/WXML，也就不会经过页面 Suspense 的 domReady。
		// 首个上屏 canvas 已经挂载后复用同一容器就绪契约，让原生端关闭启动遮罩。
		message.invoke({
			type: 'domReady',
			target: 'container',
			body: this.createDomReadyBody(bridgeId),
		})
	}

	disposeCanvasNode(nodeId, bridgeId) {
		const node = this.canvasNodes.get(nodeId)
		if (!node || (node.bridgeId && bridgeId && node.bridgeId !== bridgeId)) return
		if (node.transferred) message.send({ type: 'canvasTransferredDispose', target: 'service', body: { bridgeId: node.bridgeId, nodeId } })
		node.cleanup?.()
		node.contextEventCleanup?.()
		for (const resourceId of node.resourceIds || []) {
			const resource = this.canvasResources.get(resourceId)
			if (resource && (typeof resource === 'object' || typeof resource === 'function')) {
				if ('onload' in resource) resource.onload = null
				if ('onerror' in resource) resource.onerror = null
			}
			this.canvasResources.delete(resourceId)
		}
		for (const [contextId, context] of node.contexts || []) {
			this.canvasTextureUpload.invalidate(context)
			this.canvasResources.delete(contextId)
		}
		for (const [key, frameId] of [...this.canvasRafIds]) {
			if (!key.startsWith(`${nodeId}:`)) continue
			cancelAnimationFrame(frameId)
			this.canvasRafIds.delete(key)
		}
		for (const [key, stream] of this.canvasFrameStreams) {
			if (stream.node === node) this.canvasFrameStreams.delete(key)
		}
		this.canvasNodes.delete(nodeId)
	}

	disposeCanvasNodes({ bridgeId, params }) {
		for (const nodeId of new Set(params.nodeIds || [])) this.disposeCanvasNode(nodeId, bridgeId)
	}

	observeWebGLContextEvents(node) {
		if (node.contextEventCleanup) return
		const forward = (event) => {
			for (const references of new Set(node.bufferReferences?.values() || [])) references.invalidate()
			// Service runs in another JS environment and cannot cancel this DOM event
			// before dispatch finishes. Keep native recovery enabled for its handlers.
			if (event.type === 'webglcontextlost') event.preventDefault()
			const contexts = {}
			for (const [contextId, context] of node.contexts) {
				if (event.type === 'webglcontextrestored') this.canvasTextureUpload.restore(context)
				else this.canvasTextureUpload.reset(context)
				contexts[contextId] = {
					contextLost: event.type === 'webglcontextlost',
					...(event.type === 'webglcontextrestored' ? { capabilities: describeWebGLContext(context, false) } : {}),
				}
			}
			message.send({
				type: 'canvasContextEvent', target: 'service',
				body: { bridgeId: node.bridgeId, nodeId: node.nodeId, type: event.type, statusMessage: event.statusMessage || '', contexts },
			})
		}
		node.canvas.addEventListener('webglcontextlost', forward)
		node.canvas.addEventListener('webglcontextrestored', forward)
		node.contextEventCleanup = () => {
			node.canvas.removeEventListener('webglcontextlost', forward)
			node.canvas.removeEventListener('webglcontextrestored', forward)
		}
	}

	resolveCanvasArg(value, context) {
		if (value === null || value === undefined) {
			return value
		}

		if (Array.isArray(value)) {
			return value.map(item => this.resolveCanvasArg(item, context))
		}

		if (typeof value !== 'object') {
			return value
		}

		if (value.__canvasResourceId) {
			return this.canvasResources.get(value.__canvasResourceId)
		}

		if (value.__canvasNodeId) {
			return this.canvasNodes.get(value.__canvasNodeId)?.canvas
		}

		if (value.__canvasTypedArray && (value.base64 !== undefined || ArrayBuffer.isView(value.packed))) {
			let buffer = value.packed ? value.packed.slice().buffer : base64ToArrayBuffer(value.base64)
			if (value.encoding !== undefined) {
				if (value.encoding !== 'rle32-v1') throw new TypeError('unsupported canvas typed array encoding')
				buffer = decodeCanvasRle32(buffer, value.byteLength)
			}
			if (value.__canvasTypedArray === 'DataView') return new DataView(buffer)
			const Ctor = TYPED_ARRAY_CTORS[value.__canvasTypedArray]
			if (Ctor) return new Ctor(buffer)
		}
		if (value.__canvasTypedArray) {
			const Ctor = TYPED_ARRAY_CTORS[value.__canvasTypedArray]
			if (Ctor) {
				return new Ctor(value.data || [])
			}
			if (value.__canvasTypedArray === 'DataView') {
				return new DataView(new Uint8Array(value.data || []).buffer)
			}
		}

		if (value.__canvasArrayBuffer) {
			return new Uint8Array(value.data || []).buffer
		}

		if (value.__canvasImageData) {
			const budgetError = canvasPixelBudgetError(value.width, value.height, { transferable: true })
			if (budgetError) throw new RangeError(budgetError)
			const imageData = context?.createImageData?.(value.width, value.height)
			if (!imageData?.data) throw new TypeError('target context cannot create ImageData')
			if (imageData.data.length !== value.data?.length) {
				throw new RangeError('ImageData data length does not match its dimensions')
			}
			imageData.data.set(value.data)
			return imageData
		}

		const result = {}
		for (const [key, item] of Object.entries(value)) {
			result[key] = this.resolveCanvasArg(item, context)
		}
		return result
	}

	getCanvasResource(id) {
		return this.canvasResources.get(id)
	}

	getCanvasResourceId(value) {
		if (value === null || value === undefined) {
			return null
		}
		for (const [id, resource] of this.canvasResources) {
			if (resource === value) {
				return id
			}
		}
		return null
	}

	setCanvasResource(id, value, node) {
		if (id) {
			this.canvasResources.set(id, value)
			node?.resourceIds?.add(id)
		}
	}

	getCanvasImage(imageId, node) {
		let image = this.getCanvasResource(imageId)
		if (!image) {
			image = new Image()
			image.crossOrigin = "anonymous";
			this.setCanvasResource(imageId, image, node)
		}
		return image
	}

	executeCanvasOperation(node, operation, bridgeId) {
		switch (operation.op) {
			case 'setCanvasProperty': {
				if (operation.prop === 'width' || operation.prop === 'height') {
					const width = operation.prop === 'width' ? operation.value : node.canvas.width
					const height = operation.prop === 'height' ? operation.value : node.canvas.height
					const budgetError = canvasPixelBudgetError(width, height, { allowZero: true })
					if (budgetError) throw new RangeError(budgetError)
				}
				node.canvas[operation.prop] = operation.value
				if (node.presentation && (operation.prop === 'width' || operation.prop === 'height')) {
					node.presentation.canvas[operation.prop] = operation.value
					node.presentation.dirty = false
				}
				if (operation.prop === 'width' || operation.prop === 'height') {
					for (const context of node.contexts.values()) this.canvasTextureUpload.reset(context)
				}
				break
			}
			case 'getContext': {
				let context = null
				let statusMessage
				const isWebGL = operation.contextType === 'webgl'
					|| operation.contextType === 'experimental-webgl'
					|| operation.contextType === 'webgl2'
				try {
					let canvas = node.canvas
					const needsPresentation = isWebGL && !node.presentation && node.contexts.size === 0
						&& canvas.hasAttribute?.('data-dimina-game-canvas')
					if (needsPresentation) {
						canvas = document.createElement('canvas')
						canvas.width = node.canvas.width
						canvas.height = node.canvas.height
					}
					context = canvas.getContext(
						operation.contextType,
						this.resolveCanvasArg(operation.attributes),
					)
					if (context && needsPresentation) {
						node.presentation = new WebGLFramePresentation(node.canvas, canvas, context)
						node.canvas = canvas
					}
				}
				catch (error) {
					statusMessage = error instanceof Error ? error.message : String(error)
				}
				node.contexts.set(operation.contextId, context)
				if (context && !node.presentation && node.trackRetiredBuffers && ['webgl', 'experimental-webgl'].includes(operation.contextType)) {
					node.bufferReferences ||= new Map()
					const shared = [...node.bufferReferences.values()].find(value => value.gl === context)
					node.bufferReferences.set(operation.contextId, shared || new CanvasBufferReferences(context))
				}

				this.setCanvasResource(operation.contextId, context, node)
				if (context && isWebGL) {
					this.canvasTextureUpload.register(context, operation.contextType)
					this.observeWebGLContextEvents(node)
				}
				return {
					contextId: operation.contextId,
					context: context
						? {
							success: true,
							capabilities: isWebGL ? describeWebGLContext(context, false) : null,
						}
						: {
							success: false,
							statusMessage: statusMessage || `getContext(${operation.contextType}) returned null`,
						},
				}
			}
			case 'contextSetProperty': {
				const context = this.getCanvasResource(operation.contextId)
				if (context) {
					const supported = operation.prop in context
					if (supported) {
						try {
							if (typeof context[operation.prop] === 'function') {
								this.canvasTextureUpload.disable(context)
								node.bufferReferences?.get(operation.contextId)?.invalidate()
							}
							context[operation.prop] = this.resolveCanvasArg(operation.value)
						}
						catch (error) {
							console.warn('[system]', '[render]', `Canvas context property ${operation.prop} failed: ${error}`)
						}
					}
					if (operation.feedback === 'state') {
						let value
						try {
							value = supported
								? context[operation.prop]
								: this.resolveCanvasArg(operation.previousValue)
						}
						catch {
							break
						}
						if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) {
							return {
								contextId: operation.contextId,
								state: {
									prop: operation.prop,
									sequence: operation.sequence,
									value,
								},
							}
						}
					}
				}
				break
			}
			case 'contextCall': {
				const context = this.getCanvasResource(operation.contextId)
				const method = context?.[operation.method]
				const resetFallback = operation.method === 'reset' && context && typeof method !== 'function'
				if (typeof method !== 'function' && !resetFallback) {
					break
				}
				const wireUpload = operation.method === 'texImage2D' && !operation.typedArrayUpdateId
					&& operation.args?.length === 9 && operation.args[8]?.encoding === 'rle32-v1'
				const args = (operation.args || []).map((arg, index) => wireUpload && index === 8 ? arg : this.resolveCanvasArg(arg, context))
				// 兼容 active ImageData wire contract 之前发布的基础库：旧 service 会把 ImageData
				// 序列化成普通 {width,height,data}，新 render 在真正调用前补回浏览器对象。
				if (operation.method === 'putImageData' && args[0]?.data instanceof Uint8ClampedArray
					&& Object.prototype.toString.call(args[0]) !== '[object ImageData]') {
					const legacy = args[0]
					const budgetError = canvasPixelBudgetError(legacy.width, legacy.height, { transferable: true })
					if (budgetError) throw new RangeError(budgetError)
					const imageData = context.createImageData(legacy.width, legacy.height)
					if (imageData.data.length !== legacy.data.length) {
						throw new RangeError('ImageData data length does not match its dimensions')
					}
					imageData.data.set(legacy.data)
					args[0] = imageData
				}
				const references = node.bufferReferences?.get(operation.contextId)
				references?.before(operation.method, args)
				let resolvingWire = false
				try {
					if (resetFallback) {
						// 老 WebKit 没有 CanvasRenderingContext2D.reset()；重设相同 backing width
						// 是 HTML Canvas 规范提供的等价全状态/像素/路径/clip 重置入口。
						const backingWidth = node.canvas.width
						node.canvas.width = backingWidth
					}
					else {
						let result
						if (!(wireUpload && this.canvasTextureUpload.invokeRleUpload(context, args))) {
							resolvingWire = wireUpload
							const preparedUpload = wireUpload ? this.canvasTextureUpload.prepareRleUpload(context, args) : null
							if (wireUpload && !preparedUpload) args[8] = this.resolveCanvasArg(args[8], context)
							resolvingWire = false
							result = preparedUpload ? preparedUpload() : this.canvasTextureUpload.invoke(context, operation.method, args, () => method.apply(context, args))
						}
						this.setCanvasResource(operation.resultId, result, node)
						references?.after(operation.method, args, result, operation.resultId,
							node.resourceIds?.has(operation.args?.[0]?.__canvasResourceId), operation.contextId)

						if (context === node.presentation?.gl) node.presentation.markDraw(operation.method)
					}
				}
				catch (error) {
					if (resolvingWire) throw error
					console.warn('[system]', '[render]', `Canvas context call ${operation.method} failed: ${error}`)
				}

				const feedback = {
					contextId: operation.contextId,
				}
				if (operation.feedback === 'resource') {
					feedback.resource = { resourceId: operation.resultId, metadata: { created: Boolean(this.getCanvasResource(operation.resultId)) } }
				}
				if (operation.feedback === 'shader') {
					const shader = args[0]
					let metadata = { compileStatus: false, infoLog: '' }
					try {
						metadata = {
							shaderType: context.getShaderParameter(shader, context.SHADER_TYPE),
							compileStatus: context.getShaderParameter(shader, context.COMPILE_STATUS),
							infoLog: context.getShaderInfoLog(shader) || '',
						}
					}
					catch {
						// Resource creation can legitimately fail and return null.
					}
					feedback.resource = {
						resourceId: operation.args?.[0]?.__canvasResourceId,
						metadata,
					}
				}
				else if (operation.feedback === 'program') {
					const program = args[0]
					let metadata = { linkStatus: false, validateStatus: false, infoLog: '' }
					try {
						metadata = {
							linkStatus: context.getProgramParameter(program, context.LINK_STATUS),
							validateStatus: context.getProgramParameter(program, context.VALIDATE_STATUS),
							infoLog: context.getProgramInfoLog(program) || '',
						}
					}
					catch {
						// Resource creation can legitimately fail and return null.
					}
					feedback.resource = {
						resourceId: operation.args?.[0]?.__canvasResourceId,
						metadata,
					}
				}
				if (operation.typedArrayUpdateId && Number.isInteger(operation.typedArrayArgIndex)) {
					feedback.typedArray = {
						id: operation.typedArrayUpdateId,
						value: serializeCanvasResult(args[operation.typedArrayArgIndex], undefined, operation.binary),
					}
				}
				if (operation.feedback === 'stateSnapshot') {
					feedback.state = readCanvas2DState(context, operation.stateSequences)
				}
				return feedback
			}
			case 'contextStateSnapshot': {
				const context = this.getCanvasResource(operation.contextId)
				if (!context) break
				return {
					contextId: operation.contextId,
					state: readCanvas2DState(context, operation.stateSequences),
				}
			}
			case 'contextQuery': {
				const context = this.getCanvasResource(operation.contextId)
				const method = context?.[operation.method]
				if (typeof method !== 'function') {
					break
				}
				let value = null
				let queryError
				try {
					const args = (operation.args || []).map(arg => this.resolveCanvasArg(arg))
					value = this.canvasTextureUpload.invoke(context, operation.method, args, () => method.apply(context, args))
				}
				catch (error) {
					queryError = { name: error.name, message: error.message }
					console.warn('[system]', '[render]', `Canvas context query ${operation.method} failed: ${error}`)
				}
				return {
					contextId: operation.contextId,
					query: {
						key: operation.key,
						value: serializeCanvasResult(value, item => this.getCanvasResourceId(item), operation.binary),
						error: queryError,
					},
				}
			}
			case 'contextFeedback':
				break
			case 'getExtension': {
				const context = this.getCanvasResource(operation.contextId)
				let extension = null
				try {
					extension = context?.getExtension?.(operation.name) || null
				}
				catch (error) {
					console.warn('[system]', '[render]', `Canvas extension ${operation.name} failed: ${error}`)
				}
				this.setCanvasResource(operation.extensionId, extension, node)
				node.bufferReferences?.get(operation.contextId)?.extensionEnabled(extension)
				if (operation.key) {
					return {
						contextId: operation.contextId,
						query: {
							key: operation.key,
							value: {
								supported: Boolean(extension),
								constants: extension ? collectNumericConstants(extension) : {},
								methods: extension ? collectCallableMethods(extension) : [],
							},
						},
					}
				}
				break
			}
			case 'extensionCall': {
				// These extensions only affect vertex state or draw into already tracked
				// framebuffers. Unknown extension mutations invalidate texture proofs.
				if (!['createVertexArrayOES', 'deleteVertexArrayOES', 'bindVertexArrayOES', 'isVertexArrayOES',
					'vertexAttribDivisorANGLE', 'drawArraysInstancedANGLE', 'drawElementsInstancedANGLE'].includes(operation.method)) {
					this.canvasTextureUpload.disable(this.getCanvasResource(operation.contextId))
				}
				const extension = this.getCanvasResource(operation.extensionId)
				const method = extension?.[operation.method]
				let result = null
				let queryError
				if (typeof method === 'function') {
					try {
						const args = (operation.args || []).map(arg => this.resolveCanvasArg(arg))
						result = method.apply(extension, args)
						this.setCanvasResource(operation.resultId, result, node)
						node.bufferReferences?.get(operation.contextId)?.extensionCall(extension, operation.method, args, result,
							node.resourceIds?.has(operation.args?.[0]?.__canvasResourceId))

						if (this.getCanvasResource(operation.contextId) === node.presentation?.gl) node.presentation.markDraw(operation.method)
					}
					catch (error) {
						queryError = { name: error.name, message: error.message }
						console.warn('[system]', '[render]', `Canvas extension call ${operation.method} failed: ${error}`)
					}
				}
				return {
					contextId: operation.contextId,
					...(operation.key ? { query: {
						key: operation.key,
						value: serializeCanvasResult(result, item => this.getCanvasResourceId(item), operation.binary),
						error: queryError,
					} } : {}),
					...(operation.feedback === 'resource' ? { resource: {
						resourceId: operation.resultId, metadata: { created: Boolean(result) },
					} } : {}),
				}
			}
			case 'resourceCall': {
				const resource = this.getCanvasResource(operation.resourceId)
				const method = resource?.[operation.method]
				if (typeof method === 'function') {
					const result = method.apply(resource, (operation.args || []).map(arg => this.resolveCanvasArg(arg)))
					this.setCanvasResource(operation.resultId, result, node)
				}
				break
			}
			case 'createImage':
				this.getCanvasImage(operation.imageId, node)
				break
			case 'imageSetSrc': {
				const image = this.getCanvasImage(operation.imageId, node)
				const settle = (outcome) => {
					image.onload = null
					image.onerror = null
					if (operation.callback) {
						this.triggerCallback(bridgeId, operation.callback, outcome)
					}
					else {
						const callbackId = outcome.ok ? operation.onload : operation.onerror
						this.triggerCallback(bridgeId, callbackId, outcome.value)
					}
				}
				image.onload = () => {
					settle({ ok: true, value: { width: image.width, height: image.height } })
				}
				image.onerror = () => {
					settle({ ok: false, value: { errMsg: `createImage:fail ${operation.src}` } })
				}
				image.src = resolvePackageAsset(operation.src)
				break
			}
			case 'getImageData': {
				const context = this.getCanvasResource(operation.contextId)
				if (context) {
					const budgetError = canvasPixelBudgetError(operation.width, operation.height, { transferable: true })
					if (budgetError) throw new RangeError(budgetError)
					const imageData = context.getImageData(operation.x, operation.y, operation.width, operation.height)
					const value = operation.resultEnvelope
						? {
							__canvasImageData: true,
							data: Array.from(imageData.data),
							width: imageData.width,
							height: imageData.height,
						}
						: {
							data: Array.from(imageData.data),
							width: imageData.width,
							height: imageData.height,
						}
					this.triggerCallback(bridgeId, operation.callback,
						operation.resultEnvelope ? { ok: true, value } : value)
				}
				break
			}
			case 'toDataURL': {
				const mimeType = operation.mimeType || 'image/png'
				const dataURL = operation.quality !== undefined
					? node.canvas.toDataURL(mimeType, operation.quality)
					: node.canvas.toDataURL(mimeType)
				this.triggerCallback(bridgeId, operation.callback,
					operation.resultEnvelope ? { ok: true, value: dataURL } : dataURL)
				break
			}
			default:
				console.warn('[system]', '[render]', `Unsupported canvas node operation: ${operation.op}`)
		}
	}

	canvasNodeFlush({ bridgeId, params, synchronous = false }) {
		const node = this.canvasNodes.get(params.nodeId)
		if (!node) {
			if (synchronous) return { error: 'canvas node not found' }
			console.warn('[system]', '[render]', `canvas node ${params.nodeId} not found`)
			for (const operation of params.operations || []) {
				this.triggerCallback(bridgeId, operation.callback,
					operation.resultEnvelope ? { ok: false, error: 'canvas node not found' } : undefined)
			}
			this.triggerCallback(bridgeId, params.feedback, {})
			return
		}

		if (params.trackRetiredBuffers === 1 && node.bridgeId === bridgeId) node.trackRetiredBuffers = true

		const feedback = {
			contexts: {},
			typedArrays: [],
		}
		const touchedContexts = new Set()
		const errorFeedbackContexts = new Set()
		for (const operation of params.operations || []) {
			if (operation.contextId) {
				touchedContexts.add(operation.contextId)
				if (operation.op === 'contextFeedback') errorFeedbackContexts.add(operation.contextId)
			}
			let result
			try {
				result = this.executeCanvasOperation(node, operation, bridgeId)
			}
			catch (error) {
				const reason = error instanceof Error ? error.message : String(error)
				console.warn('[system]', '[render]', `Canvas operation ${operation.op} failed: ${reason}`)
				this.triggerCallback(bridgeId, operation.callback,
					operation.resultEnvelope ? { ok: false, error: reason } : undefined)
				continue
			}
			if (!result) {
				continue
			}
			if (result.contextId) {
				feedback.contexts[result.contextId] ||= {}
				if (result.context) {
					Object.assign(feedback.contexts[result.contextId], result.context)
				}
				if (result.resource?.resourceId) {
					feedback.contexts[result.contextId].resources ||= []
					feedback.contexts[result.contextId].resources.push(result.resource)
				}
				if (result.query) {
					feedback.contexts[result.contextId].queries ||= []
					feedback.contexts[result.contextId].queries.push(result.query)
				}
				if (result.state) {
					feedback.contexts[result.contextId].state ||= []
					feedback.contexts[result.contextId].state.push(...(Array.isArray(result.state) ? result.state : [result.state]))
				}
			}
			if (result.typedArray) {
				feedback.typedArrays.push(result.typedArray)
			}
		}

		// Legacy services collect errors after every feedback batch. A negotiated
		// service leaves the real GL sticky flags untouched until an error query.
		const feedbackContexts = params.deferErrorFeedback === true ? errorFeedbackContexts : touchedContexts
		for (const contextId of params.feedback ? feedbackContexts : []) {
			const context = this.getCanvasResource(contextId)
			if (!context || typeof context.getError !== 'function') {
				continue
			}
			feedback.contexts[contextId] ||= {}
			feedback.contexts[contextId].contextLost = Boolean(context.isContextLost?.())
			const errors = this.canvasTextureUpload.drainErrors(context)
			for (let i = 0; i < 32; i++) {
				const error = context.getError()
				if (error === context.NO_ERROR) {
					break
				}
				if (!errors.includes(error)) errors.push(error)
			}
			if (errors.length > 0) {
				feedback.contexts[contextId].errors = errors
			}
		}
		// Existing query/allocation feedback acknowledges retirement too. Keep proof
		// queued across fire-and-forget batches instead of adding a per-frame event.
		if (node.trackRetiredBuffers && (synchronous || params.feedback)) {
			for (const references of new Set(node.bufferReferences?.values() || [])) {
				for (const { id, contextId } of references.drain()) {
					if (!node.resourceIds?.has(id)) continue
					const context = feedback.contexts[contextId] ||= {}
					context.retiredBuffers ||= []
					context.retiredBuffers.push(id)
				}
			}
		}
		if (synchronous) return feedback
		node.presentation?.present()
		this.triggerCallback(bridgeId, params.feedback, feedback)
	}

	canvasNodeSubscribeAnimationFrame({ bridgeId, params }) {
		const node = this.canvasNodes.get(params.nodeId)
		if (!node || node.bridgeId !== bridgeId || params.version !== 1
			|| !Number.isSafeInteger(params.requestId) || params.requestId <= 0 || typeof params.callback !== 'string') return
		const key = `${params.nodeId}:${params.requestId}`
		if (this.canvasFrameStreams.has(key) || this.canvasRafIds.has(key)) return
		const stream = { node, bridgeId, sequence: 0, acknowledged: 0 }
		stream.schedule = () => {
			if (this.canvasFrameStreams.get(key) !== stream || this.canvasRafIds.has(key)
				// Bound queued callbacks even when Service is busy or its transport closes.
				|| stream.sequence - stream.acknowledged >= 4) return
			this.canvasRafIds.set(key, requestAnimationFrame((timestamp) => {
				if (this.canvasFrameStreams.get(key) !== stream || this.canvasNodes.get(params.nodeId) !== node) return
				this.canvasRafIds.delete(key)
				const sequence = ++stream.sequence
				stream.schedule()
				this.triggerCallback(bridgeId, params.callback, { requestId: params.requestId, sequence, timestamp })
			}))
		}
		this.canvasFrameStreams.set(key, stream)
		stream.schedule()
	}

	canvasNodeAcknowledgeAnimationFrame({ bridgeId, params }) {
		const key = `${params.nodeId}:${params.requestId}`
		const stream = this.canvasFrameStreams.get(key)
		if (!stream || stream.bridgeId !== bridgeId || this.canvasNodes.get(params.nodeId) !== stream.node
			|| !Number.isSafeInteger(params.sequence) || params.sequence <= stream.acknowledged || params.sequence > stream.sequence) return
		stream.acknowledged = params.sequence
		// A credit resumes a new real RAF; it never replays or synthesizes a timestamp.
		stream.schedule()
	}

	canvasNodeRequestAnimationFrame({ bridgeId, params }) {
		const key = `${params.nodeId}:${params.requestId}`
		const frameId = requestAnimationFrame((timestamp) => {
			this.canvasRafIds.delete(key)
			this.triggerCallback(bridgeId, params.callback, timestamp)
		})
		this.canvasRafIds.set(key, frameId)
	}

	canvasNodeCancelAnimationFrame({ bridgeId, params }) {
		const key = `${params.nodeId}:${params.requestId}`
		const stream = this.canvasFrameStreams.get(key)
		if (stream && stream.bridgeId !== bridgeId) return
		this.canvasFrameStreams.delete(key)
		const frameId = this.canvasRafIds.get(key)
		if (frameId !== undefined) {
			cancelAnimationFrame(frameId)
			this.canvasRafIds.delete(key)
		}
	}

	async selectorQuery(opts) {
		const { bridgeId, params: { tasks, success } } = opts
		const executeQuery = async () => {
			this.publishWxmlTree(bridgeId)
			const snapshot = this.wxmlSnapshots.get(bridgeId)
			const results = await Promise.all(tasks.map(async (task) => {
				const { moduleId, selector, single, fields } = task
				if (moduleId === 0) return this.parseViewport(fields)
				if (snapshot?.tree.nodes.has(`s:${moduleId}`)) {
					const matches = snapshot.tree.query(moduleId, selector, single)
					const parse = node => this.parseElement(node.roots?.find(element => element.nodeType === 1), fields, bridgeId, node, snapshot.tree)
					return single ? matches[0] ? parse(matches[0]) : null : Promise.all(matches.map(parse))
				}
				const el = await this.waitForEl(this.instance.get(moduleId))
				if (!el) {
					console.warn('[system]', '[render]', `module ${moduleId} dom is not exist.`)
					return single ? null : []
				}

				if (!el.querySelector) {
					console.warn('system', '[render]', `selectorQuery el node type is ${el.nodeType}`)
					return null
				}

				const selectors = selector.split(',').map(s => `${s.trim()}:not([data-dd-cloned] *)`).join(',')

				if (single) {
					// 排除任何带有 data-dd-cloned 属性的父元素的子元素
					const targetElement = el.querySelector(selectors)
					return targetElement ? await this.parseElement(targetElement, fields, bridgeId) : null
				}
				else {
					// 排除带有 data-dd-cloned 属性的元素
					const targetElements = el.querySelectorAll(selectors)
					const results = []
					for (const el of targetElements) {
						const result = await this.parseElement(el, fields, bridgeId)
						results.push(result)
					}
					return results
				}
			}))

			return results
		}

		try {
			// Vue's commit is the ordering barrier; zero-size nodes are valid results.
			await nextTick()
			const res = await executeQuery()

			message.send({
				type: 'triggerCallback',
				target: 'service',
				body: {
					bridgeId,
					id: success,
					args: res,
				},
			})
		}
		catch (error) {
			console.error('[system]', '[render]', 'selectorQuery error:', error)
		}
	}

	parseViewport(fields) {
		const viewport = document.documentElement
		const body = document.body
		const data = {}
		if (fields.id) data.id = ''
		if (fields.dataset) data.dataset = {}
		if (fields.mark) data.mark = {}
		if (fields.rect) Object.assign(data, { left: 0, top: 0, right: 0, bottom: 0 })
		if (fields.size) {
			// A zero-height iframe can still have a non-empty, scrollable body.
			const root = viewport.clientWidth || viewport.clientHeight ? viewport : body
			Object.assign(data, { width: root.clientWidth, height: root.clientHeight })
		}
		if (fields.scrollOffset) Object.assign(data, {
			scrollLeft: viewport.scrollLeft || body.scrollLeft,
			scrollTop: viewport.scrollTop || body.scrollTop,
			scrollWidth: viewport.scrollWidth || body.scrollWidth,
			scrollHeight: viewport.scrollHeight || body.scrollHeight,
		})
		return data
	}

	videoContext(opts) {
		message.event.emit('videoContext', opts.params)
	}

	mapContext(opts) {
		return invokeMapContext(opts, msg => message.send(msg))
	}

	/**
	 * 确保元素已准备好（有尺寸）
	 */
	ensureElementReady(element) {
		return new Promise((resolve) => {
			if (this.isElementReady(element)) {
				return resolve(element)
			}

			const observer = new ResizeObserver((entries) => {
				if (entries[0]?.contentRect?.height > 0 || entries[0]?.contentRect?.width > 0) {
					observer.disconnect()
					resolve(element)
				}
			})

			observer.observe(element)

			// 设置超时，防止无限等待
			setTimeout(() => {
				observer.disconnect()
				resolve(element)
			}, 500)
		})
	}

	/**
	 * 检查元素是否已准备好（有尺寸）
	 */
	isElementReady(element) {
		if (!element) {
			return false
		}
		const rect = element.getBoundingClientRect()
		return rect.height > 0 || rect.width > 0
	}

	/**
	 * https://developers.weixin.qq.com/miniprogram/dev/api/wxml/NodesRef.fields.html
	 */
	async parseElement(targetElement, fields, bridgeId, node, tree) {
		const data = {}

		if (fields.id) {
			data.id = node?.id ?? targetElement?.id ?? ''
		}

		if (fields.dataset) {
			data.dataset = node?.dataset || targetElement?._ds || { ...targetElement?.dataset }
		}

		// 是否返回节点 mark
		if (fields.mark) {
			data.mark = node && tree ? tree.collectMarks(node) : {}
		}

		if (fields.rect) {
			const { left, top, right, bottom } = this.getQueryNodeRect(targetElement, node)
			data.left = left
			data.top = top
			data.right = right
			data.bottom = bottom
		}

		if (fields.size) {
			const { width, height } = this.getQueryNodeRect(targetElement, node)
			data.width = node || fields.rect ? width : targetElement?.offsetWidth || 0
			data.height = node || fields.rect ? height : targetElement?.offsetHeight || 0
		}

		if (fields.scrollOffset) {
			const scrollable = !node || node.tag === 'scroll-view'
			data.scrollHeight = scrollable ? targetElement?.scrollHeight || 0 : 0
			data.scrollLeft = scrollable ? targetElement?.scrollLeft || 0 : 0
			data.scrollTop = scrollable ? targetElement?.scrollTop || 0 : 0
			data.scrollWidth = scrollable ? targetElement?.scrollWidth || 0 : 0
		}

		// 指定属性名列表，返回节点对应属性名的当前属性值（只能获得组件文档中标注的常规属性值，id class style 和事件绑定的属性值不可获取）
		if (fields.properties && Array.isArray(fields.properties)) {
			fields.properties.forEach((prop) => {
				if (['id', 'class', 'style'].includes(prop) || /^(?:capture-)?(?:bind|catch|on)/.test(prop)) return
				const name = toCamelCase(prop)
				if (node && Object.prototype.hasOwnProperty.call(node.properties || {}, name)) data[name] = node.properties[name]
			})
		}

		// 指定样式名列表，返回节点对应样式名的当前值
		if (fields.computedStyle && Array.isArray(fields.computedStyle)) {
			const computedStyle = targetElement ? window.getComputedStyle(targetElement) : null
			fields.computedStyle.forEach((style) => {
				if (computedStyle && computedStyle[style] !== undefined) data[style] = computedStyle[style]
			})
		}

		if (fields.node) {
			const canvas = resolveCanvasNodeElement(targetElement)
			if (canvas) data.node = this.registerCanvasNode(canvas, canvas.getAttribute?.('type') || '2d', bridgeId)
		}
		if (fields.context && node && ['video', 'map', 'canvas'].includes(node.tag)) {
			const id = node.tag === 'canvas' ? node.properties.canvasId : node.id
			if (node.tag !== 'canvas' || id) {
				data.context = { __diminaSelectorContext: true, type: node.tag, id, moduleId: node.scopeId }
			}
		}

		return data
	}

	getQueryNodeRect(element, node) {
		const roots = node?.roots?.filter(root => root.nodeType === 1) || (element ? [element] : [])
		const rects = roots.map(root => this.getElementRect(root))
		if (!rects.length) return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }
		const left = Math.min(...rects.map(rect => rect.left))
		const top = Math.min(...rects.map(rect => rect.top))
		const right = Math.max(...rects.map(rect => rect.right))
		const bottom = Math.max(...rects.map(rect => rect.bottom))
		return { left, top, right, bottom, width: right - left, height: bottom - top }
	}

	getElementRect(element) {
		return element.getBoundingClientRect()
	}

	triggerCallback(bridgeId, id, args = [], data) {
		if (!id) {
			return
		}
		const body = {
			bridgeId,
			id,
		}
		if (args !== undefined) {
			body.args = args
		}
		if (data !== undefined) {
			body.data = data
		}
		message.send({
			type: 'triggerCallback',
			target: 'service',
			body,
		})
	}

	startPullDownRefresh(options) {
		this.invokePullDownRefresh('startPullDownRefresh', 'start', options)
	}

	stopPullDownRefresh(options) {
		this.invokePullDownRefresh('stopPullDownRefresh', 'stop', options)
	}

	invokePullDownRefresh(name, action, { bridgeId, params = {} }) {
		const available = bridgeId === this.bridgeId && this.pageScrollController
		const result = { errMsg: available ? `${name}:ok` : `${name}:fail page not ready` }
		if (available) this.pageScrollController[action]()
		this.triggerCallback(bridgeId, available ? params.success : params.fail, result, result)
		this.triggerCallback(bridgeId, params.complete, result, result)
	}

	async loadFontFace({ bridgeId, params }) {
		let error
		try { await this.fonts.load(params) }
		catch (reason) { error = reason.message || String(reason) }
		message.send({ type: 'fontFaceLoaded', target: 'service', body: {
			bridgeId, requestId: params.requestId, ...(error ? { error } : {}),
		} })
	}

	triggerCanvasFailure(bridgeId, params, errMsg) {
		const result = { errMsg }
		this.triggerCallback(bridgeId, params.fail, result, result)
		this.triggerCallback(bridgeId, params.complete, result, result)
	}

	async getCanvasElement(canvasId, moduleId, bridgeId) {
		// 逻辑层在未显式传组件时使用页面 bridgeId；页面根本身则登记在另一套 pageId 下。
		// bridgeId 明确代表当前页面作用域，可以直接落到 document.body，不能把它当成失效组件 id。
		const isPageScope = !moduleId || moduleId === bridgeId
		const scope = isPageScope ? document.body : await this.waitForEl(this.instance.get(moduleId))
		if (!scope?.querySelector) {
			return null
		}
		const owner = isPageScope ? this.pageId : moduleId
		const candidates = () => [
			...(scope.matches?.('canvas[canvas-id]') ? [scope] : []),
			...scope.querySelectorAll('canvas[canvas-id]'),
		]
			.filter(el => el.getAttribute('canvas-id') === String(canvasId) && !el.getAttribute('type'))
		const belongsToLegacyScope = (canvas) => {
			const componentHost = canvas.closest?.(`[${COMPONENT_HOST_ATTRIBUTE}]`)
			if (isPageScope) return componentHost === null
			return componentHost === null || componentHost === scope
		}
		const resolve = () => {
			const matches = candidates()
			const activeOwned = matches.find(el => el[CANVAS_OWNER_PROP] === owner
				&& el[CANVAS_ACTIVE_PROP] === true)
			if (activeOwned) return activeOwned

			// 兼容已经发布过 owner、但早于 active contract 的基础库。旧实现隐藏的 duplicate
			// 不得借兼容路径重新成为候选。
			const legacyOwned = matches.find(el => el[CANVAS_OWNER_PROP] === owner
				&& el[CANVAS_ACTIVE_PROP] === undefined
				&& el.closest?.('.dd-canvas')?.style.display !== 'none')
			if (legacyOwned) return legacyOwned

			return matches.find(el => el[CANVAS_OWNER_PROP] === undefined
				&& el[CANVAS_ACTIVE_PROP] === undefined
				&& belongsToLegacyScope(el)) || null
		}

		const resolved = resolve()
		if (resolved) return resolved
		return new Promise((done) => {
			const settle = () => {
				const canvas = resolve()
				if (!canvas) return false
				observer.disconnect()
				scope.removeEventListener(CANVAS_CONTRACT_CHANGE_EVENT, settle)
				done(canvas)
				return true
			}
			const observer = new MutationObserver(settle)
			observer.observe(scope, {
				attributes: true,
				attributeFilter: ['canvas-id', 'type'],
				childList: true,
				subtree: true,
			})
			scope.addEventListener(CANVAS_CONTRACT_CHANGE_EVENT, settle)
			setTimeout(() => {
				observer.disconnect()
				scope.removeEventListener(CANVAS_CONTRACT_CHANGE_EVENT, settle)
				done(null)
			}, 500)
		})
	}

	ensureCanvasResolution(canvas) {
		const rect = canvas.getBoundingClientRect()
		const width = Math.max(Math.round(rect.width), 1)
		const height = Math.max(Math.round(rect.height), 1)
		const layoutError = canvasPixelBudgetError(width, height)
		if (layoutError) throw new RangeError(layoutError)

		let resized = false
		if (canvas.width !== width) {
			canvas.width = width
			resized = true
		}
		if (canvas.height !== height) {
			canvas.height = height
			resized = true
		}
		return resized
	}

	loadCanvasImage(src) {
		return new Promise((resolve, reject) => {
			const image = new Image()
			let timer = null
			const settle = (done, value) => {
				if (timer !== null) {
					clearTimeout(timer)
					timer = null
				}
				image.onload = null
				image.onerror = null
				done(value)
			}
			image.crossOrigin = 'anonymous'
			image.onload = () => settle(resolve, image)
			image.onerror = () => settle(reject, new Error(`Failed to load image: ${src}`))
			// 服务器把连接 hold 住时 onload/onerror 都不会来，没有这道超时会堵死整块画布的回放队列
			timer = setTimeout(
				() => settle(reject, new Error(`Timed out loading image: ${src}`)),
				this.canvasImageTimeout,
			)
			image.src = resolvePackageAsset(src)
		})
	}

	/**
	 * 单条 action 失败会终止整批并由 drawCanvas 走 fail/complete，与官方批级 try/catch 一致。
	 */
	async replayCanvasActions(context, actions = [], frame = null) {
		for (const action of actions) {
			const { type, args = [] } = action || {}
			await this.applyCanvasAction(context, type, args, frame)
		}
	}

	async applyCanvasAction(context, type, args, frame = null) {
		// save / restore 与批次基线帧共用一本账：批次开始时弹掉的正是这里压进去的帧。
		// 没有配平的 restore 必须停在批内，否则会连基线帧一起弹走，下一批就拿不到默认状态了
		// ——真实 canvas 对空栈 restore 本来也是空操作。
		if (frame && type === 'save') {
			context.save()
			frame.depth += 1
			return
		}
		if (frame && type === 'restore') {
			if (frame.depth === 0) {
				return
			}
			context.restore()
			frame.depth -= 1
			return
		}

		if (CANVAS_DIRECT_METHODS.has(type)) {
			context[type](...args)
			return
		}

		const property = CANVAS_PROPERTY_ACTIONS[type]
		if (property) {
			context[property] = args[0]
			return
		}

		switch (type) {
			case 'fillPath':
			case 'strokePath':
			case 'clip': {
				if (Array.isArray(args[0])) {
					this.replayCanvasPath(context, args[0])
				}
				context[type === 'fillPath' ? 'fill' : type === 'strokePath' ? 'stroke' : 'clip']()
				break
			}
			case 'fill':
			case 'stroke':
				context[type](...args)
				break
			case 'drawImage': {
				const [src, ...drawArgs] = args
				const image = await this.loadCanvasImage(src)
				context.drawImage(image, ...drawArgs)
				break
			}
			case 'setFillStyle':
			case 'setStrokeStyle': {
				const style = await this.resolveCanvasStyle(context, args[0])
				context[type === 'setFillStyle' ? 'fillStyle' : 'strokeStyle'] = style
				break
			}
			case 'setShadow':
				context.shadowOffsetX = args[0]
				context.shadowOffsetY = args[1]
				context.shadowBlur = args[2]
				context.shadowColor = args[3]
				break
			case 'setLineDash':
				context.setLineDash(args[0] || [])
				context.lineDashOffset = args[1] || 0
				break
			case 'setTextBaseline':
				// 'normal' 是微信文档列出的合法值，官方示例里也在用，但它不是 canvas 的合法枚举值——
				// 直接赋过去会被静默忽略、停在上一次的基线上。官方回放层就是这么映射的。
				context.textBaseline = args[0] === 'normal' ? 'alphabetic' : args[0]
				break
			case 'setFont':
				context.font = args[0]
				break
			case 'setFontSize':
				// 字号之外的字体分量只存在于 context.font 里，替换而不是重拼，免得丢掉字体族
				context.font = String(context.font).replace(CANVAS_FONT_SIZE_PATTERN, `${args[0]}px`)
				break
			default:
				throw new Error(`Unsupported canvas action: ${type}`)
		}
	}

	replayCanvasPath(context, path = []) {
		context.beginPath()
		for (const step of path) {
			const { type, args = [] } = step || {}
			if (!CANVAS_PATH_STEP_METHODS.has(type)) {
				throw new Error(`Unsupported canvas path action: ${type}`)
			}
			context[type](...args)
		}
	}

	/**
	 * fillStyle / strokeStyle 的值可能是颜色字符串，也可能是逻辑层传来的渐变、图案描述。
	 */
	async resolveCanvasStyle(context, value) {
		if (!value || typeof value !== 'object') {
			return value
		}
		if (value.__canvasStyle === 'gradient') {
			const data = value.data || []
			const gradient = value.type === 'radial'
				// 旧版 createCircularGradient(x, y, r) 是以 (x, y) 为共同圆心的径向渐变
				? context.createRadialGradient(data[0], data[1], 0, data[0], data[1], data[2])
				: context.createLinearGradient(data[0], data[1], data[2], data[3])
			for (const [stop, color] of value.colorStop || []) {
				gradient.addColorStop(stop, color)
			}
			return gradient
		}
		if (value.__canvasStyle === 'pattern') {
			const image = await this.loadCanvasImage(value.image)
			return context.createPattern(image, value.repetition)
		}
		return value
	}

	/**
	 * reserve:false 通过重建 backing store 同时清除像素、裁剪区、save 栈和绘图状态。
	 * 微信 iOS 的底层字号是例外：它跨 draw(false) 以及同画布的新 CanvasContext 泄漏。
	 */
	resetCanvasForDraw(context, canvas) {
		const font = context.font
		const { width } = canvas
		canvas.width = width
		context.font = font
	}

	/**
	 * draw(reserve) 只保留像素，不保留绘图状态：官方示例里第二批没重设 fillStyle 时画出来是默认黑色。
	 * 保留像素就不能重建 backing store，因此用一层基线 save 帧承载整批状态——
	 * 下批开始时弹掉它，样式、变换和裁剪区一起回到默认值，画面不动。
	 * 微信 iOS 的底层字号是例外：它跨批次泄漏，两条重置路径都要把 font 带回来。
	 */
	beginCanvasBatch(context, canvas, reserve) {
		const previous = this.canvasBatchFrames.get(canvas)
		if (reserve && previous) {
			const font = context.font
			// 基线帧之上还剩多少批内 save 就弹多少，最后一次弹的才是基线帧本身。
			for (let i = 0; i <= previous.depth; i++) {
				context.restore()
			}
			context.font = font
		}
		else if (!reserve) {
			this.resetCanvasForDraw(context, canvas)
		}
		context.save()
		const frame = { depth: 0 }
		this.canvasBatchFrames.set(canvas, frame)
		return frame
	}

	/**
	 * 同一块画布上的异步操作必须串行：回放要等图片加载，导出和像素操作要等回放完成。
	 * 实际 canvas 元素是队列身份的唯一真相源；同名但不同作用域的画布互不阻塞。
	 */
	enqueueCanvasTask(canvas, task) {
		const previous = this.canvasDrawQueues.get(canvas) || Promise.resolve()
		const current = previous.then(task)
		const done = current.catch(() => {}).then(() => {
			if (this.canvasDrawQueues.get(canvas) === done) {
				this.canvasDrawQueues.delete(canvas)
			}
		})
		this.canvasDrawQueues.set(canvas, done)
		return done
	}

	enqueueCanvasScopeTask(scopeKey, task) {
		const previous = this.canvasScopeQueues.get(scopeKey) || Promise.resolve()
		const current = previous.then(task)
		const done = current.catch(() => {}).then(() => {
			if (this.canvasScopeQueues.get(scopeKey) === done) {
				this.canvasScopeQueues.delete(scopeKey)
			}
		})
		this.canvasScopeQueues.set(scopeKey, done)
		return done
	}

	queueCanvasOperation({ bridgeId, params }, operation) {
		const scopeKey = JSON.stringify([bridgeId, params.moduleId || bridgeId])
		let resolution
		const lookupDone = this.enqueueCanvasScopeTask(scopeKey, async () => {
			if (params.canvasValidationError) {
				resolution = { canvas: null, lookupError: null }
				return
			}
			let canvas
			let lookupError
			try {
				canvas = await this.getCanvasElement(params.canvasId, params.moduleId, bridgeId)
			}
			catch (error) {
				lookupError = error
			}
			resolution = { canvas, lookupError }
		})
		return lookupDone.then(() => {
			const { canvas, lookupError } = resolution
			const task = () => operation.call(this, { bridgeId, params, canvas, lookupError })
			return canvas ? this.enqueueCanvasTask(canvas, task) : task()
		})
	}

	drawCanvas(request) {
		return this.queueCanvasOperation(request, this.runCanvasDraw)
	}

	async runCanvasDraw({ bridgeId, params, canvas, lookupError }) {
		const { canvasId, actions = [], reserve = false } = params
		try {
			if (lookupError) {
				throw lookupError
			}
			if (!canvas) {
				this.triggerCanvasFailure(bridgeId, params, `drawCanvas:fail canvas ${canvasId} not found`)
				return
			}

			// 分辨率变化会重建 backing store，上一批的基线帧随之消失，不能再去弹它。
			if (this.ensureCanvasResolution(canvas)) {
				this.canvasBatchFrames.delete(canvas)
			}
			const context = canvas.getContext('2d')

			const frame = this.beginCanvasBatch(context, canvas, reserve)
			await this.replayCanvasActions(context, actions, frame)
			const result = { errMsg: 'drawCanvas:ok' }
			this.triggerCallback(bridgeId, params.success, result, result)
			this.triggerCallback(bridgeId, params.complete, result, result)
		}
		catch (error) {
			this.triggerCanvasFailure(bridgeId, params, `drawCanvas:fail ${error.message}`)
		}
	}

	/**
	 * 导出也排进这块画布的队列，否则会拍到刚被清屏、或者还在等图片的半成品画面。
	 */
	canvasToTempFilePath(request) {
		return this.queueCanvasOperation(request, this.runCanvasToTempFilePath)
	}

	async runCanvasToTempFilePath({ bridgeId, params, canvas, lookupError }) {
		const fileType = params.fileType === 'jpg' || params.fileType === 'png' ? params.fileType : 'png'

		try {
			if (params.canvasValidationError) {
				this.triggerCanvasFailure(bridgeId, params, `canvasToTempFilePath:fail ${params.canvasValidationError}`)
				return
			}
			if (lookupError) {
				throw lookupError
			}
			if (!canvas) {
				this.triggerCanvasFailure(bridgeId, params, `canvasToTempFilePath:fail canvas ${params.canvasId} not found`)
				return
			}
			const requestedX = Number(params.x) || 0
			const requestedY = Number(params.y) || 0
			const x = requestedX < 0 || requestedX > canvas.width ? 0 : requestedX
			const y = requestedY < 0 || requestedY > canvas.height ? 0 : requestedY
			const requestedWidth = Number(params.width)
			const requestedHeight = Number(params.height)
			const exportWidth = requestedWidth ? Math.min(canvas.width - x, requestedWidth) : canvas.width - x
			const exportHeight = requestedHeight ? Math.min(canvas.height - y, requestedHeight) : canvas.height - y
			const { height: outputHeight, width: outputWidth } = resolveCanvasExportSize({
				destHeight: params.destHeight,
				destWidth: params.destWidth,
				fallbackHeight: exportHeight,
				fallbackWidth: exportWidth,
				pixelRatio: params.pixelRatio,
			})
			const outputCanvas = document.createElement('canvas')
			outputCanvas.width = outputWidth
			outputCanvas.height = outputHeight
			const outputContext = outputCanvas.getContext('2d')
			if (!outputContext) {
				throw new Error('2d context is unavailable')
			}
			outputContext.drawImage(
				canvas,
				x,
				y,
				exportWidth,
				exportHeight,
				0,
				0,
				outputWidth,
				outputHeight,
			)

			const mimeType = fileType === 'jpg' ? 'image/jpeg' : 'image/png'
			const numericQuality = Number(params.quality)
			const quality = fileType !== 'jpg'
				|| Number.isNaN(numericQuality)
				|| numericQuality <= 0
				|| numericQuality > 1
				? 1
				: numericQuality
			const dataURL = outputCanvas
				.toDataURL(mimeType, quality)
				.replace(/^data:image\/(jpg|jpeg|png);base64,/, '')

			message.invoke({
				type: 'invokeAPI',
				target: 'container',
				body: {
					name: 'saveCanvasTempFile',
					bridgeId,
					params: {
						dataURL,
						fileType,
						success: params.success,
						fail: params.fail,
						complete: params.complete,
					},
				},
			})
		}
		catch (error) {
			this.triggerCanvasFailure(bridgeId, params, `canvasToTempFilePath:fail ${error.message}`)
		}
	}

	canvasGetImageData(request) {
		return this.queueCanvasOperation(request, this.runCanvasGetImageData)
	}

	async runCanvasGetImageData({ bridgeId, params, canvas, lookupError }) {
		try {
			if (params.canvasValidationError) {
				this.triggerCanvasFailure(bridgeId, params, `canvasGetImageData:fail ${params.canvasValidationError}`)
				return
			}
			if (lookupError) {
				throw lookupError
			}
			if (!canvas) {
				this.triggerCanvasFailure(bridgeId, params, `canvasGetImageData:fail canvas ${params.canvasId} not found`)
				return
			}
			const budgetError = canvasPixelBudgetError(params.width, params.height, { transferable: true })
			if (budgetError) {
				this.triggerCanvasFailure(bridgeId, params, `canvasGetImageData:fail ${budgetError}`)
				return
			}
			const context = canvas.getContext('2d')
			const imageData = context.getImageData(params.x, params.y, params.width, params.height)
			const result = {
				width: imageData.width,
				height: imageData.height,
				data: Array.from(imageData.data),
				errMsg: 'canvasGetImageData:ok',
			}
			this.triggerCallback(bridgeId, params.success, result, result)
			this.triggerCallback(bridgeId, params.complete, result, result)
		}
		catch (error) {
			this.triggerCanvasFailure(bridgeId, params, `canvasGetImageData:fail ${error.message}`)
		}
	}

	canvasPutImageData(request) {
		return this.queueCanvasOperation(request, this.runCanvasPutImageData)
	}

	async runCanvasPutImageData({ bridgeId, params, canvas, lookupError }) {
		try {
			if (params.canvasValidationError) {
				this.triggerCanvasFailure(bridgeId, params, `canvasPutImageData:fail ${params.canvasValidationError}`)
				return
			}
			if (lookupError) {
				throw lookupError
			}
			if (!canvas) {
				this.triggerCanvasFailure(bridgeId, params, `canvasPutImageData:fail canvas ${params.canvasId} not found`)
				return
			}
			const budgetError = canvasPixelBudgetError(params.width, params.height, { transferable: true })
			if (budgetError) {
				this.triggerCanvasFailure(bridgeId, params, `canvasPutImageData:fail ${budgetError}`)
				return
			}
			const context = canvas.getContext('2d')
			const imageData = context.createImageData(params.width, params.height)
			imageData.data.set(params.data || [])
			context.putImageData(imageData, params.x, params.y)
			const result = { errMsg: 'canvasPutImageData:ok' }
			this.triggerCallback(bridgeId, params.success, result, result)
			this.triggerCallback(bridgeId, params.complete, result, result)
		}
		catch (error) {
			this.triggerCanvasFailure(bridgeId, params, `canvasPutImageData:fail ${error.message}`)
		}
	}

	showToast({ params }) {
		window.__globalAPI.showToast(params)
	}

	hideToast({ params }) {
		window.__globalAPI.hideToast(params)
	}

	addIntersectionObserver(opts) {
		(async () => {
			const { bridgeId, params: { targetSelector, relativeInfo, moduleId, options, success } } = opts

			// 先等 moduleId 对应的 Vue instance 注册（处理 Page.onLoad 等早于 setup 执行的场景）
			const instance = await this._waitForInstance(moduleId)
			const el = await this.waitForEl(instance)
			if (!el) {
				console.error('[system]', '[render]', 'Failed to find element for intersection observer')
				return
			}
			// 创建所有参考区域的观察器配置
			const observers = []
			for (const info of relativeInfo) {
				const observerOptions = {
					root: null,
					threshold: options.thresholds,
					rootMargin: info.margins,
					initialRatio: options.initialRatio,
					observeAll: options.observeAll,
				}

				if (info.selector === null) {
					// viewport 情况
					observerOptions.root = null
					observers.push({ options: observerOptions })
					continue
				}

				// relativeTo 情况
				const relativeEl = await this.waitForElement(el, info.selector, 'querySelector')
				const targetEls = await this.waitForElement(el, targetSelector, options.observeAll ? 'querySelectorAll' : 'querySelector')

				if (!relativeEl || !targetEls) {
					console.warn('[system]', '[render]', 'Failed to find elements')
					continue
				}

				// 检查是否为祖先关系
				const isAncestor = Array.isArray(targetEls) || targetEls instanceof NodeList
					? Array.from(targetEls).some(target => target && relativeEl.contains(target))
					: relativeEl.contains(targetEls)

				if (isAncestor) {
					// 祖先元素关系，使用标准设置
					observerOptions.root = relativeEl
				}
				else {
					const position = window.getComputedStyle(relativeEl).position
					if (position === 'fixed') {
						// 非祖先关系，且是固定元素，使用 rootMargin 模拟，getBoundingClientRect()或由于祖先的 transform 数据错误
						const computedStyle = window.getComputedStyle(relativeEl)
						const top = Number.parseFloat(computedStyle.top) || 0
						const bottom = top + Number.parseFloat(computedStyle.height) || 0
						const left = Number.parseFloat(computedStyle.left) || 0
						const right = left + Number.parseFloat(computedStyle.width) || 0
						// 计算相对于视口的边距
						observerOptions.root = null
						observerOptions.type = 'fixed'
						observerOptions.rootMargin = `${-top}px ${-(window.innerWidth - right)}px ${-(window.innerHeight - bottom)}px ${-left}px`
					}
					else {
						continue
					}
				}

				observers.push({ options: observerOptions })
			}

			const targetEls = await this.waitForElement(el, targetSelector, options.observeAll ? 'querySelectorAll' : 'querySelector')
			if (!targetEls) {
				console.error('[system]', '[render]', 'Failed to find target element for intersection observer')
				return
			}

			// 目标 DOM 已出现，等待所有 pending setup 完成（service 侧 created 与初始数据握手完毕），
			// 但排除 observer 调用方自身（moduleId），避免在 created/onLoad 内调用时产生循环等待。
			// 这保证了：IntersectionObserver 首次回调到达 service 时，目标 DOM 内子组件的
			// 生命周期钩子（如 EventBus.once 注册）已就绪。
			const pendingExceptSelf = Array.from(this._pendingSetups.entries())
				.filter(([id]) => id !== moduleId)
				.map(([, promise]) => promise)
			if (pendingExceptSelf.length > 0) {
				await Promise.all(pendingExceptSelf)
			}

			const allObservers = observers.map(({ options }) => {
				let initRatio = options.initialRatio
				const observer = new IntersectionObserver((entries) => {
					entries.forEach((entry) => {
						if (entry.intersectionRatio === initRatio)
							return
						initRatio = entry.intersectionRatio
						// 检查元素是否真的离开视口
						const { top, bottom } = entry.boundingClientRect
						const viewportHeight = window.innerHeight

						// 如果元素还在视口范围内，则不触发回调
						if (!options.type && !entry.isIntersecting
							&& top >= 0
							&& bottom <= viewportHeight) {
							return
						}

						message.send({
							type: 'triggerCallback',
							target: 'service',
							body: {
								bridgeId,
								id: success,
								args: {
									info: {
										boundingClientRect: entry.boundingClientRect, // 目标边界
										intersectionRatio: entry.intersectionRatio, // 相交比例
										intersectionRect: entry.intersectionRect, // 相交区域的边界
										relativeRect: entry.rootBounds, // 相对参考区域
										time: entry.time,
										id: entry.target.id || '',
										dataset: { ...entry.target.dataset, ...entry.target._ds },
									},
								},
							},
						})
					})
				}, options)

				if (options.observeAll) {
					Array.from(targetEls).forEach(target => observer.observe(target))
				}
				else {
					observer.observe(targetEls)
				}

				return observer
			})

			const observerId = uuid()
			this.intersectionObservers.set(observerId, allObservers)

			message.send({
				type: 'triggerCallback',
				target: 'service',
				body: {
					bridgeId,
					id: success,
					args: { observerId },
				},
			})
		})()
	}

	removeIntersectionObserver({ params: { observerId } }) {
		if (!observerId) {
			return
		}
		const observers = this.intersectionObservers.get(observerId)
		if (observers) {
			// 断开所有观察器的连接
			observers.forEach(observer => observer.disconnect())
			this.intersectionObservers.delete(observerId)
		}
	}

	addMediaQueryObserver({ bridgeId, params }) {
		const { condition = {}, success } = params
		const mediaFeatures = {
			minWidth: 'min-width',
			maxWidth: 'max-width',
			width: 'width',
			minHeight: 'min-height',
			maxHeight: 'max-height',
			height: 'height',
		}
		const clauses = []
		for (const [key, feature] of Object.entries(mediaFeatures)) {
			if (Number.isFinite(condition[key]) && condition[key] >= 0) {
				clauses.push(`(${feature}: ${condition[key]}px)`)
			}
		}
		if (condition.orientation) {
			clauses.push(`(orientation: ${condition.orientation})`)
		}

		const mediaQueryList = window.matchMedia(clauses.join(' and ') || 'all')
		const observerId = uuid()
		const listener = event => this.triggerCallback(bridgeId, success, {
			observerId,
			matches: event.matches,
		})
		if (mediaQueryList.addEventListener) {
			mediaQueryList.addEventListener('change', listener)
		}
		else {
			mediaQueryList.addListener?.(listener)
		}
		this.mediaQueryObservers.set(observerId, { mediaQueryList, listener })
		this.triggerCallback(bridgeId, success, {
			observerId,
			matches: mediaQueryList.matches,
		})
	}

	removeMediaQueryObserver({ params: { observerId } }) {
		const observer = this.mediaQueryObservers.get(observerId)
		if (!observer) {
			return
		}
		if (observer.mediaQueryList.removeEventListener) {
			observer.mediaQueryList.removeEventListener('change', observer.listener)
		}
		else {
			observer.mediaQueryList.removeListener?.(observer.listener)
		}
		this.mediaQueryObservers.delete(observerId)
	}

	async componentAnimate({ bridgeId, params }) {
		const { moduleId, selector, keyframes = [], duration = 0, success } = params
		const root = await this.waitForEl(this.instance.get(moduleId))
		const elements = root?.querySelectorAll?.(selector) || []
		const animationKey = `${moduleId}:${selector}`
		const previousAnimations = this.componentAnimations.get(animationKey)
		previousAnimations?.forEach(animation => animation.cancel())

		const normalizedKeyframes = Array.from(keyframes, (keyframe) => {
			const normalized = { ...keyframe }
			if (normalized.ease && !normalized.easing) {
				normalized.easing = normalized.ease
				delete normalized.ease
			}
			return normalized
		})
		const animations = Array.from(elements, element => element.animate(normalizedKeyframes, {
			duration: Math.max(Number(duration) || 0, 0),
			fill: 'forwards',
		}))
		const animationSet = new Set(animations)
		this.componentAnimations.set(animationKey, animationSet)
		await Promise.allSettled(animations.map(animation => animation.finished))
		if (this.componentAnimations.get(animationKey) === animationSet) {
			this.componentAnimations.delete(animationKey)
		}
		this.triggerCallback(bridgeId, success)
	}

	async componentClearAnimation({ bridgeId, params }) {
		const { moduleId, selector, options = {}, success } = params
		const animationKey = `${moduleId}:${selector}`
		const animations = this.componentAnimations.get(animationKey) || []
		for (const animation of animations) {
			if (options.final) {
				try {
					animation.finish()
					animation.commitStyles?.()
				}
				catch {
					// An idle or scroll-driven animation cannot always be finished.
				}
			}
			animation.cancel()
		}
		this.componentAnimations.delete(animationKey)
		this.triggerCallback(bridgeId, success)
	}

	addPerformanceObserver({ bridgeId, params }) {
		const { entryTypes = [], success } = params
		const observerId = uuid()
		if (typeof PerformanceObserver === 'undefined') {
			this.triggerCallback(bridgeId, success, { observerId, unsupported: true })
			return
		}

		const supportedTypes = new Set(PerformanceObserver.supportedEntryTypes || [])
		const normalizedTypes = entryTypes.filter(type => supportedTypes.size === 0 || supportedTypes.has(type))
		const observer = new PerformanceObserver((list) => {
			const entries = list.getEntries().map(entry => (
				typeof entry.toJSON === 'function'
					? entry.toJSON()
					: {
						name: entry.name,
						entryType: entry.entryType,
						startTime: entry.startTime,
						duration: entry.duration,
					}
			))
			this.triggerCallback(bridgeId, success, {
				observerId,
				data: { entryList: JSON.stringify(entries) },
			})
		})
		if (normalizedTypes.length > 0) {
			observer.observe({ entryTypes: normalizedTypes })
		}
		this.performanceObservers.set(observerId, observer)
		this.triggerCallback(bridgeId, success, { observerId })
	}

	removePerformanceObserver({ params: { observerId } }) {
		const observer = this.performanceObservers.get(observerId)
		observer?.disconnect()
		this.performanceObservers.delete(observerId)
	}
}

export default new Runtime()
