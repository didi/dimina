import { getDataAttributes, WEB_VIEW_NATIVE_MOUNT_PROP, WxmlTree } from '@dimina/common'
import { normalizeClass } from 'vue'

let nextNativeId = 0

function eventBindings(props = {}) {
	const events = {}
	for (const [name, value] of Object.entries(props)) {
		const match = name.match(/^(capture-)?(bind|catch)(?::)?(.+)$/)
		if (!match || value == null || value === '') continue
		const [, capture, phase, type] = match
		const binding = capture ? phase === 'catch' ? 'captureCatch' : 'captureBind' : phase
		;(events[type] ||= {})[binding] = value
	}
	return events
}

function declaringModule(context, moduleIds) {
	if (!context || context.type?.__tagName) return
	const direct = moduleIds.get(context.proxy)
	if (direct) return direct
	const path = context.provides?.path
	return path && context.provides[path]?.id
}

function readAttributes(props) {
	const dataset = getDataAttributes(props, value => value)
	delete dataset.ddComponentHost
	delete dataset.ddStyleIsolation
	delete dataset.ddStyleHost
	const marks = {}
	for (const name in props) {
		if (name.startsWith('mark:')) marks[name.slice(5)] = props[name]
	}
	return { dataset, marks }
}

// Builtins must remain in the selector tree, including wrappers and null
// matches. Only custom event paths and web-views need event data in Service.
function selectorNode(record) {
	if (record.shadow) return record
	const { nodeId, parentId, id, class: className, virtual, slotOrder } = record
	return { nodeId, parentId, id, class: className, virtual, slotOrder }
}

function eventNode(record) {
	const { scopeId, composedParentId, componentId, shadowRootId, tag, nativeId, nativeMountToken, nativeMountStartedAt } = record
	Object.assign(record, readAttributes(record.props))
	// Service dispatches custom events synchronously and cannot measure their
	// targets. Keep layout reads off ordinary selectors and unbound wrappers.
	const eventAttr = eventBindings(record.props)
	const needsOffset = componentId || record.virtual || tag === 'web-view' || Object.keys(eventAttr).length
	const root = needsOffset && record.roots.find(element => element.nodeType === 1)
	return {
		...selectorNode(record), scopeId, composedParentId, componentId, shadowRootId, tag,
		nativeId, nativeMountToken, nativeMountStartedAt,
		dataset: record.dataset, marks: record.marks, eventAttr,
		...(needsOffset && { offsetLeft: root?.offsetLeft || 0, offsetTop: root?.offsetTop || 0 }),
	}
}

function diffRecords(records, previous) {
	const changes = []
	const byId = new Map()
	let structural = previous?.records.length !== records.length
	for (let i = 0; i < records.length; i++) {
		const record = records[i]
		const { nodeId, parentId, slotOrder } = record
		byId.set(nodeId, record)
		// Dataset and mark values can be mutated in place. Compare detached
		// values on event paths only. Plain selectors need just scalar comparisons.
		let node
		if (record.onEventPath || record.tag === 'web-view') {
			node = eventNode(record)
			record.signature = JSON.stringify(node)
		}
		const old = previous?.byId.get(nodeId)
		const moved = !old || old.parentId !== parentId || old.slotOrder !== slotOrder
		if (moved || previous?.records[i]?.nodeId !== nodeId) structural = true
		if (moved || old.virtual !== record.virtual || old.id !== record.id
			|| old.class !== record.class || old.signature !== record.signature) {
			changes.push(node || selectorNode(record))
		}
	}
	let update
	if (!previous) update = { nodes: changes }
	else if (structural) update = { changes, order: [...byId.keys()] }
	else if (changes.length) update = { changes }
	return { byId, update }
}

/**
 * Read Vue's committed VNodes, not its flattened DOM. A custom component and its
 * internal root may share one element; fragments have no element at all. Keep
 * those WXML hosts and shadow roots as separate logical nodes.
 */
