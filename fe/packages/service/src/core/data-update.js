import { isPureDataField } from './pure-data'
import { cloneDeep, get, isFunction, isString } from '@dimina/common'
import { invokeSafely } from './safe-callback'

/**
 * Parse a mini-program setData path.
 *
 * Unlike lodash paths, brackets only accept array indexes. Dots and brackets
 * can be used as literal key characters when escaped with a backslash.
 */
export function parseDataPath(path) {
	if (typeof path !== 'string' || path.length === 0) {
		return null
	}

	const parts = []
	let token = ''
	let index = 0

	const pushToken = () => {
		if (token.length > 0) {
			parts.push(token)
			token = ''
		}
	}

	while (index < path.length) {
		const char = path[index]

		if (char === '\\') {
			const escaped = path[index + 1]
			if (escaped === '.' || escaped === '[' || escaped === ']' || escaped === '\\') {
				token += escaped
				index += 2
				continue
			}
			token += char
			index++
			continue
		}

		if (char === '.') {
			pushToken()
			index++
			continue
		}

		if (char === '[') {
			if (parts.length === 0 && token.length === 0) {
				return null
			}
			pushToken()
			const closingIndex = path.indexOf(']', index + 1)
			if (closingIndex === -1) {
				return null
			}
			const arrayIndex = path.slice(index + 1, closingIndex)
			if (!/^\d+$/.test(arrayIndex)) {
				return null
			}
			parts.push(Number(arrayIndex))
			index = closingIndex + 1
			continue
		}

		if (char === ']') {
			return null
		}

		token += char
		index++
	}

	pushToken()
	return parts.length > 0 ? parts : null
}

export function setDataPathValue(target, path, value) {
	let current = target
	for (let index = 0; index < path.length - 1; index++) {
		const key = path[index]
		const nextKey = path[index + 1]
		const hasOwnValue = Object.prototype.hasOwnProperty.call(current, key)
		const isDottedArrayIndex = Array.isArray(current[key]) && typeof nextKey === 'string' && /^(?:0|[1-9]\d*)$/.test(nextKey)
		if (typeof nextKey === 'number') {
			if (!hasOwnValue || !Array.isArray(current[key])) {
				current[key] = []
			}
		}
		else if (!isDottedArrayIndex && (!hasOwnValue || current[key] === null || typeof current[key] !== 'object' || Array.isArray(current[key]))) {
			current[key] = {}
		}
		current = current[key]
	}
	current[path[path.length - 1]] = value
}

function isPathPrefix(prefix, path) {
	return prefix.length <= path.length && prefix.every((part, index) => part === path[index])
}

function parseObserverExpression(expression) {
	const paths = expression.split(',').map(item => item.trim()).filter(Boolean)
	const parsedPaths = []

	for (const path of paths) {
		if (path === '**') {
			parsedPaths.push({ path: [], wildcard: true })
			continue
		}

		const wildcard = path.endsWith('.**')
		const parsed = parseDataPath(wildcard ? path.slice(0, -3) : path)
		if (parsed) {
			parsedPaths.push({ path: parsed, wildcard })
		}
	}

	return parsedPaths
}

function observerPathMatches(observerPath, changedPath) {
	if (observerPath.wildcard && observerPath.path.length === 0) {
		return true
	}
	if (observerPath.wildcard) {
		return isPathPrefix(observerPath.path, changedPath) || isPathPrefix(changedPath, observerPath.path)
	}
	// exparser only treats an exact observer as affected when its own path (or
	// one of its ancestors) is assigned. Descendant assignments require `.**`.
	return isPathPrefix(changedPath, observerPath.path)
}

function getObserverDescriptors(info) {
	const descriptors = []

	if (Array.isArray(info.behaviorObserverList) && info.behaviorObserverList.length > 0) {
		for (const { key, observer } of info.behaviorObserverList) {
			descriptors.push({ expression: key, observer })
		}
	}
	else {
		for (const [expression, observers] of Object.entries(info.behaviorObservers || {})) {
			for (const observer of observers || []) {
				descriptors.push({ expression, observer })
			}
		}
	}

	for (const [expression, observer] of Object.entries(info.observers || {})) {
		descriptors.push({ expression, observer })
	}

	return descriptors.map(descriptor => ({
		...descriptor,
		paths: parseObserverExpression(descriptor.expression),
	}))
}

function invokeDataObserver(ctx, descriptor, data) {
	const args = descriptor.paths.map(({ path }) => path.length === 0 ? data : get(data, path))
	invokeSafely(ctx, descriptor.observer, args, 'data observer')
}

/** Invoke matching data observers once, in their registration order. */
export function invokeDataObservers(ctx, changedPaths, data = ctx.data, info = ctx.__info__ || {}) {
	for (const descriptor of getObserverDescriptors(info)) {
		if (!isFunction(descriptor.observer)) {
			continue
		}
		if (!descriptor.paths.some(path => changedPaths.some(changedPath => observerPathMatches(path, changedPath)))) {
			continue
		}

		invokeDataObserver(ctx, descriptor, data)
	}
}

