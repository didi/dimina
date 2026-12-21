import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { canIUse } from '../src/api/core/base'
import hostEnv from '../src/core/host-env'

describe('qualified capability schemas', () => {
	beforeEach(() => {
		vi.stubGlobal('DiminaServiceBridge', { ...globalThis.DiminaServiceBridge, invoke: vi.fn() })
	})
	afterEach(() => {
		vi.unstubAllGlobals()
		hostEnv.reset()
	})

	it('checks implemented built-in components, attributes and attribute values', () => {
		const invoke = globalThis.DiminaServiceBridge.invoke
		invoke.mockImplementation(message => message.body.params === 'openSetting')
		expect(canIUse('root-portal.external-class')).toBe(true)
		expect(canIUse('picker.mode.region')).toBe(true)
		expect(canIUse('picker.level.sub-district')).toBe(true)
		expect(canIUse('picker.level.unknown')).toBe(false)
		for (const schema of ['text', 'text.selectable', 'text.space.nbsp', 'button.size.mini', 'button.open-type.openSetting', 'scroll-view.refresher-enabled', 'scroll-view.scroll-into-view-offset', 'scroll-view.using-sticky']) {
			expect(canIUse(schema)).toBe(true)
		}
		for (const schema of ['live-player', 'text.missing', 'text.space.unknown', 'button.open-type.contact', 'button.open-type.getUserInfo', 'button..size']) {
			expect(canIUse(schema)).toBe(false)
		}
	})

	it('checks known method options and nested response fields against available host APIs', () => {
		const invoke = globalThis.DiminaServiceBridge.invoke
		invoke.mockImplementation(message => ['request', 'getSystemInfo'].includes(message.body.params))
		hostEnv.init({ systemInfo: { windowWidth: 390, screenWidth: 390, safeArea: { left: 0 } } })
		for (const schema of ['request.object.method.GET', 'request.object.responseType.arraybuffer', 'request.success.data', 'getSystemInfoSync.return.safeArea.left', 'getSystemInfo.success.screenWidth', 'getWindowInfo.return.windowWidth', 'onKeyboardHeightChange.callback.height']) {
			expect(canIUse(schema)).toBe(true)
		}
		for (const schema of ['request.object.method.INVALID', 'request.object.unimplemented', 'getSystemInfoSync.return.safeArea.territory', 'getDeviceInfo.return.windowWidth']) {
			expect(canIUse(schema)).toBe(false)
		}
		invoke.mockReturnValue(false)
		expect(canIUse('request.object.method.GET')).toBe(false)
	})

	it('checks task methods only on hosts that supply a task transport', () => {
		const capabilities = new Set(['request', 'downloadFile'])
		globalThis.DiminaServiceBridge.invoke.mockImplementation(message => capabilities.has(message.body.params))
		expect(canIUse('RequestTask.onChunkReceived')).toBe(false)
		expect(canIUse('request.object.enableChunked')).toBe(false)
		capabilities.add('abortNetworkTask')
		expect(canIUse('abortNetworkTask')).toBe(false)
		for (const schema of ['request.object.enableChunked', 'RequestTask.abort', 'RequestTask.onChunkReceived', 'RequestTask.onChunkReceived.callback.data', 'DownloadTask.onProgressUpdate', 'DownloadTask.offHeadersReceived']) {
			expect(canIUse(schema)).toBe(true)
		}
		expect(canIUse('RequestTask.onProgressUpdate')).toBe(false)
		expect(canIUse('DownloadTask.onChunkReceived')).toBe(false)
	})
})
