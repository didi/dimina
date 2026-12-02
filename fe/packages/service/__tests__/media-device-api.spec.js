import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/api/common', () => ({
	invokeAPI: vi.fn(),
}))

import { callback } from '@dimina/common'
import { invokeAPI } from '@/api/common'
import { getImageInfo, previewMedia } from '../src/api/core/media/image/index.js'
import {
	chooseVideo,
	compressVideo,
	getVideoInfo,
	saveVideoToPhotosAlbum,
} from '../src/api/core/media/video/index.js'
import {
	offNetworkStatusChange,
	onNetworkStatusChange,
} from '../src/api/core/device/network/index.js'
import { setKeepScreenOn } from '../src/api/core/device/screen/index.js'
import { authorize } from '../src/api/core/open-api/authorize/index.js'
import { getSetting, openSetting } from '../src/api/core/open-api/setting/index.js'
import {
	getFuzzyLocation,
	getLocation,
	offLocationChange,
	offLocationChangeError,
	onLocationChange,
	onLocationChangeError,
	startLocationUpdate,
} from '../src/api/core/location/index.js'

describe('media and device api adapters', () => {
	beforeEach(() => {
		offNetworkStatusChange()
		offLocationChange()
		offLocationChangeError()
		vi.mocked(invokeAPI).mockReset()
		callback.remove()
	})

	it.each([
		[getImageInfo, 'getImageInfo', { src: 'difile://image.jpg' }],
		[previewMedia, 'previewMedia', { sources: [{ url: 'difile://image.jpg' }] }],
		[chooseVideo, 'chooseVideo', { sourceType: ['album'] }],
		[getVideoInfo, 'getVideoInfo', { src: 'difile://video.mp4' }],
		[saveVideoToPhotosAlbum, 'saveVideoToPhotosAlbum', { filePath: 'difile://video.mp4' }],
		[compressVideo, 'compressVideo', { src: 'difile://video.mp4' }],
		[getSetting, 'getSetting', {}],
		[openSetting, 'openSetting', {}],
		[authorize, 'authorize', { scope: 'scope.camera' }],
		[setKeepScreenOn, 'setKeepScreenOn', { keepScreenOn: true }],
	])('forwards %s to the native bridge', (api, name, options) => {
		api(options)
		expect(invokeAPI).toHaveBeenCalledWith(name, options)
	})

	it.each([
		[getLocation, 'getLocation', undefined, 'wgs84'],
		[getLocation, 'getLocation', 'unsupported', 'wgs84'],
		[getLocation, 'getLocation', 'gcj02', 'gcj02'],
		[getFuzzyLocation, 'getFuzzyLocation', undefined, 'wgs84'],
		[startLocationUpdate, 'startLocationUpdate', undefined, undefined],
		[startLocationUpdate, 'startLocationUpdate', 'unsupported', undefined],
		[startLocationUpdate, 'startLocationUpdate', 'wgs84', 'wgs84'],
		[startLocationUpdate, 'startLocationUpdate', 'gcj02', 'gcj02'],
	])('normalizes native coordinate options, case %#', (api, name, type, expectedType) => {
		const success = vi.fn()
		const options = Object.freeze({ type, success })
		api(options)
		const expectedOptions = expectedType === undefined ? { success } : { type: expectedType, success }
		expect(vi.mocked(invokeAPI).mock.lastCall).toStrictEqual([name, expectedOptions])
	})

	it('shares one native network subscription across listeners', () => {
		const first = vi.fn()
		const second = vi.fn()
		onNetworkStatusChange(first)
		onNetworkStatusChange(second)

		expect(invokeAPI).toHaveBeenCalledTimes(1)
		const params = vi.mocked(invokeAPI).mock.calls[0][1]
		callback.invoke(params.callbackId, { isConnected: true, networkType: 'wifi' })

		expect(first).toHaveBeenCalledWith({ isConnected: true, networkType: 'wifi' })
		expect(second).toHaveBeenCalledWith({ isConnected: true, networkType: 'wifi' })
	})

	it('keeps the native network subscription until the last listener is removed', () => {
		const first = vi.fn()
		const second = vi.fn()
		onNetworkStatusChange(first)
		onNetworkStatusChange(second)
		offNetworkStatusChange(first)
		expect(invokeAPI).toHaveBeenCalledTimes(1)

		offNetworkStatusChange(second)
		expect(invokeAPI).toHaveBeenLastCalledWith(
			'offNetworkStatusChange',
			expect.objectContaining({ keep: true }),
		)
	})

	it('retries native network subscription after registration failure', () => {
		const listener = vi.fn()
		onNetworkStatusChange(listener)
		const firstParams = vi.mocked(invokeAPI).mock.calls[0][1]

		callback.invoke(firstParams.fail, { errMsg: 'subscribe failed' })
		onNetworkStatusChange(listener)

		expect(invokeAPI).toHaveBeenCalledTimes(2)
		expect(vi.mocked(invokeAPI).mock.calls[1][0]).toBe('onNetworkStatusChange')
		expect(vi.mocked(invokeAPI).mock.calls[1][1].callbackId).not.toBe(firstParams.callbackId)
	})

	it('shares a native location listener and keeps the error and network subscriptions separate', () => {
		const first = vi.fn()
		const second = vi.fn()
		const onError = vi.fn()
		const onNetwork = vi.fn()
		onLocationChange(first)
		onLocationChange(second)
		onLocationChangeError(onError)
		onNetworkStatusChange(onNetwork)
		const calls = vi.mocked(invokeAPI).mock.calls
		expect(calls.map(([name]) => name)).toEqual(['onLocationChange', 'onLocationChangeError', 'onNetworkStatusChange'])
		const [{ callbackId: change }, { callbackId: error }, { callbackId: network }] = calls.map(([, options]) => options)
		offLocationChange(first)
		callback.invoke(change, { latitude: 0, longitude: 0 })
		expect(first).not.toHaveBeenCalled()
		expect(second).toHaveBeenCalledWith({ latitude: 0, longitude: 0 })
		offLocationChange()
		expect(invokeAPI).toHaveBeenLastCalledWith('offLocationChange', { callbackId: change, keep: true })
		callback.invoke(change, { latitude: 1, longitude: 1 })
		callback.invoke(error, { errMsg: 'onLocationChangeError:fail unavailable' })
		callback.invoke(network, { networkType: 'wifi' })
		expect(second).toHaveBeenCalledOnce()
		expect(onError).toHaveBeenCalledOnce()
		expect(onNetwork).toHaveBeenCalledOnce()
	})
})
