import { deepEqual, isFunction } from './utils'

const JSModules = Object.create(null)
const pendingUpdates = new Set()
const MODULES_STATUS_UNLOAD = 1
const MODULES_STATUS_LOADED = 2

// Each factory owns its registrations and the failures of its direct children.
// A sibling can throw the same value as a previously handled dependency.
let currentFrame
function withModuleErrorHandler(load, onError) {
	const previous = currentFrame
	currentFrame = {}
	try {
		return load()
	}
	catch (error) {
		onError(error, currentFrame.failures?.get(error))
		throw error
	}
	finally {
		currentFrame = previous
	}
}

function onModuleRollback(callback) {
	if (currentFrame) (currentFrame.rollbacks ??= []).push(callback)
}

function getCurrentModuleInfo(readLegacyInfo) {
	if (!currentFrame?.mod || currentFrame.info) return currentFrame?.info
	// Legacy entries write their own ID before requiring a registration
	// helper. Match an active ancestor, never a previously loaded sibling.
	const legacy = readLegacyInfo?.()
	for (let frame = currentFrame; frame?.mod; frame = frame.parent) {
		if (frame.info) return frame.info
		if (frame.id === legacy?.path) {
			frame.info = legacy
			return legacy
		}
	}
}

function resetModule(mod) {
	mod.status = MODULES_STATUS_UNLOAD
	mod.exports = undefined
	// A cached side-effect helper would skip Page/Component on the next
	// attempt. Independent entries keep their exports and registrations.
	for (const helper of mod.registrationHelpers ?? []) {
		helper.importResult = undefined
		resetModule(helper)
	}
	mod.registrationHelpers = undefined
}

function modDefine(id, factory, meta) {
	const previous = JSModules[id]
	const info = meta && { ...meta, path: id }
	// A JSON-only edit can change registration without changing the factory.
	if (previous?.factory && previous.factory.toString() === factory?.toString()
		&& (previous.info === info || deepEqual(previous.info, info))) {
		return
	}
	if (previous?.registrationHelpers) resetModule(previous)
	if (previous && info) pendingUpdates.add(id)
	else pendingUpdates.delete(id)
	JSModules[id] = { factory, info, status: MODULES_STATUS_UNLOAD, exports: undefined }
}

function hasModule(id) {
	return Object.prototype.hasOwnProperty.call(JSModules, id)
}

function getModuleInfo(id) {
	return JSModules[id]?.info
}

function hasModuleUpdate(id) {
	return id === undefined ? pendingUpdates.size > 0 : pendingUpdates.has(id)
}

function evaluateModule(id) {
	const mod = JSModules[id]
	if (!mod) {
		throw new Error(`module ${id} not found`)
	}
	if (mod.status === MODULES_STATUS_UNLOAD) {
		// An explicit require can retry a failed update. Cached consumers
		// keep the last good registration until the next definition.
		pendingUpdates.delete(id)
		const module = { exports: {} }
		// Circular requires must see the initial exports object before the factory runs.
		mod.exports = module.exports
		mod.status = MODULES_STATUS_LOADED
		const parent = currentFrame
		const frame = { id, mod, parent, info: mod.info }
		currentFrame = frame
		try {
			const factory = mod.factory
			const result = factory?.(modRequire, module, module.exports)
			mod.exports = module.exports === undefined ? result : module.exports
			// A helper can fail on its own or succeed before its caller fails.
			// Propagate its undo actions only as far as the owning entry.
			if (!frame.info && frame.rollbacks && parent?.mod) {
				(parent.rollbacks ??= []).push(...frame.rollbacks)
				parent.mod.registrationHelpers ??= []
				parent.mod.registrationHelpers.push(mod)
			}
		}
		catch (error) {
			resetModule(mod)
			if (parent) {
				const source = frame.failures?.get(error) ?? id
				parent.failures ??= new Map()
				parent.failures.set(error, source)
			}
			for (const rollback of frame.rollbacks ?? []) rollback()
			throw error
		}
		finally {
			currentFrame = parent
		}
	}
	return mod.exports
}

function modRequire(id, callback, errorCallback) {
	if (typeof id !== 'string') {
		throw new TypeError('require args must be a string')
	}
	if (isFunction(callback)) {
		// Callback require is asynchronous even when the module is cached.
		setTimeout(() => {
			try {
				callback(evaluateModule(id))
			}
			catch (error) {
				if (isFunction(errorCallback)) {
					errorCallback({ mod: id, errMsg: error?.message || 'async require: fail' })
				}
			}
		}, 0)
		return
	}
	return evaluateModule(id)
}

modRequire.async = id => new Promise((resolve, reject) => {
	modRequire(id, resolve, reject)
})

function createModuleNamespace(exports) {
	const namespace = Object.create(null)
	const isEsm = exports?.__esModule === true
	const names = exports !== null && (typeof exports === 'object' || typeof exports === 'function')
		? new Set(Object.keys(exports))
		: new Set()
	names.delete('__esModule')
	if (!isEsm) names.add('default')
	for (const name of [...names].sort()) {
		if (!isEsm && name === 'default') {
			Object.defineProperty(namespace, name, { enumerable: true, value: exports })
		}
		else {
			Object.defineProperty(namespace, name, { enumerable: true, get: () => exports[name] })
		}
	}
	Object.defineProperty(namespace, Symbol.toStringTag, { value: 'Module' })
	return Object.freeze(namespace)
}

function importModule(id) {
	return Promise.resolve().then(() => {
		const mod = JSModules[id]
		if (!mod) throw new Error(`module ${id} not found`)
		// Cache import results with the factory. A new definition starts a new import,
		// while a failed import leaves the retry behavior of existing require calls intact.
		if (!mod.importResult) {
			try {
				mod.importResult = { namespace: createModuleNamespace(evaluateModule(id)) }
			}
			catch (error) {
				mod.importResult = { error }
			}
		}
		if ('error' in mod.importResult) throw mod.importResult.error
		return mod.importResult.namespace
	})
}

modRequire.import = importModule

export { getCurrentModuleInfo, getModuleInfo, hasModule, hasModuleUpdate, modDefine, modRequire, onModuleRollback, withModuleErrorHandler }