export function collectRenderedWxmlTree(page, pageId, moduleIds, nativeIds, collectRoots, previous) {
	const records = [{ nodeId: `s:${pageId}`, scopeId: pageId, shadow: true }]
	const ancestors = [records[0]]
	const visited = new Set()
	const walk = (vnode) => {
		if (!vnode || typeof vnode !== 'object' || visited.has(vnode)) return
		visited.add(vnode)
		const component = vnode.component
		const componentId = component && moduleIds.get(component.proxy)
		const ownerId = declaringModule(vnode.ctx, moduleIds)
		const slot = vnode.props?.diminaSlotBoundary === true
		const declared = ownerId && (slot || componentId || vnode.type?.__tagName || typeof vnode.type === 'string')
		const depth = ancestors.length
		if (declared && componentId !== pageId) {
			const props = vnode.props || {}
			let nodeId
			if (componentId) nodeId = `c:${componentId}`
			else if (component) nodeId = `v:${component.uid}`
			else {
				const identity = vnode.el || vnode
				let id = nativeIds.get(identity)
				if (!id) { id = `n:${++nextNativeId}`; nativeIds.set(identity, id) }
				nodeId = id
			}
			let parentIndex = depth - 1
			while (parentIndex >= 0 && ancestors[parentIndex].scopeId !== ownerId) parentIndex--
			const record = {
				nodeId,
				parentId: ancestors[parentIndex]?.nodeId || `s:${ownerId}`,
				composedParentId: ancestors[depth - 1].nodeId,
				scopeId: ownerId,
				componentId: componentId || undefined,
				virtual: slot || undefined,
				slotOrder: props['dimina-slot-order'] === undefined ? undefined : Number(props['dimina-slot-order']),
				id: props.id || '',
				class: normalizeClass(props.class),
				tag: vnode.type?.__tagName || (typeof vnode.type === 'string' ? vnode.type : ''),
				props,
				properties: component?.props,
				roots: collectRoots(vnode),
			}
			if (record.tag === 'web-view') {
				const root = record.roots.find(element => element.nodeType === 1)
				if (root?.hasAttribute('data-dimina-native-id')) {
					record.nativeId = root.getAttribute('data-dimina-native-id')
					const mount = root[WEB_VIEW_NATIVE_MOUNT_PROP]
					record.nativeMountToken = mount?.token
					record.nativeMountStartedAt = mount?.startedAt
				}
			}
			records.push(record)
			ancestors.push(record)
			if (componentId) {
				// Mark both physical and slotted ancestors, once per commit.
				for (let i = depth; i >= 0 && !ancestors[i].onEventPath; i--) {
					if (!ancestors[i].shadow) ancestors[i].onEventPath = true
				}
				record.shadowRootId = `s:${componentId}`
				const shadow = { nodeId: record.shadowRootId, scopeId: componentId, shadow: true, hostId: nodeId }
				records.push(shadow)
				ancestors.push(shadow)
			}
		}
		if (component) walk(component.subTree)
		else if (vnode.suspense) walk(vnode.suspense.activeBranch)
		else if (Array.isArray(vnode.children)) for (const child of vnode.children) walk(child)
		ancestors.length = depth
	}
	walk(page?.subTree)
	const { byId, update } = diffRecords(records, previous)
	// Most commits have no DOM query or native event. Build the Render-only
	// lookup indexes on first use, even when Service received no changes.
	let tree, elements
	const snapshot = {
		records, byId,
		get tree() {
			if (!tree) {
				for (const record of records) {
					if (!record.shadow && !record.dataset) Object.assign(record, readAttributes(record.props))
				}
				tree = new WxmlTree(records)
			}
			return tree
		},
		get elements() {
			if (!elements) {
				elements = new WeakMap()
				for (const record of records) {
					for (const element of record.roots || []) {
						const matches = elements.get(element) || []
						matches.push(record)
						elements.set(element, matches)
					}
				}
			}
			return elements
		},
	}
	return { snapshot, update }
}

export function findRenderedNode(snapshot, element, scopeId) {
	for (let current = element; current; current = current.parentElement) {
		const nodes = snapshot.elements.get(current)
		if (nodes?.length) {
			const node = scopeId ? [...nodes].reverse().find(node => node.scopeId === scopeId) : nodes[nodes.length - 1]
			if (node) return node
		}
	}
}
