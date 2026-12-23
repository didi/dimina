import { describe, expect, it, vi } from 'vitest'

async function loadCommonApi() {
	vi.resetModules()
	globalThis.DiminaServiceBridge = {
		onMessage: null,
		invoke: vi.fn(() => 'invoke-result'),
		publish: vi.fn(() => 'publish-result'),
	}

	const [{ invokeAPI }, { callback }] = await Promise.all([
		import('../src/api/common/index.js'),
		import('@dimina/common'),
	])

	return {
		callback,
		invokeAPI,
		bridge: globalThis.DiminaServiceBridge,
	}
}

describe('invokeAPI promise-like behavior', () => {
	it('targets the shown native tab after switching back and respects the calling page during its lifecycle', async () => {
		const { bridge, invokeAPI } = await loadCommonApi()
		const { default: router } = await import('../src/core/router.js')
		const { invokeSafely } = await import('../src/core/safe-callback.js')
		await import('../src/index.js')
		router.push({ id: 'first' })
		router.push({ id: 'second' })
		for (const bridgeId of ['first', 'second', 'first']) {
			bridge.onMessage({ type: 'pageShow', body: { bridgeId } })
		}
		invokeAPI('miniapp.showStatusBar', { success() {} })
		expect(bridge.invoke.mock.calls.at(-1)[0].body.bridgeId).toBe('first')
		invokeSafely({ bridgeId: 'second' }, () => invokeAPI('miniapp.hideStatusBar', { success() {} }))
		expect(bridge.invoke.mock.calls.at(-1)[0].body.bridgeId).toBe('second')
	})

	it('keeps the window resize listener for successive viewport changes', async () => {
		const { bridge, callback } = await loadCommonApi()
		const { onWindowResize } = await import('../src/api/core/ui/window/index.js')
		const listener = vi.fn()
		onWindowResize(listener)
		const { success } = bridge.invoke.mock.calls[0][0].body.params
		const changes = [474, 275, 672].map(windowHeight => ({ size: { windowWidth: 414, windowHeight } }))
		for (const change of changes) callback.invoke(success, change)
		expect(listener.mock.calls).toEqual(changes.map(change => [change]))
	})

	it('removes window listeners individually or together, including pending events', async () => {
		const { bridge, callback } = await loadCommonApi()
		const { onWindowResize, offWindowResize } = await import('../src/api/core/ui/window/index.js')
		const first = vi.fn()
		const second = vi.fn()
		onWindowResize(first)
		onWindowResize(first)
		onWindowResize(second)
		const { success } = bridge.invoke.mock.calls[0][0].body.params
		callback.invoke(success, 1)
		offWindowResize(first)
		callback.invoke(success, 2)
		offWindowResize()
		callback.invoke(success, 3)
		expect(first.mock.calls).toEqual([[1]])
		expect(second.mock.calls).toEqual([[1], [2]])
		expect(bridge.invoke).toHaveBeenCalledTimes(2)
		expect(bridge.invoke.mock.calls[1][0].body).toMatchObject({ name: 'offWindowResize', params: { callbackId: success } })
		expect(callback.callbacks).not.toHaveProperty(success)
	})

	it('releases only the unloaded page’s window listeners, even for shared functions', async () => {
		const { bridge, callback } = await loadCommonApi()
		const { onWindowResize } = await import('../src/api/core/ui/window/index.js')
		const { invokeSafely } = await import('../src/core/safe-callback.js')
		const app = vi.fn()
		const shared = vi.fn()
		const page = vi.fn()
		invokeSafely({ bridgeId: 'a' }, () => {
			onWindowResize(shared)
			invokeSafely({}, () => onWindowResize(app))
			onWindowResize(page)
		})
		invokeSafely({ bridgeId: 'b' }, () => onWindowResize(shared))
		const ids = new Set(bridge.invoke.mock.calls.map(([msg]) => msg.body.params.success))
		const resize = value => ids.forEach(id => callback.invoke(id, value))
		resize(1)
		bridge.onMessage({ type: 'pageUnload', body: { bridgeId: 'a' } })
		resize(2)
		bridge.onMessage({ type: 'pageUnload', body: { bridgeId: 'b' } })
		resize(3)
		expect(page.mock.calls).toEqual([[1]])
		expect(shared.mock.calls).toEqual([[1], [2]])
		expect(app.mock.calls).toEqual([[1], [2], [3]])
	})

	it('detaches the final page listener and starts fresh when the page reopens', async () => {
		const { bridge, callback } = await loadCommonApi()
		const { onWindowResize } = await import('../src/api/core/ui/window/index.js')
		const { invokeSafely } = await import('../src/core/safe-callback.js')
		const page = vi.fn()
		for (const bridgeId of ['first', 'second']) {
			invokeSafely({ bridgeId }, () => onWindowResize(page))
			const { success } = bridge.invoke.mock.calls.at(-1)[0].body.params
			callback.invoke(success, bridgeId)
			bridge.onMessage({ type: 'pageUnload', body: { bridgeId } })
			expect(bridge.invoke.mock.calls.at(-1)[0].body).toMatchObject({ name: 'offWindowResize', params: { callbackId: success } })
			expect(callback.callbacks).not.toHaveProperty(success)
			callback.invoke(success, 'late')
		}
		expect(page.mock.calls).toEqual([['first'], ['second']])
	})

	it('resolves with the success callback payload', async () => {
		const { bridge, callback, invokeAPI } = await loadCommonApi()

		const promise = invokeAPI('showModal', { title: 'Confirm' })
		const params = bridge.invoke.mock.calls[0][0].body.params
		const result = { errMsg: 'showModal:ok', confirm: true }

		expect(promise).toBeInstanceOf(Promise)
		expect(params.title).toBe('Confirm')
		expect(params.success).toEqual(expect.any(String))
		expect(params.fail).toEqual(expect.any(String))

		callback.invoke(params.success, result)

		await expect(promise).resolves.toEqual(result)
	})

	it('rejects with the fail callback payload', async () => {
		const { bridge, callback, invokeAPI } = await loadCommonApi()

		const promise = invokeAPI('showModal', { title: 'Confirm' })
		const params = bridge.invoke.mock.calls[0][0].body.params
		const error = { errMsg: 'showModal:fail cancel' }
		const expectation = expect(promise).rejects.toEqual(error)

		callback.invoke(params.fail, error)

		await expectation
	})

	it('returns a promise for optional-parameter APIs called without args', async () => {
		const { bridge, callback, invokeAPI } = await loadCommonApi()

		const promise = invokeAPI('getNetworkType')
		const params = bridge.invoke.mock.calls[0][0].body.params
		const result = { errMsg: 'getNetworkType:ok', networkType: 'wifi' }

		expect(promise).toBeInstanceOf(Promise)
		expect(params).toEqual({
			success: expect.any(String),
			fail: expect.any(String),
		})

		callback.invoke(params.success, result)

		await expect(promise).resolves.toEqual(result)
	})

	it.each(['navigateBackMiniProgram', 'exitMiniProgram'])('returns a promise for %s when called without options', async (apiName) => {
		const { bridge, callback, invokeAPI } = await loadCommonApi()

		const promise = invokeAPI(apiName)
		const params = bridge.invoke.mock.calls[0][0].body.params
		const result = { errMsg: `${apiName}:ok` }

		expect(promise).toBeInstanceOf(Promise)
		callback.invoke(params.success, result)
		await expect(promise).resolves.toEqual(result)
	})

	it('does not promise-wrap task-style APIs', async () => {
		const { bridge, invokeAPI } = await loadCommonApi()

		const result = invokeAPI('request', { url: 'https://example.com' })
		const params = bridge.invoke.mock.calls[0][0].body.params

		expect(result).toBe('invoke-result')
		expect(params).toEqual({ url: 'https://example.com' })
	})

	it('keeps a registered API business module in the payload and marks the call as ordinary', async () => {
		const { bridge, callback, invokeAPI } = await loadCommonApi()
		const promise = invokeAPI('hostInspect', { module: 'checkout', orderId: 'o1' })
		const { body } = bridge.invoke.mock.calls[0][0]
		const result = { orderId: 'o1' }

		expect(body).toMatchObject({
			name: 'hostInspect',
			extBridge: false,
			params: { module: 'checkout', orderId: 'o1' },
		})
		callback.invoke(body.params.success, result)
		await expect(promise).resolves.toEqual(result)
	})

	it('does not promise-wrap sync APIs called without args', async () => {
		const { bridge, invokeAPI } = await loadCommonApi()

		const result = invokeAPI('clearStorageSync')
		const params = bridge.invoke.mock.calls[0][0].body.params

		expect(result).toBe('invoke-result')
		expect(params).toBeUndefined()
	})

	it('returns a promise when callback fields are explicitly undefined', async () => {
		const { bridge, callback, invokeAPI } = await loadCommonApi()

		const promise = invokeAPI('showModal', { title: 'Confirm', success: undefined, fail: undefined, complete: undefined })
		const params = bridge.invoke.mock.calls[0][0].body.params
		const result = { errMsg: 'showModal:ok', confirm: true }

		expect(promise).toBeInstanceOf(Promise)
		expect(params.success).toEqual(expect.any(String))
		expect(params.fail).toEqual(expect.any(String))
		expect(params).not.toHaveProperty('complete')

		callback.invoke(params.success, result)
		await expect(promise).resolves.toEqual(result)
	})

	it.each([
		'hideNavigationBarLoading',
		'hideHomeButton',
		'miniapp.hideStatusBar',
		'miniapp.showStatusBar',
		'disableAlertBeforeUnload',
		'getSetting',
		'getBatteryInfo',
	])('returns a promise for 0-arg async API %s without requiring an allowlist entry', async (apiName) => {
		const { bridge, callback, invokeAPI } = await loadCommonApi()

		const promise = invokeAPI(apiName)
		const params = bridge.invoke.mock.calls[0][0].body.params
		const result = { errMsg: `${apiName}:ok` }

		expect(promise).toBeInstanceOf(Promise)
		callback.invoke(params.success, result)
		await expect(promise).resolves.toEqual(result)
	})

	it.each([
		'getAccountInfoSync',
		'getWindowInfo',
		'applyUpdate',
		'offBluetoothDeviceFound',
		'createIntersectionObserver',
	])('does not promise-wrap non-promise 0-arg API %s', async (apiName) => {
		const { invokeAPI } = await loadCommonApi()

		const result = invokeAPI(apiName)
		expect(result).not.toBeInstanceOf(Promise)
	})

	it('cleans the fail callback when a callback-style API succeeds', async () => {
		const { bridge, callback, invokeAPI } = await loadCommonApi()
		const success = vi.fn()
		const fail = vi.fn()

		invokeAPI('showModal', { title: 'Confirm', success, fail })
		const params = bridge.invoke.mock.calls[0][0].body.params
		callback.invoke(params.success, { errMsg: 'showModal:ok' })

		expect(success).toHaveBeenCalledTimes(1)
		expect(callback.callbacks[params.success]).toBeUndefined()
		expect(callback.callbacks[params.fail]).toBeUndefined()
	})

	it('cleans both terminal callbacks from complete when the host only reports complete', async () => {
		const { bridge, callback, invokeAPI } = await loadCommonApi()

		invokeAPI('showModal', { success: vi.fn(), fail: vi.fn(), complete: vi.fn() })
		const params = bridge.invoke.mock.calls[0][0].body.params
		callback.invoke(params.complete, { errMsg: 'showModal:fail interrupted' })
		await Promise.resolve()

		expect(callback.callbacks[params.success]).toBeUndefined()
		expect(callback.callbacks[params.fail]).toBeUndefined()
		expect(callback.callbacks[params.complete]).toBeUndefined()
	})

	// complete 语义上是最后一步，但那是宿主的约定而不是这里能保证的事实。收到 complete 就
	// 立刻回收两条 outcome，会把同一批消息里排在后面的 success 一起摘掉，用户回调再也不会执行。
	it('still delivers success when the host reports complete before the outcome', async () => {
		const { bridge, callback, invokeAPI } = await loadCommonApi()
		const success = vi.fn()

		invokeAPI('showModal', { success, fail: vi.fn(), complete: vi.fn() })
		const params = bridge.invoke.mock.calls[0][0].body.params
		callback.invoke(params.complete, { errMsg: 'showModal:ok' })
		callback.invoke(params.success, { errMsg: 'showModal:ok', confirm: true })

		expect(success).toHaveBeenCalledTimes(1)
		expect(success).toHaveBeenCalledWith({ errMsg: 'showModal:ok', confirm: true })
	})

	it('removes a one-shot callback before invoking user code that throws', async () => {
		const { bridge, callback, invokeAPI } = await loadCommonApi()

		invokeAPI('showModal', { success: () => { throw new Error('user callback failed') } })
		const params = bridge.invoke.mock.calls[0][0].body.params

		expect(() => callback.invoke(params.success, {})).toThrow('user callback failed')
		expect(callback.callbacks[params.success]).toBeUndefined()
	})

	it('preserves the event id that identifies extension subscriptions', async () => {
		const { bridge, invokeAPI } = await loadCommonApi()

		invokeAPI('ExampleModule_onChange', {
			evtId: 'ExampleModule_onChange',
			keep: true,
			success: vi.fn(),
		})

		const params = bridge.invoke.mock.calls[0][0].body.params
		expect(params).toEqual({
			evtId: 'ExampleModule_onChange',
			success: 'ExampleModule_onChange',
		})
	})
})

