export const WEB_LOCATION_APIS = [
	'getLocation', 'startLocationUpdate', 'stopLocationUpdate',
	'onLocationChange', 'offLocationChange', 'onLocationChangeError', 'offLocationChangeError',
]

export interface WebLocationOptions {
	type?: string
	altitude?: boolean
	isHighAccuracy?: boolean
	highAccuracyExpireTime?: number
}

type LocationResult = Record<string, number>
type LocationFailure = { errMsg: string, errCode?: number }
type LocationCompletion = (error?: LocationFailure, result?: LocationResult) => void
type Watch = { geo: Geolocation, id?: number }
const BACKGROUND = 'app is in background'

export function getBrowserGeolocation(): Geolocation | undefined {
	if (globalThis.isSecureContext === false) return undefined
	return globalThis.navigator?.geolocation
}

function positionResult({ coords }: GeolocationPosition, includeAltitude = false): LocationResult {
	return {
		latitude: coords.latitude,
		longitude: coords.longitude,
		speed: coords.speed ?? -1,
		accuracy: coords.accuracy,
		horizontalAccuracy: coords.accuracy,
		verticalAccuracy: coords.altitudeAccuracy ?? -1,
		...(includeAltitude && coords.altitude !== null ? { altitude: coords.altitude } : {}),
	}
}

function positionOptions({ isHighAccuracy, highAccuracyExpireTime }: WebLocationOptions): PositionOptions {
	const timeout = typeof highAccuracyExpireTime === 'number' && Number.isFinite(highAccuracyExpireTime)
		? Math.max(3000, highAccuracyExpireTime)
		: 10_000
	return { enableHighAccuracy: isHighAccuracy === true, timeout, maximumAge: 0 }
}

function failure(name: string, cause: unknown): LocationFailure {
	const message = typeof cause === 'object' && cause && 'message' in cause ? cause.message : cause
	const code = typeof cause === 'object' && cause && 'code' in cause ? cause.code : undefined
	return {
		errMsg: `${name}:fail ${message || 'location unavailable'}`,
		...(typeof code === 'number' ? { errCode: code } : {}),
	}
}

export class WebLocation {
	private disposed = false
	private presented = false
	private watch?: Watch
	private options?: WebLocationOptions
	private pending: LocationCompletion[] = []
	private readonly pendingGets = new Set<LocationCompletion>()
	private changeId?: unknown
	private errorId?: unknown

	constructor(
		private document: Document,
		private dispatch: (id: unknown, data: LocationResult | LocationFailure) => void,
		private geolocation: () => Geolocation | undefined = getBrowserGeolocation,
	) {}

	private syncWatch = () => {
		if (!this.options || !this.presented || this.document.hidden || this.disposed) {
			this.clearWatch()
			return
		}
		if (this.watch) return
		const geo = this.geolocation()
		if (!geo) {
			this.watchError('geolocation is unavailable')
			return
		}
		const watch: Watch = { geo }
		this.watch = watch
		try {
			watch.id = geo.watchPosition(position => {
				if (watch !== this.watch) return
				this.completeStart()
				if (this.changeId) this.dispatch(this.changeId, positionResult(position))
			}, error => {
				if (watch === this.watch) this.watchError(error)
			}, positionOptions(this.options))
			if (watch !== this.watch) geo.clearWatch(watch.id)
		}
		catch (error) {
			this.clearWatch()
			this.watchError(error)
		}
	}

	get(options: WebLocationOptions, complete: LocationCompletion): void {
		if (!this.presented || this.document.hidden || this.disposed) {
			return complete(failure('getLocation', BACKGROUND))
		}
		const error = this.availabilityError(options)
		if (error) return complete(failure('getLocation', error))
		const settle: LocationCompletion = (...args) => {
			if (!this.pendingGets.delete(settle)) return
			if (this.pendingGets.size === 0) {
				this.document.removeEventListener('visibilitychange', this.onGetVisibilityChange)
			}
			if (this.document.hidden) return complete(failure('getLocation', BACKGROUND))
			complete(...args)
		}
		this.pendingGets.add(settle)
		if (this.pendingGets.size === 1) {
			this.document.addEventListener('visibilitychange', this.onGetVisibilityChange)
		}
		try {
			this.geolocation()!.getCurrentPosition(position => {
				settle(undefined, positionResult(position, options.altitude === true))
			}, error => {
				settle(failure('getLocation', error))
			}, positionOptions(options))
		}
		catch (error) {
			settle(failure('getLocation', error))
		}
	}

	start(options: WebLocationOptions, complete: LocationCompletion): void {
		const error = this.availabilityError(options)
		if (error) return complete(failure('startLocationUpdate', error))
		if (this.options && this.pending.length === 0) return complete()
		this.pending.push(complete)
		this.options ??= options
		this.document.addEventListener('visibilitychange', this.syncWatch)
		this.syncWatch()
	}

	stop(): void {
		this.options = undefined
		this.document.removeEventListener('visibilitychange', this.syncWatch)
		this.clearWatch()
		this.completeStart(failure('startLocationUpdate', 'cancel'))
	}

	setPresented(presented: boolean): void {
		this.presented = presented
		if (!presented) this.cancelPendingGets()
		this.syncWatch()
	}

	private onGetVisibilityChange = () => {
		if (this.document.hidden) this.cancelPendingGets()
	}

	private cancelPendingGets(): void {
		for (const settle of [...this.pendingGets]) settle(failure('getLocation', BACKGROUND))
	}

	listen(error: boolean, id: unknown): void {
		if (error) this.errorId = id
		else this.changeId = id
	}

	unlisten(error: boolean, id: unknown): void {
		if (error && (id === undefined || id === this.errorId)) this.errorId = undefined
		if (!error && (id === undefined || id === this.changeId)) this.changeId = undefined
	}

	destroy(): void {
		this.disposed = true
		this.document.removeEventListener('visibilitychange', this.onGetVisibilityChange)
		this.pendingGets.clear()
		this.pending = []
		this.stop()
		this.changeId = undefined
		this.errorId = undefined
	}

	private availabilityError(options: WebLocationOptions): string | undefined {
		if (!this.geolocation()) return 'geolocation is unavailable'
		if (options.type !== undefined && options.type !== 'wgs84') return 'only wgs84 coordinates are available from browser geolocation'
	}

	private completeStart(error?: LocationFailure): void {
		for (const complete of this.pending.splice(0)) complete(error)
	}

	private watchError(cause: unknown): void {
		const startError = failure('startLocationUpdate', cause)
		if (this.pending.length || startError.errCode === 1) {
			this.completeStart(startError)
			this.stop()
		}
		if (this.errorId) {
			const event = failure('onLocationChangeError', cause)
			this.dispatch(this.errorId, { ...event, errCode: event.errCode ?? 2 })
		}
	}

	private clearWatch(): void {
		const watch = this.watch
		this.watch = undefined
		if (watch?.id !== undefined) watch.geo.clearWatch(watch.id)
	}
}
