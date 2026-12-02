/** @vitest-environment jsdom */
import { expect, it, vi } from 'vitest'
import { WebLocation } from '../src/core/webLocation.js'

function fixture() {
	const watches: Array<{ success: PositionCallback, fail?: PositionErrorCallback | null }> = []
	const geolocation: Geolocation = {
		watchPosition: vi.fn((success, fail) => watches.push({ success, fail }) - 1),
		clearWatch: vi.fn(),
		getCurrentPosition: vi.fn((success) => success(position)),
	}
	const position = { coords: { latitude: 0, longitude: 0, accuracy: 15, altitude: null, altitudeAccuracy: null, heading: null, speed: null }, timestamp: 0 } as GeolocationPosition
	const dispatch = vi.fn()
	const visibility = Object.assign(new EventTarget(), { hidden: false })
	const location = new WebLocation(visibility as unknown as Document, dispatch, () => geolocation)
	return { watches, dispatch, location, geolocation, position, visibility }
}

it('gets WGS-84 coordinates and does not report them as GCJ-02', () => {
	const { location, geolocation } = fixture()
	location.setPresented(true)
	const settle = vi.fn()
	location.get({}, settle)
	expect(settle).toHaveBeenCalledWith(undefined, { latitude: 0, longitude: 0, accuracy: 15, horizontalAccuracy: 15, verticalAccuracy: -1, speed: -1 })
	location.get({ type: 'gcj02' }, settle)
	expect(settle).toHaveBeenLastCalledWith({ errMsg: expect.stringContaining('only wgs84') })
	expect(geolocation.getCurrentPosition).toHaveBeenCalledOnce()
})

it('returns altitude only when requested and available', () => {
	const { location, position } = fixture()
	location.setPresented(true)
	Object.defineProperty(position.coords, 'altitude', { value: 123 })
	const settle = vi.fn()
	location.get({}, settle)
	expect(settle.mock.lastCall?.[1]).not.toHaveProperty('altitude')
	location.get({ altitude: true }, settle)
	expect(settle.mock.lastCall?.[1]).toHaveProperty('altitude', 123)
})

it('rejects a one-shot request from a hidden mini program without requesting browser permission', () => {
	const { location, geolocation } = fixture()
	location.setPresented(true)
	location.setPresented(false)
	const settle = vi.fn()
	location.get({}, settle)
	expect(settle).toHaveBeenCalledWith({ errMsg: 'getLocation:fail app is in background' })
	expect(geolocation.getCurrentPosition).not.toHaveBeenCalled()
})

it('settles an in-flight one-shot request when the mini program hides and ignores its late result', () => {
	const { location, geolocation, position } = fixture()
	vi.mocked(geolocation.getCurrentPosition).mockImplementationOnce(() => {})
	location.setPresented(true)
	const settle = vi.fn()
	location.get({}, settle)
	const [deliver] = vi.mocked(geolocation.getCurrentPosition).mock.calls[0]
	location.setPresented(false)
	expect(settle).toHaveBeenCalledWith({ errMsg: 'getLocation:fail app is in background' })
	location.setPresented(true)
	deliver(position)
	expect(settle).toHaveBeenCalledOnce()
	location.get({}, settle)
	expect(settle).toHaveBeenCalledTimes(2)
	expect(settle.mock.lastCall?.[1]).toHaveProperty('latitude', 0)
})

it('cancels all pending one-shot requests when the browser tab hides', () => {
	const { location, geolocation, position, visibility } = fixture()
	vi.mocked(geolocation.getCurrentPosition).mockImplementationOnce(() => {}).mockImplementationOnce(() => {})
	location.setPresented(true)
	const first = vi.fn()
	const second = vi.fn()
	location.get({}, first)
	location.get({}, second)

	visibility.hidden = true
	visibility.dispatchEvent(new Event('visibilitychange'))
	for (const settle of [first, second]) {
		expect(settle).toHaveBeenCalledExactlyOnceWith({ errMsg: 'getLocation:fail app is in background' })
	}

	visibility.hidden = false
	visibility.dispatchEvent(new Event('visibilitychange'))
	const [[deliver], [, fail]] = vi.mocked(geolocation.getCurrentPosition).mock.calls
	deliver(position)
	fail?.({ code: 2, message: 'unavailable' } as GeolocationPositionError)
	expect(first).toHaveBeenCalledOnce()
	expect(second).toHaveBeenCalledOnce()
	const next = vi.fn()
	location.get({}, next)
	expect(next).toHaveBeenCalledExactlyOnceWith(undefined, expect.objectContaining({ latitude: 0 }))
})

it('rejects a fix delivered after the tab hides and before visibilitychange runs', () => {
	const { location, geolocation, position, visibility } = fixture()
	vi.mocked(geolocation.getCurrentPosition).mockImplementationOnce(() => {})
	location.setPresented(true)
	const settle = vi.fn()
	location.get({}, settle)
	const [[deliver]] = vi.mocked(geolocation.getCurrentPosition).mock.calls
	visibility.hidden = true
	deliver(position)
	visibility.dispatchEvent(new Event('visibilitychange'))
	expect(settle).toHaveBeenCalledExactlyOnceWith({ errMsg: 'getLocation:fail app is in background' })
})

it('pauses foreground watches, discards late fixes, resumes, and clears them on stop', () => {
	const { location, geolocation, watches, position, dispatch, visibility } = fixture()
	const settle = vi.fn()
	location.listen(false, 'change')
	location.start({}, settle)
	expect(watches).toHaveLength(0)
	location.setPresented(true)
	watches[0].success(position)
	expect(settle).toHaveBeenCalledOnce()
	expect(dispatch).toHaveBeenCalledWith('change', expect.objectContaining({ latitude: 0, longitude: 0 }))

	visibility.hidden = true
	visibility.dispatchEvent(new Event('visibilitychange'))
	expect(geolocation.clearWatch).toHaveBeenCalledWith(0)
	watches[0].success(position)
	expect(dispatch).toHaveBeenCalledOnce()

	visibility.hidden = false
	visibility.dispatchEvent(new Event('visibilitychange'))
	expect(watches).toHaveLength(2)
	location.stop()
	expect(geolocation.clearWatch).toHaveBeenLastCalledWith(1)
	watches[1].success(position)
	expect(dispatch).toHaveBeenCalledOnce()
})

it('settles start and dispatches an error on permission denial', () => {
	const { location, geolocation, watches, dispatch } = fixture()
	const settle = vi.fn()
	location.listen(true, 'error')
	location.setPresented(true)
	location.start({}, settle)
	const denied = { code: 1, message: 'Permission denied' } as GeolocationPositionError
	watches[0].fail?.(denied)
	expect(settle).toHaveBeenCalledWith({ errCode: 1, errMsg: 'startLocationUpdate:fail Permission denied' })
	expect(dispatch).toHaveBeenCalledWith('error', { errCode: 1, errMsg: 'onLocationChangeError:fail Permission denied' })
	expect(geolocation.clearWatch).toHaveBeenCalledWith(0)
})