describe('invokeAPI success/fail/complete callback handling', () => {
	it('completes two loading cycles without a host queueMicrotask API', async () => {
		const { bridge, callback, invokeAPI } = await loadCommonApi()
		const original = globalThis.queueMicrotask
		const events = []
		try {
			globalThis.queueMicrotask = undefined
			for (const name of ['showLoading', 'hideLoading', 'showLoading', 'hideLoading']) {
				invokeAPI(name, {
					success: () => events.push(`${name}:success`),
					complete: () => events.push(`${name}:complete`),
				})
				const params = bridge.invoke.mock.calls.at(-1)[0].body.params
				callback.invoke(params.success, { errMsg: `${name}:ok` })
				callback.invoke(params.complete, { errMsg: `${name}:ok` })
				await Promise.resolve()
				for (const id of [params.success, params.fail, params.complete]) {
					expect(callback.callbacks[id]).toBeUndefined()
				}
			}
			expect(events).toEqual(['showLoading', 'hideLoading', 'showLoading', 'hideLoading']
				.flatMap(name => [`${name}:success`, `${name}:complete`]))
		}
		finally {
			globalThis.queueMicrotask = original
		}
	})

	it('registers a function passed as success and can invoke it back through the callback registry', async () => {
		const { bridge, callback, invokeAPI } = await loadCommonApi()
		const success = vi.fn()

		invokeAPI('connectSocket', { url: 'wss://example.com', success })

		const params = bridge.invoke.mock.calls[0][0].body.params
		expect(params.success).toEqual(expect.any(String))

		const result = { errMsg: 'connectSocket:ok' }
		callback.invoke(params.success, result)
		expect(success).toHaveBeenCalledWith(result)
	})

	it('registers a function passed as fail and can invoke it back through the callback registry', async () => {
		const { bridge, callback, invokeAPI } = await loadCommonApi()
		const fail = vi.fn()

		invokeAPI('connectSocket', { url: 'wss://example.com', fail })

		const params = bridge.invoke.mock.calls[0][0].body.params
		expect(params.fail).toEqual(expect.any(String))

		const error = { errMsg: 'connectSocket:fail' }
		callback.invoke(params.fail, error)
		expect(fail).toHaveBeenCalledWith(error)
	})

	it('registers a function passed as complete and can invoke it back through the callback registry', async () => {
		const { bridge, callback, invokeAPI } = await loadCommonApi()
		const complete = vi.fn()

		invokeAPI('connectSocket', { url: 'wss://example.com', complete })

		const params = bridge.invoke.mock.calls[0][0].body.params
		expect(params.complete).toEqual(expect.any(String))

		const result = { errMsg: 'connectSocket:ok' }
		callback.invoke(params.complete, result)
		expect(complete).toHaveBeenCalledWith(result)
	})

	it('passes a non-function success value through unchanged instead of dropping it', async () => {
		const { bridge, invokeAPI } = await loadCommonApi()

		invokeAPI('connectSocket', { url: 'wss://example.com', success: 'already-registered-id' })

		const params = bridge.invoke.mock.calls[0][0].body.params
		expect(params.success).toBe('already-registered-id')
	})

	it('passes a non-function fail value through unchanged instead of dropping it', async () => {
		const { bridge, invokeAPI } = await loadCommonApi()

		invokeAPI('connectSocket', { url: 'wss://example.com', fail: 'already-registered-id' })

		const params = bridge.invoke.mock.calls[0][0].body.params
		expect(params.fail).toBe('already-registered-id')
	})

	it('passes a non-function complete value through unchanged instead of dropping it', async () => {
		const { bridge, invokeAPI } = await loadCommonApi()

		invokeAPI('connectSocket', { url: 'wss://example.com', complete: 'already-registered-id' })

		const params = bridge.invoke.mock.calls[0][0].body.params
		expect(params.complete).toBe('already-registered-id')
	})

	it('handles a mix of function and id-string callbacks independently without interference', async () => {
		const { bridge, callback, invokeAPI } = await loadCommonApi()
		const success = vi.fn()
		const complete = vi.fn()

		invokeAPI('connectSocket', {
			url: 'wss://example.com',
			success,
			fail: 'preregistered-fail-id',
			complete,
		})

		const params = bridge.invoke.mock.calls[0][0].body.params
		expect(params.success).toEqual(expect.any(String))
		expect(params.fail).toBe('preregistered-fail-id')
		expect(params.complete).toEqual(expect.any(String))

		callback.invoke(params.success, { errMsg: 'connectSocket:ok' })
		expect(success).toHaveBeenCalledWith({ errMsg: 'connectSocket:ok' })

		callback.invoke(params.complete, { errMsg: 'connectSocket:ok' })
		expect(complete).toHaveBeenCalledWith({ errMsg: 'connectSocket:ok' })
	})
})

