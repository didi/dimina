import { callback as callbackRegistry, deepEqual, isFunction, mayContainDataFunctionReferences } from '@dimina/common'
import { parseDataPath } from './data-update'
import { encodeDataFunctions } from './data-function'
import message from './message'
import { isPureDataField } from './pure-data'
import { invokeSafely } from './safe-callback'

const queues = new Map()

function getQueue(bridgeId) {
	if (!queues.has(bridgeId)) {
		queues.set(bridgeId, {
			depth: 0,
			scheduled: false,
			updates: [],
			byModuleId: new Map(),
			pendingProps: new WeakMap(),
			deferredProps: [],
			callbackIds: [],
			hasDataFunctions: false,
		})
	}

	return queues.get(bridgeId)
}

// Don't let a synchronous write overtake an earlier Render assignment.
// Only overlapping properties of this child need to wait for its acknowledgment.
export function deferChildProperties(bridgeId, child, names, values, needsRender) {
	const queue = getQueue(bridgeId)
	let pending = queue.pendingProps.get(child)
	if (!needsRender && !names.some(name => pending?.has(name))) return false
	if (!pending) {
		pending = new Map()
		queue.pendingProps.set(child, pending)
	}
	for (const name of names) {
		const filtered = child.hasPropertyFilter?.(name) && !isPureDataField(child.__info__.options?.pureDataPattern, name)
		const entry = { child, name, filtered, value: filtered ? values[name] : undefined }
		pending.set(name, entry)
		queue.deferredProps.push(entry)
	}
	return true
}

// Render sends its property events before acknowledging the batch. An older
// acknowledgment must never release or overwrite a more recent assignment.
function afterPropertyUpdates(bridgeId, queue) {
	const { deferredProps, pendingProps, callbackIds } = queue
	if (!deferredProps.length) return callbackIds
	return [callbackRegistry.store(() => {
		let changed = false
		for (const entry of deferredProps) {
			const { child, name, filtered, value } = entry
			const pending = pendingProps.get(child)
			if (pending.get(name) !== entry) continue
			pending.delete(name)
			// Only Service can apply filters. Commit transformed values before
			// releasing the original setData callbacks.
			if (!filtered || child.__componentDetached__ || deepEqual(value, child.data[name])) continue
			enqueueUpdate(bridgeId, child.__id__, { [name]: child.data[name] })
			changed = true
		}
		if (changed) getQueue(bridgeId).callbackIds.push(...callbackIds)
		else callbackIds.forEach(id => callbackRegistry.invoke(id))
	})]
}

export function createUpdateCallback(ctx, callbacks) {
	const callbackList = (Array.isArray(callbacks) ? callbacks : [callbacks]).filter(isFunction)
	if (callbackList.length === 0) {
		return undefined
	}

	return callbackRegistry.store(() => {
		callbackList.forEach(cb => invokeSafely(ctx, cb, [], 'setData callback'))
	})
}

export function beginUpdateBatch(bridgeId) {
	const queue = getQueue(bridgeId)
	queue.depth++
}

export function endUpdateBatch(bridgeId) {
	const queue = getQueue(bridgeId)
	if (queue.depth > 0) {
		queue.depth--
	}
	if (queue.depth === 0) {
		flushUpdates(bridgeId)
	}
}

function snapshotUpdate(data, changes = []) {
	const normalizedChanges = changes.length > 0
		? changes
		: Object.entries(data).flatMap(([key, value]) => {
			const path = parseDataPath(key)
			return path ? [{ path, value }] : []
		})
	const json = JSON.stringify(encodeDataFunctions(normalizedChanges))
	const ordered = JSON.parse(json).filter(change => Object.hasOwn(change, 'value'))
	// Render applies only the ordered changes when they are present.
	if (ordered.length) return [{ changes: ordered }, mayContainDataFunctionReferences(json)]

	const fallback = JSON.stringify(encodeDataFunctions(data ?? {}))
	return [{ data: JSON.parse(fallback) || {}, changes: [] }, mayContainDataFunctionReferences(fallback)]
}

export function enqueueUpdate(bridgeId, moduleId, data, callbackId, changes = [], syncedChildren) {
	const queue = getQueue(bridgeId)
	const update = queue.byModuleId.get(moduleId)
	const [snapshot, hasDataFunctions] = snapshotUpdate(data, changes)
	queue.hasDataFunctions ||= hasDataFunctions
	if (syncedChildren && snapshot.changes.length) {
		const start = update?.changes.length || 0
		// Ranges keep separate setData calls distinct after the per-module queue is merged.
		const assignment = [start, start + snapshot.changes.length]
		if (syncedChildren.length) {
			assignment.push(Object.fromEntries(syncedChildren.map(({ child, data }) => [child.__id__, Object.keys(data)])))
		}
		snapshot.propertyAssignments = [assignment]
	}

	if (update) {
		update.changes.push(...snapshot.changes)
		if (update.changes.length) delete update.data
		else Object.assign(update.data, snapshot.data)
		if (snapshot.propertyAssignments) {
			update.propertyAssignments ||= []
			update.propertyAssignments.push(...snapshot.propertyAssignments)
		}
	}
	else {
		const nextUpdate = { moduleId, ...snapshot }
		queue.byModuleId.set(moduleId, nextUpdate)
		queue.updates.push(nextUpdate)
	}

	if (callbackId) {
		queue.callbackIds.push(callbackId)
	}

	if (queue.depth === 0 && !queue.scheduled) {
		queue.scheduled = true
		Promise.resolve().then(() => {
			queue.scheduled = false
			if (queue.depth === 0) {
				flushUpdates(bridgeId)
			}
		})
	}
}

export function flushUpdates(bridgeId) {
	const queue = queues.get(bridgeId)
	if (!queue || queue.updates.length === 0) {
		return
	}

	const { updates, hasDataFunctions } = queue
	const callbackIds = afterPropertyUpdates(bridgeId, queue)
	queue.updates = []
	queue.byModuleId = new Map()
	queue.deferredProps = []
	queue.callbackIds = []
	queue.hasDataFunctions = false
	queue.scheduled = false

	message.send({
		type: 'ub',
		target: 'render',
		body: {
			bridgeId,
			updates,
			callbackIds,
			hasDataFunctions,
		},
	}, true)
}

export function resetUpdateQueues() {
	queues.clear()
}
