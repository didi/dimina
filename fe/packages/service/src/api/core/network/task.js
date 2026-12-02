import { callback } from '@dimina/common'
import { invokeAPI } from '@/api/common'
import { invokeSafely } from '@/core/safe-callback'
import { ARRAY_BUFFER_BASE64_KEY, base64ToArrayBuffer, createSocketId, toArrayBuffer } from './socket/shared'

const states = new WeakMap()

function taskState(task) {
	const state = states.get(task)
	if (!state) throw new TypeError('Illegal invocation')
	return state
}

function addListener(task, event, listener) {
	const state = taskState(task)
	if (!state.settled && typeof listener === 'function') state.listeners[event].add(listener)
}

function removeListener(task, event, listener) {
	const { listeners } = taskState(task)
	if (typeof listener === 'function') listeners[event].delete(listener)
	else listeners[event].clear()
}

class NetworkTask {
	abort() { taskState(this).abort() }
	onHeadersReceived(listener) { addListener(this, 'headers', listener) }
	offHeadersReceived(listener) { removeListener(this, 'headers', listener) }
}

class RequestTask extends NetworkTask {
	onChunkReceived(listener) { addListener(this, 'chunk', listener) }
	offChunkReceived(listener) { removeListener(this, 'chunk', listener) }
}

class DownloadTask extends NetworkTask {
	onProgressUpdate(listener) { addListener(this, 'progress', listener) }
	offProgressUpdate(listener) { removeListener(this, 'progress', listener) }
}

function eventPayload(event) {
	const { type, ...payload } = event
	if (type !== 'chunk') return payload
	const encoded = payload.data?.[ARRAY_BUFFER_BASE64_KEY]
	const data = typeof encoded === 'string' ? base64ToArrayBuffer(encoded) : toArrayBuffer(payload.data)
	return data ? { ...payload, data } : undefined
}

export function startNetworkTask(name, options = {}, decodeResponse) {
	const task = name === 'request' ? new RequestTask() : new DownloadTask()
	const id = createSocketId(name)
	const callbackIds = []
	const { success, fail, complete, enableChunked } = options ?? {}
	const outcomes = { success, fail }
	const state = {
		settled: false,
		listeners: { headers: new Set(), chunk: new Set(), progress: new Set() },
		abort,
	}
	states.set(task, state)

	function dispose() {
		if (state.settled) return false
		state.settled = true
		for (const id of callbackIds) callback.remove(id)
		for (const listeners of Object.values(state.listeners)) listeners.clear()
		return true
	}

	function notify(outcome, result) {
		if (outcome) invokeSafely(undefined, outcomes[outcome], [result], `${name} ${outcome} callback`, false)
		invokeSafely(undefined, complete, [result], `${name} complete callback`, false)
	}

	function settle(outcome, result) {
		if (!dispose()) return
		const payload = outcome !== 'fail' && decodeResponse ? decodeResponse(result) : result
		notify(outcome, payload)
	}

	function abort() {
		if (!dispose()) return
		try {
			invokeAPI('abortNetworkTask', { __diminaTaskId: id }, 'container', false)
		}
		catch {
			// Legacy hosts may not expose transport cancellation.
		}
		const result = { errMsg: `${name}:fail abort` }
		Promise.resolve().then(() => notify('fail', result))
	}

	function track(channel, handler, keep = false) {
		const callbackId = callback.store(handler, keep, `${id}_${channel}`)
		callbackIds.push(callbackId)
		return callbackId
	}

	try {
		const legacyTask = invokeAPI(name, {
			...options,
			__diminaTaskId: id,
			__diminaTaskEvent: track('event', (event) => {
				if (state.settled || (event?.type === 'chunk' && enableChunked !== true)) return
				const listeners = state.listeners[event?.type]
				if (!(listeners instanceof Set) || !listeners.size) return
				const payload = eventPayload(event)
				if (!payload) return
				for (const listener of [...listeners]) {
					if (state.settled) break
					invokeSafely(undefined, listener, [payload], `${name} ${event.type} callback`, false)
				}
			}, true),
			success: track('success', result => settle('success', result)),
			fail: track('fail', result => settle('fail', result)),
			// Let a host that reports complete first deliver the matching outcome in the same turn.
			complete: track('complete', result => { Promise.resolve().then(() => settle(undefined, result)) }),
		})
		return typeof legacyTask?.abort === 'function' ? legacyTask : task
	}
	catch (error) {
		dispose()
		throw error
	}
}