describe('invokeAPI success/fail paired cleanup', () => {
	it('invalidates the paired fail id once success fires', async () => {
		const { bridge, callback, invokeAPI } = await loadCommonApi()
		const success = vi.fn()
		const fail = vi.fn()

		invokeAPI('showModal', { title: 'Confirm', success, fail })

		const params = bridge.invoke.mock.calls[0][0].body.params
		const result = { errMsg: 'showModal:ok' }
		callback.invoke(params.success, result)
		expect(success).toHaveBeenCalledWith(result)

		const error = { errMsg: 'showModal:fail cancel' }
		callback.invoke(params.fail, error)
		expect(fail).not.toHaveBeenCalled()
	})

	it('invalidates the paired success id once fail fires', async () => {
		const { bridge, callback, invokeAPI } = await loadCommonApi()
		const success = vi.fn()
		const fail = vi.fn()

		invokeAPI('showModal', { title: 'Confirm', success, fail })

		const params = bridge.invoke.mock.calls[0][0].body.params
		const error = { errMsg: 'showModal:fail cancel' }
		callback.invoke(params.fail, error)
		expect(fail).toHaveBeenCalledWith(error)

		const result = { errMsg: 'showModal:ok' }
		callback.invoke(params.success, result)
		expect(success).not.toHaveBeenCalled()
	})

	it('still triggers complete after the success/fail pair is resolved', async () => {
		const { bridge, callback, invokeAPI } = await loadCommonApi()
		const success = vi.fn()
		const complete = vi.fn()

		invokeAPI('showModal', { title: 'Confirm', success, complete })

		const params = bridge.invoke.mock.calls[0][0].body.params
		callback.invoke(params.success, { errMsg: 'showModal:ok' })

		const completeResult = { errMsg: 'showModal:ok' }
		callback.invoke(params.complete, completeResult)
		expect(complete).toHaveBeenCalledWith(completeResult)
	})

	it('only triggers complete once even when invoked twice', async () => {
		const { bridge, callback, invokeAPI } = await loadCommonApi()
		const complete = vi.fn()

		invokeAPI('showModal', { title: 'Confirm', complete })

		const params = bridge.invoke.mock.calls[0][0].body.params
		const result = { errMsg: 'showModal:ok' }
		callback.invoke(params.complete, result)
		callback.invoke(params.complete, result)

		expect(complete).toHaveBeenCalledTimes(1)
	})

	it('does not error when only success is registered and the success path fires', async () => {
		const { bridge, callback, invokeAPI } = await loadCommonApi()
		const success = vi.fn()

		expect(() => invokeAPI('showModal', { title: 'Confirm', success })).not.toThrow()

		const params = bridge.invoke.mock.calls[0][0].body.params
		const result = { errMsg: 'showModal:ok' }
		expect(() => callback.invoke(params.success, result)).not.toThrow()
		expect(success).toHaveBeenCalledWith(result)
	})

	it('does not error when only fail is registered and the fail path fires', async () => {
		const { bridge, callback, invokeAPI } = await loadCommonApi()
		const fail = vi.fn()

		expect(() => invokeAPI('showModal', { title: 'Confirm', fail })).not.toThrow()

		const params = bridge.invoke.mock.calls[0][0].body.params
		const error = { errMsg: 'showModal:fail cancel' }
		expect(() => callback.invoke(params.fail, error)).not.toThrow()
		expect(fail).toHaveBeenCalledWith(error)
	})

	it('does not pair success/fail for keep:true event registrations', async () => {
		const { bridge, callback, invokeAPI } = await loadCommonApi()
		const success = vi.fn()

		invokeAPI('ExampleModule_onChange', {
			evtId: 'ExampleModule_onChange',
			keep: true,
			success,
		})

		const params = bridge.invoke.mock.calls[0][0].body.params
		const payload = { data: 1 }
		callback.invoke(params.success, payload)
		callback.invoke(params.success, payload)

		expect(success).toHaveBeenCalledTimes(2)
	})
})

