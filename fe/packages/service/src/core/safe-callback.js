import { isFunction } from '@dimina/common'
import { reportAppError } from './app-events'
import hostEnv from './host-env'

const reportingErrors = new WeakSet()

// Only callbacks invoked for a page or component own page-scoped subscriptions.
// App callbacks can run while the first page is loading or another page is visible.
export let callbackBridgeId

function reportCallbackError(ctx, error, label) {
	if (ctx && (typeof ctx === 'object' || typeof ctx === 'function') && !reportingErrors.has(ctx)) {
		reportingErrors.add(ctx)
		try {
			if (isFunction(ctx.componentError)) {
				ctx.componentError(error)
			}
		}
		catch (errorHandlerError) {
			console.error('[service] error lifetime error:', errorHandlerError)
		}
		finally {
			reportingErrors.delete(ctx)
		}
	}

	reportAppError(error)
	console.error(`[service] ${label} error:`, error)
}

/**
 * Invoke a user callback synchronously while isolating its exception.
 *
 * This intentionally does not await callback return values. exparser/glass-easel
 * lifecycle and observer dispatch stays in the current call stack, while an
 * exception from one callback must not prevent the remaining callbacks or tree
 * traversal from running.
 */
export function invokeSafely(ctx, callback, args = [], label = 'callback', reportToComponent = true) {
	if (!isFunction(callback)) {
		return undefined
	}

	const previous = callbackBridgeId
	try {
		callbackBridgeId = ctx?.bridgeId
		return hostEnv.withPage(callbackBridgeId, () => callback.apply(ctx, args))
	}
	catch (error) {
		if (reportToComponent) {
			reportCallbackError(ctx, error, label)
		}
		else {
			reportAppError(error)
			console.error(`[service] ${label} error:`, error)
		}
		return undefined
	}
	finally {
		callbackBridgeId = previous
	}
}

export function invokeSafelyAll(ctx, callbacks, args = [], label = 'callback', reportToComponent = true) {
	for (const callback of callbacks || []) {
		invokeSafely(ctx, callback, args, label, reportToComponent)
	}
}
