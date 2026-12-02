import { resolveMapProvider, validateMapAdapter } from './providers/registry'
import { displayPolylines, groundOverlayId, updatePolylineErasures, validateMapCommand } from './map-command'

// One session per component. Teardown settles in-flight calls even if a host provider never resolves.
export function createMapSession({ element, props, emit, bridgeId, config = globalThis.__DIMINA_MAP_CONFIG__ }) {
	const controller = new AbortController()
	let adapter
	let destroyed = false
	let currentProps = props
	let erasures = new Map()
	const close = () => {
		if (destroyed) return
		destroyed = true
		controller.abort()
		adapter?.destroy?.()
	}
	const timeout = Number.isFinite(config?.timeout) && config.timeout > 0 ? config.timeout : 15000
	const bounded = (work, timeoutMs = timeout) => {
		let timer
		let abort
		const disposed = new Promise((_, reject) => {
			abort = () => reject(new Error('map destroyed'))
			if (destroyed) abort()
			else controller.signal.addEventListener('abort', abort, { once: true })
		})
		const pending = [work, disposed]
		if (timeoutMs !== null) {
			pending.push(new Promise((_, reject) => {
				timer = setTimeout(() => {
					const error = new Error('map operation timed out')
					error.code = 'MAP_TIMEOUT'
					reject(error)
				}, timeoutMs)
			}))
		}
		return Promise.race(pending).finally(() => {
			clearTimeout(timer)
			controller.signal.removeEventListener('abort', abort)
		})
	}
	const safeEmit = (type, detail) => { if (!destroyed) emit(type, detail) }
	const initialize = async () => {
		if (!config) throw new Error('map provider is not configured')
		if (typeof config.authorize !== 'function' || await config.authorize() !== true) {
			throw new Error('map privacy authorization denied')
		}
		if (destroyed) throw new Error('map destroyed')
		const provider = resolveMapProvider(config)
		const instance = await provider.create({
			element, props, bridgeId, emit: safeEmit, options: provider.options,
			getLocation: config.getLocation?.bind(config), signal: controller.signal,
		})
		if (destroyed) {
			instance?.destroy?.()
			throw new Error('map destroyed')
		}
		adapter = instance
		return validateMapAdapter(adapter)
	}
	const ready = bounded(initialize())
	// Report initial failure even when the page does not call MapContext.
	ready.catch((error) => {
		safeEmit('error', { errMsg: `map:fail ${error.message}` })
		close()
	})
	let queue = ready
	const enqueue = (operation, { waitForResult = true, timeoutMs = timeout } = {}) => {
		let work
		const started = queue.then(() => {
			if (destroyed) throw new Error('map destroyed')
			work = bounded(Promise.resolve().then(() => operation(adapter)), timeoutMs).catch((error) => {
				// A timed-out SDK call may still finish later. Abort its whole instance so it
				// cannot mutate the map after the mini-program has already received fail.
				if (error.code === 'MAP_TIMEOUT') {
					safeEmit('error', { errMsg: `map:fail ${error.message}` })
					close()
				}
				throw error
			})
			// Animations and the external app chooser preserve start ordering while
			// allowing later map operations to run before the result arrives.
			if (waitForResult) return work.then(() => {}, () => {})
		})
		queue = started.catch(() => ready)
		queue.catch(() => {})
		return started.then(() => work)
	}
	return {
		ready,
		update: next => enqueue(async (instance) => {
			const changed = erasures.size > 0 && JSON.stringify(next.polyline) !== JSON.stringify(currentProps.polyline)
			const retained = changed ? new Map() : erasures
			const result = await instance.update(displayPolylines(next, retained))
			currentProps = next
			erasures = retained
			return result
		}),
		invoke: (command, params = {}) => {
			try { validateMapCommand(command, params) } catch (error) { return Promise.reject(error) }
			if (command === 'eraseLines') {
				return enqueue(async (instance) => {
					const next = updatePolylineErasures(currentProps.polyline, erasures, params.lines)
					await instance.update(displayPolylines(currentProps, next))
					erasures = next
				})
			}
			if (command === 'removeGroundOverlay') {
				params = { ...params, id: groundOverlayId(params.id) }
			}
			else if (command === 'addGroundOverlay' || command === 'updateGroundOverlay') {
				const { visible = true, opacity = 1, zIndex = 1 } = params
				params = { ...params, id: groundOverlayId(params.id), visible, opacity, zIndex }
			}
			const invoke = instance => instance.invoke(command, params)
			if (command === 'openMapApp') {
				// A user can leave the chooser open. Map teardown still cancels the call.
				return enqueue(invoke, { waitForResult: false, timeoutMs: null })
			}
			if (command === 'translateMarker' || command === 'moveAlong') {
				return enqueue(invoke, { waitForResult: false, timeoutMs: timeout + (params.duration ?? 1000) * 2 })
			}
			return enqueue(invoke)
		},
		destroy: close,
	}
}