describe('invokeAPI success/fail 空字符串视为未提供', () => {
	it('success 为空字符串时，success 侧仍要被登记为真实可用的配对回调 id，触发它会让 fail 失效', async () => {
		const { bridge, callback, invokeAPI } = await loadCommonApi()
		const fail = vi.fn()

		invokeAPI('showModal', { title: 'Confirm', success: '', fail })

		const params = bridge.invoke.mock.calls[0][0].body.params
		expect(params.success).toEqual(expect.any(String))
		expect(params.success).not.toBe('')

		callback.invoke(params.success, { errMsg: 'showModal:ok' })

		callback.invoke(params.fail, { errMsg: 'showModal:fail cancel' })
		expect(fail).not.toHaveBeenCalled()
	})

	it('fail 为空字符串时，fail 侧仍要被登记为真实可用的配对回调 id，触发它会让 success 失效', async () => {
		const { bridge, callback, invokeAPI } = await loadCommonApi()
		const success = vi.fn()

		invokeAPI('showModal', { title: 'Confirm', success, fail: '' })

		const params = bridge.invoke.mock.calls[0][0].body.params
		expect(params.fail).toEqual(expect.any(String))
		expect(params.fail).not.toBe('')

		callback.invoke(params.fail, { errMsg: 'showModal:fail cancel' })

		callback.invoke(params.success, { errMsg: 'showModal:ok' })
		expect(success).not.toHaveBeenCalled()
	})
})