function makeChangedData(ctx, changes) {
	const changedData = {}
	for (const change of changes) {
		changedData[change.key] = get(ctx.data, change.path)
	}
	return changedData
}

function collectPropertyChanges(ctx, changes) {
	const properties = ctx.__info__?.properties || {}
	return changes.flatMap(change => {
		const propertyName = change.path[0]
		if (typeof propertyName !== 'string' || !Object.prototype.hasOwnProperty.call(properties, propertyName)) {
			return []
		}
		return [{
			propertyName,
			oldValue: change.path.length === 1 ? change.oldValue : undefined,
			path: change.path,
			value: change.value,
		}]
	})
}

function applyDataChange(ctx, transaction, key, path, inputValue) {
	let value = cloneDeep(inputValue)
	if (path.length === 1 && ctx.__propertySchemas__?.[path[0]] && isFunction(ctx.normalizePropertyValues)) {
		value = ctx.normalizePropertyValues({ [path[0]]: value })[path[0]]
	}
	const oldValue = path.length === 1 ? ctx.data[path[0]] : undefined
	setDataPathValue(ctx.data, path, value)
	transaction.changes.push({ key, path, oldValue, value })
	for (const descriptor of transaction.observers) {
		if (isFunction(descriptor.observer) && descriptor.paths.some(observerPath => observerPathMatches(observerPath, path))) {
			transaction.pendingObservers.add(descriptor)
		}
	}
}

/**
 * Apply one setData transaction. setData calls made by a data observer join the
 * same transaction. Pending observers consume the latest data once; observers
 * already visited are scheduled again when a nested update affects them.
 */
export function applyDataUpdates(ctx, data, callback) {
	if (!data || typeof data !== 'object' || Array.isArray(data)) {
		console.warn('[service] setData data must be an object')
		return null
	}

	const outermost = !ctx.__dataUpdateTransaction__
	const transaction = ctx.__dataUpdateTransaction__ || {
		changes: [],
		observers: getObserverDescriptors(ctx.__info__ || {}),
		pendingObservers: new Set(),
		callbacks: [],
	}
	ctx.__dataUpdateTransaction__ = transaction

	if (isFunction(callback)) {
		transaction.callbacks.push(callback)
	}

	const replacements = ctx.__pendingDataReplacements__
	if (replacements) {
		delete ctx.__pendingDataReplacements__
		for (const { key, path, value } of replacements) applyDataChange(ctx, transaction, key, path, value)
	}

	for (const key of Object.keys(data)) {
		const path = parseDataPath(key)
		if (!path) {
			console.warn(`[service] invalid setData path: ${key}`)
			continue
		}
		if (data[key] === undefined) {
			console.warn(`Setting data field "${key}" to undefined is invalid.`)
			continue
		}

		applyDataChange(ctx, transaction, key, path, data[key])
	}

	if (!outermost) {
		return null
	}

	try {
		const MAX_OBSERVER_ITERATIONS = 100
		let iterations = 0
		while (transaction.pendingObservers.size > 0) {
			if (++iterations > MAX_OBSERVER_ITERATIONS) {
				console.error('[service] Maximum observer recursion depth exceeded')
				transaction.pendingObservers.clear()
				break
			}
			for (const descriptor of transaction.observers) {
				if (transaction.pendingObservers.delete(descriptor)) {
					invokeDataObserver(ctx, descriptor, ctx.data)
				}
			}
		}
	}
	finally {
		delete ctx.__dataUpdateTransaction__
	}

	const propertyChanges = collectPropertyChanges(ctx, transaction.changes)
	const renderChanges = transaction.changes.filter(change => !isPureDataField(ctx.__info__?.options?.pureDataPattern, change.path[0]))
	const hasRenderWork = !(transaction.changes.length && !renderChanges.length && !transaction.callbacks.length)
	if (!hasRenderWork && !propertyChanges.length) return null

	return {
		callbacks: transaction.callbacks,
		changedData: makeChangedData(ctx, renderChanges),
		changes: renderChanges.map(change => ({
			path: change.path,
			value: change.value,
		})),
		hasRenderWork,
		propertyChanges,
	}
}

export function invokePropertyChanges(ctx, propertyChanges) {
	const properties = ctx.__info__?.properties || {}

	for (const change of propertyChanges) {
		const definition = properties[change.propertyName]
		const observer = definition?.observer
		const path = change.path
		const value = Object.prototype.hasOwnProperty.call(change, 'value')
			? change.value
			: (path.length === 1 ? ctx.data[change.propertyName] : get(ctx.data, path))
		if (path.length === 1 && value === change.oldValue && !definition?.observeAssignments) {
			continue
		}

		if (isString(observer)) {
			invokeSafely(ctx, ctx[observer], [value, change.oldValue, path], 'property observer')
		}
		else if (isFunction(observer)) {
			invokeSafely(ctx, observer, [value, change.oldValue, path], 'property observer')
		}
	}
}
