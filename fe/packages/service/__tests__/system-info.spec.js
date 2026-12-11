import { callback as callbackRegistry } from '@dimina/common'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import hostEnv from '../src/core/host-env.js'
import {
	getAppBaseInfo,
	getDeviceInfo,
	getSystemInfo,
	getSystemInfoSync,
	getWindowInfo,
	offThemeChange,
	onThemeChange,
} from '../src/api/core/base/system/index.js'
import {
	offMenuButtonBoundingClientRectWeightChange,
	onMenuButtonBoundingClientRectWeightChange,
} from '../src/api/core/ui/menu/index.js'
import { extBridge } from '../src/api/core/ext/index.js'

describe('system info api', () => {
	afterEach(() => {
		offMenuButtonBoundingClientRectWeightChange()
		offThemeChange()
		hostEnv.reset()
		vi.unstubAllGlobals()
	})

	it('should prefer host env sync info for system-related apis', () => {
		const systemInfo = {
			// window info fields
			statusBarHeight: 20,
			windowWidth: 375,
			windowHeight: 667,
			screenWidth: 375,
			screenHeight: 667,
			pixelRatio: 2,
			safeArea: { top: 20, bottom: 667, left: 0, right: 375, width: 375, height: 647 },
			// app base info fields
			SDKVersion: '3.0.0',
			enableDebug: false,
			host: { appId: 'test' },
			language: 'zh_CN',
			version: '1.0.0',
			theme: 'light',
			fontSizeScaleFactor: 1,
			fontSizeSetting: 16,
			// device info fields
			brand: 'test',
			model: 'test',
			platform: 'devtools',
			system: 'web',
		}

		hostEnv.init({ systemInfo })

		expect(getWindowInfo()).toEqual({
			pixelRatio: 2,
			screenWidth: 375,
			screenHeight: 667,
			windowWidth: 375,
			windowHeight: 667,
			statusBarHeight: 20,
			safeArea: { top: 20, bottom: 667, left: 0, right: 375, width: 375, height: 647 },
		})
		expect(getSystemInfoSync()).toEqual(systemInfo)
		expect(getAppBaseInfo()).toEqual({
			SDKVersion: '3.0.0',
			enableDebug: false,
			host: { appId: 'test' },
			language: 'zh_CN',
			version: '1.0.0',
			theme: 'light',
			fontSizeScaleFactor: 1,
			fontSizeSetting: 16,
		})
		expect(getDeviceInfo()).toEqual({
			brand: 'test',
			model: 'test',
			platform: 'devtools',
			system: 'web',
		})
	})

	it('returns fresh synchronous snapshots without sharing nested host or window fields', () => {
		hostEnv.init({ systemInfo: { windowWidth: 375, safeArea: { top: 20 }, host: { appId: 'host-app' }, brand: 'original' } })

		const full = getSystemInfoSync()
		full.brand = 'changed'
		full.safeArea.top = 0
		getWindowInfo().safeArea.top = 99
		getAppBaseInfo().host.appId = 'changed'
		getDeviceInfo().brand = 'changed'

		expect(getSystemInfoSync()).toEqual({
			windowWidth: 375, safeArea: { top: 20 }, host: { appId: 'host-app' }, brand: 'original',
		})
		expect(getWindowInfo()).toEqual({ windowWidth: 375, safeArea: { top: 20 } })
		expect(getAppBaseInfo()).toEqual({ host: { appId: 'host-app' } })
		expect(getDeviceInfo()).toEqual({ brand: 'original' })
	})

	it.each(['success', 'fail'])('routes an extension getDeviceInfo to the host and delivers %s', (outcome) => {
		hostEnv.init({ systemInfo: { brand: 'cached-device' } })
		const invoke = vi.fn()
		vi.stubGlobal('DiminaServiceBridge', { ...globalThis.DiminaServiceBridge, invoke })
		const callbacks = { success: vi.fn(), fail: vi.fn(), complete: vi.fn() }
		const payload = { errMsg: `custom-device:${outcome}` }
		invoke.mockImplementation(({ body }) => {
			expect(body.name).toBe('getDeviceInfo')
			expect(body.extBridge).toBe(true)
			expect(body.params).toMatchObject({ module: 'TestDeviceModule', data: { detail: true } })
			callbackRegistry.invoke(body.params[outcome], payload)
			callbackRegistry.invoke(body.params.complete, payload)
			for (const key of Object.keys(callbacks)) callbackRegistry.remove(body.params[key])
		})

		const result = extBridge({ module: 'TestDeviceModule', event: 'getDeviceInfo', data: { detail: true }, ...callbacks })
		expect(invoke).toHaveBeenCalledOnce()
		expect(result).toBeUndefined()
		expect(callbacks[outcome]).toHaveBeenCalledExactlyOnceWith(payload)
		expect(callbacks[outcome === 'success' ? 'fail' : 'success']).not.toHaveBeenCalled()
		expect(callbacks.complete).toHaveBeenCalledExactlyOnceWith(payload)
		expect(getDeviceInfo()).toEqual({ brand: 'cached-device' })
		expect(invoke).toHaveBeenCalledOnce()
	})

	it('keeps an ordinary system API on the local snapshot when options contain module', () => {
		hostEnv.init({ systemInfo: { windowWidth: 375 } })
		const invoke = vi.fn()
		vi.stubGlobal('DiminaServiceBridge', { ...globalThis.DiminaServiceBridge, invoke })
		expect(getWindowInfo({ module: 'telemetry' })).toEqual({ windowWidth: 375 })
		expect(invoke).not.toHaveBeenCalled()
	})

	it('preserves extension routing for a one-shot Promise call', async () => {
		const invoke = vi.fn()
		vi.stubGlobal('DiminaServiceBridge', { ...globalThis.DiminaServiceBridge, invoke })
		const data = { isSustain: false, orderId: 'o1' }
		const result = extBridge({ module: 'Orders', event: 'inspectOrder', data })
		const { body } = invoke.mock.calls[0][0]
		const payload = { orderId: 'o1' }

		expect(body).toMatchObject({ name: 'inspectOrder', extBridge: true, params: { module: 'Orders', data } })
		callbackRegistry.invoke(body.params.success, payload)
		await expect(result).resolves.toEqual(payload)
	})

	it.each([
		'getDeviceInfo',
		'canIUse',
		'request',
		'FileSystemManager.readFileSync',
		'createOrder',
	])('returns a Promise for one-shot extBridge even when event collides with non-Promise builtin %s', async (event) => {
		const invoke = vi.fn()
		vi.stubGlobal('DiminaServiceBridge', { ...globalThis.DiminaServiceBridge, invoke })
		const data = { isSustain: false, probe: event }
		const result = extBridge({ module: 'Diagnostics', event, data })
		const { body } = invoke.mock.calls[0][0]
		const payload = { ok: true, event }

		expect(result).toBeInstanceOf(Promise)
		expect(body).toMatchObject({ name: event, extBridge: true, params: { module: 'Diagnostics', data } })
		expect(typeof body.params.success).toBe('string')
		expect(typeof body.params.fail).toBe('string')
		callbackRegistry.invoke(body.params.success, payload)
		await expect(result).resolves.toEqual(payload)
	})

	it('updates host geometry and notifies menu rect listeners', () => {
		const listener = vi.fn()
		const menuRect = { top: 52, right: 365, bottom: 84, left: 278, width: 87, height: 32 }
		hostEnv.init({ menuRect: null })
		onMenuButtonBoundingClientRectWeightChange(listener)

		hostEnv.update({ menuRect })

		expect(hostEnv.getMenuRect()).toBe(menuRect)
		expect(listener).toHaveBeenCalledWith(menuRect)
	})

	it('notifies theme listeners from host environment updates', () => {
		const listener = vi.fn()
		hostEnv.init({ systemInfo: { theme: 'light' } })
		onThemeChange(listener)

		hostEnv.update({ systemInfo: { theme: 'dark' } })

		expect(listener).toHaveBeenCalledWith({ theme: 'dark' })
	})
})