describe('invokeAPI 只传一侧时，缺的一侧也要下发真实可用的配对回调', () => {
	it('只传 fail 时，下发的 success 是一个真实可用的 id，触发它不会抛异常，并且会让 fail 失效', async () => {
		const { bridge, callback, invokeAPI } = await loadCommonApi()
		const fail = vi.fn()

		invokeAPI('showModal', { title: 'Confirm', fail })

		const params = bridge.invoke.mock.calls[0][0].body.params
		expect(params.success).toEqual(expect.any(String))
		expect(params.success).not.toBe('')

		expect(() => callback.invoke(params.success, { errMsg: 'showModal:ok' })).not.toThrow()

		callback.invoke(params.fail, { errMsg: 'showModal:fail cancel' })
		expect(fail).not.toHaveBeenCalled()
	})

	it('只传 success 时，下发的 fail 是一个真实可用的 id，触发它不会抛异常，并且会让 success 失效', async () => {
		const { bridge, callback, invokeAPI } = await loadCommonApi()
		const success = vi.fn()

		invokeAPI('showModal', { title: 'Confirm', success })

		const params = bridge.invoke.mock.calls[0][0].body.params
		expect(params.fail).toEqual(expect.any(String))
		expect(params.fail).not.toBe('')

		expect(() => callback.invoke(params.fail, { errMsg: 'showModal:fail cancel' })).not.toThrow()

		callback.invoke(params.success, { errMsg: 'showModal:ok' })
		expect(success).not.toHaveBeenCalled()
	})
})

