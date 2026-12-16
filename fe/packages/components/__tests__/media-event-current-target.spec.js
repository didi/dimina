/** @vitest-environment jsdom */
import { createPackageAssetResolver, PACKAGE_ASSET_RESOLVER } from '@dimina/common'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, provide, reactive } from 'vue'
import Camera from '../src/component/camera/Camera.vue'
import OpenData from '../src/component/open-data/OpenData.vue'

const platform = vi.hoisted(() => ({ desktop: false, harmony: false }))
vi.mock('@dimina/common', async importOriginal => ({
	...await importOriginal(),
	get isDesktop() { return platform.desktop },
	get isHarmonyOS() { return platform.harmony },
}))

let app
let host
let callbacks

function mount(Component, props) {
	host = document.body.appendChild(document.createElement('div'))
	app = createApp({
		setup() {
			provide('bridgeId', 'page-1')
			provide('path', 'page')
			provide('page', { id: 'module-1' })
			return () => h(Component, props)
		},
	})
	app.mount(host)
}

function events() {
	return window.__message.send.mock.calls
		.map(([message]) => message)
		.filter(message => message.type === 't')
		.map(message => message.body)
}

beforeEach(() => {
	callbacks = new Map()
	window.__message = { invoke: vi.fn(), send: vi.fn(), on: vi.fn(), off: vi.fn() }
	window.__callback = {
		store(callback) {
			const id = String(callbacks.size)
			callbacks.set(id, callback)
			return id
		},
		remove: id => callbacks.delete(id),
	}
})

afterEach(() => {
	app?.unmount()
	host?.remove()
	app = undefined
	host = undefined
	platform.desktop = false
	platform.harmony = false
	vi.unstubAllGlobals()
	delete window.__message
	delete window.__callback
})

describe('camera', () => {
	it('uses the camera element for desktop permission errors', async () => {
		platform.desktop = true
		const getUserMedia = vi.fn().mockRejectedValue(new Error('Permission denied'))
		vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } })
		mount(Camera, { 'id': 'camera', 'data-role': 'desktop', 'binderror': 'failed' })
		await Promise.resolve()

		expect(getUserMedia).toHaveBeenCalledOnce()
		expect(events()).toMatchObject([{
			methodName: 'failed',
			event: {
				currentTarget: { id: 'camera', dataset: { role: 'desktop' } },
				target: { id: 'camera', dataset: { role: 'desktop' } },
				detail: { errMsg: 'Permission denied' },
			},
		}])
	})

	it('uses the camera element for native bridge events delivered to its id', () => {
		platform.harmony = true
		mount(Camera, { 'id': 'camera', 'data-role': 'native', 'bindinitdone': 'initialized' })
		const handler = new Map(window.__message.on.mock.calls).get('bindinitdone')

		handler({ id: 'another-camera', maxZoom: 1 })
		handler({ id: 'camera', maxZoom: 3 })

		expect(events()).toMatchObject([{
			methodName: 'initialized',
			event: {
				currentTarget: { id: 'camera', dataset: { role: 'native' } },
				target: { id: 'camera', dataset: { role: 'native' } },
				detail: { id: 'camera', maxZoom: 3 },
			},
		}])
	})
})

describe('open-data', () => {
	it('loads a packaged fallback avatar when the API fails', async () => {
		const base = 'https://example.org/session/packages/'
		document[PACKAGE_ASSET_RESOLVER] = createPackageAssetResolver('app', base)
		try {
			mount(OpenData, { type: 'userAvatarUrl', defaultAvatar: '/app/main/static/avatar.png' })
			const invocation = window.__message.send.mock.calls.find(([message]) => message.type === 'componentInvokeAPI')[0]
			callbacks.get(invocation.body.callbacks.fail)({})
			await nextTick()
			expect(host.querySelector('img').src).toBe(`${base}app/main/static/avatar.png`)
		}
		finally { delete document[PACKAGE_ASSET_RESOLVER] }
	})

	it('uses declared id and data for an unsupported type reported before initial render', () => {
		mount(OpenData, { 'id': 'open', 'data-test-id': 7, 'type': 'unknown', 'binderror': 'failed' })

		expect(events()).toMatchObject([{
			methodName: 'failed',
			event: {
				currentTarget: { id: 'open', dataset: { testId: 7 } },
				target: { id: 'open', dataset: { testId: 7 } },
				detail: { errMsg: 'unknown is not supported.' },
			},
		}])
	})

	it('uses updated id and data when an update supplies an unsupported type', async () => {
		const props = reactive({ 'id': 'open', 'data-test-id': 7, 'type': '', 'binderror': 'failed' })
		mount(OpenData, props)
		Object.assign(props, { 'id': 'invalid', 'data-test-id': 8, 'type': 'unknown' })
		await nextTick()

		expect(events()).toMatchObject([{
			methodName: 'failed',
			event: {
				currentTarget: { id: 'invalid', dataset: { testId: 8 } },
				target: { id: 'invalid', dataset: { testId: 8 } },
				detail: { errMsg: 'unknown is not supported.' },
			},
		}])
	})

	it.each(['', 'Group title'])('reports group name lookup results for topic %j', (roomTopic) => {
		mount(OpenData, { 'id': 'group', 'data-role': 'group', 'type': 'groupName', 'bindgetgroupname': 'found', 'binderror': 'failed' })
		const invocation = window.__message.send.mock.calls.find(([message]) => message.type === 'componentInvokeAPI')[0]
		const response = Object.freeze({ roomTopic, errMsg: 'getGroupInfoByGId:ok' })
		callbacks.get(invocation.body.callbacks.success)(response)

		const target = { id: 'group', dataset: { role: 'group' } }
		const dispatched = events()
		if (roomTopic) {
			expect(dispatched).toHaveLength(1)
		}
		else {
			expect(dispatched).toHaveLength(2)
			expect(dispatched[0]).toMatchObject({
				methodName: 'failed',
				event: { currentTarget: target, target, detail: { errMsg: 'groupName is empty.' } },
			})
		}
		expect(dispatched.at(-1)).toMatchObject({ methodName: 'found', event: { currentTarget: target, target } })
		expect(dispatched.at(-1).event.detail).toEqual({ errMsg: 'getGroupInfoByGId:ok' })
	})
})