describe('getSystemInfo callback and Promise overloads', () => {
	beforeEach(() => { vi.stubGlobal('DiminaServiceBridge', { ...globalThis.DiminaServiceBridge, invoke: vi.fn() }) })
	afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

	it('returns undefined for callback calls while preserving success and complete', () => {
		const success = vi.fn()
		const complete = vi.fn()
		const result = { errMsg: 'getSystemInfo:ok', platform: 'android' }
		vi.spyOn(globalThis.DiminaServiceBridge, 'invoke').mockImplementation(({ body }) => {
			callbackRegistry.invoke(body.params.success, result)
			callbackRegistry.invoke(body.params.complete, result)
			return result
		})
		expect(getSystemInfo({ success, complete })).toBeUndefined()
		expect(success).toHaveBeenCalledExactlyOnceWith(result)
		expect(complete).toHaveBeenCalledExactlyOnceWith(result)
	})

	it('returns a Promise without callback options and forwards failure', async () => {
		const failure = { errMsg: 'getSystemInfo:fail unavailable' }
		vi.spyOn(globalThis.DiminaServiceBridge, 'invoke').mockImplementation(({ body }) => {
			callbackRegistry.invoke(body.params.fail, failure)
		})
		await expect(getSystemInfo()).rejects.toEqual(failure)
	})
})