describe('invokeAPI 桥同步抛错时，本次登记的回调 id 必须被清理干净', () => {
	it('success + fail + complete 都传了，桥抛错后异常照常往外抛，但三个 id 全部已被摘掉', async () => {
		const { bridge, callback, invokeAPI } = await loadCommonApi()
		const success = vi.fn()
		const fail = vi.fn()
		const complete = vi.fn()
		bridge.invoke.mockImplementationOnce(() => {
			throw new Error('bridge down')
		})

		expect(() => invokeAPI('showModal', { title: 'Confirm', success, fail, complete })).toThrow('bridge down')

		const params = bridge.invoke.mock.calls[0][0].body.params

		callback.invoke(params.success, { errMsg: 'showModal:ok' })
		callback.invoke(params.fail, { errMsg: 'showModal:fail cancel' })
		callback.invoke(params.complete, { errMsg: 'showModal:ok' })

		expect(success).not.toHaveBeenCalled()
		expect(fail).not.toHaveBeenCalled()
		expect(complete).not.toHaveBeenCalled()
	})

	it('只传 success（fail 由实现自动补一个），桥抛错后自动补的 fail id 和 success id 都已被摘掉', async () => {
		const { bridge, callback, invokeAPI } = await loadCommonApi()
		const success = vi.fn()
		bridge.invoke.mockImplementationOnce(() => {
			throw new Error('bridge down')
		})

		expect(() => invokeAPI('showModal', { title: 'Confirm', success })).toThrow('bridge down')

		const params = bridge.invoke.mock.calls[0][0].body.params

		callback.invoke(params.success, { errMsg: 'showModal:ok' })
		callback.invoke(params.fail, { errMsg: 'showModal:fail cancel' })

		expect(success).not.toHaveBeenCalled()
	})

	it('抛错之后再正常调用一次同一个接口，不受上一次残留影响，success 能正常触发', async () => {
		const { bridge, callback, invokeAPI } = await loadCommonApi()
		const failedSuccess = vi.fn()
		bridge.invoke.mockImplementationOnce(() => {
			throw new Error('bridge down')
		})
		expect(() => invokeAPI('showModal', { title: 'Confirm', success: failedSuccess })).toThrow('bridge down')

		const success = vi.fn()
		invokeAPI('showModal', { title: 'Confirm', success })

		const params = bridge.invoke.mock.calls[1][0].body.params
		const result = { errMsg: 'showModal:ok' }
		callback.invoke(params.success, result)

		expect(success).toHaveBeenCalledWith(result)
		expect(failedSuccess).not.toHaveBeenCalled()
	})
})

describe('invokeAPI 桥同步抛错时，调用方指定的 evtId 不能被误删', () => {
	it('带 evtId 的调用抛错后，这个 evtId 依然能派发到某个回调，不会被当成本次新建的一次性回调摘掉', async () => {
		const { bridge, callback, invokeAPI } = await loadCommonApi()
		const listenerA = vi.fn()
		const listenerB = vi.fn()

		invokeAPI('mod_evt', { evtId: 'mod_evt', keep: true, success: listenerA })

		bridge.invoke.mockImplementationOnce(() => {
			throw new Error('bridge down')
		})
		expect(() => invokeAPI('mod_evt', { evtId: 'mod_evt', success: listenerB })).toThrow('bridge down')

		callback.invoke('mod_evt', { errMsg: 'mod_evt' })

		// 不断言覆盖到底是 A 还是 B——覆盖语义不是这条测试的目标，只断言这个 evtId
		// 没有被那次失败的调用从表里删掉，仍然能派发到某个监听。
		const totalCalls = listenerA.mock.calls.length + listenerB.mock.calls.length
		expect(totalCalls).toBeGreaterThan(0)
	})
})
