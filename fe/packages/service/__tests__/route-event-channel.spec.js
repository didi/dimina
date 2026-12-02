import { modDefine } from '@dimina/common'
import { expect, it, vi } from 'vitest'
import router from '../src/core/router'
import '../src/index'

const bridge = globalThis.DiminaServiceBridge
const send = (type, body) => bridge.onMessage({ type, body })
const callback = (id, args) => send('triggerCallback', { id, args })

function openPage(bridgeId, pagePath, eventChannelId, onLoad, kind = 'Page') {
	modDefine(pagePath, () => {
		globalThis.__extraInfo = { path: pagePath, usingComponents: {} }
		globalThis[kind](kind === 'Page' ? { onLoad } : { methods: { onLoad } })
	})
	const query = { source: 'caller' }
	const body = { appId: 'event-test', bridgeId, pagePath, query, eventChannelId }
	send('loadResource', body)
	send('resourceLoaded', body)
	const firstRender = bridge.publish.mock.calls.findLast(([, message]) => message.type === 'firstRender')[1]
	send('pageAttached', { bridgeId, moduleId: firstRender.body.pageId })
	return globalThis.getCurrentPages().at(-1)
}

it('pairs each navigateTo result with its destination before the page onLoad across the bridge', async () => {
	bridge.publish = vi.fn()
	const requests = []
	bridge.invoke = vi.fn((message) => { if (message.body.name === 'navigateTo') requests.push(message.body) })
	vi.spyOn(router, 'getPageInfo').mockReturnValue({ id: 'opener', route: 'pages/source' })
	const success = vi.fn()
	const complete = vi.fn()
	const fromPage = vi.fn()
	const fromSecondPage = vi.fn()
	const once = vi.fn()
	const onceSecond = vi.fn()
	const first = globalThis.wx.navigateTo({ url: '/pages/target?source=caller', success, complete, events: { ready: fromPage } })
	const second = globalThis.wx.navigateTo({ url: '/pages/target-component?source=caller', events: { ready: fromSecondPage } })
	expect(first).toBeUndefined()
	const [{ params: one }, { params: two }] = requests
	expect(one).not.toHaveProperty('events')
	expect(two).not.toHaveProperty('events')
	expect(one.eventChannelId).toEqual(expect.any(String))
	expect(two.eventChannelId).not.toEqual(one.eventChannelId)

	callback(one.success, { errMsg: 'navigateTo:ok' })
	callback(one.complete, { errMsg: 'navigateTo:ok' })
	const result = success.mock.lastCall[0]
	expect(complete).toHaveBeenCalledExactlyOnceWith(result)
	result.eventChannel.emit('early', 1, 'one')
	result.eventChannel.emit('early', 2, 'two')

	const pageTwo = openPage('target-two', 'pages/target-component', two.eventChannelId, function (query) {
		expect(query).toEqual({ source: 'caller' })
		this.getOpenerEventChannel().emit('ready', 'second')
		this.getOpenerEventChannel().once('toSecond', onceSecond)
	}, 'Component')
	const pageOne = openPage('target-one', 'pages/target', one.eventChannelId, function (query) {
		expect(query).toEqual({ source: 'caller' })
		const opening = this.getOpenerEventChannel()
		opening.emit('ready', 'first')
		opening.once('early', once)
	})
	callback(two.success, { errMsg: 'navigateTo:ok' })
	const resolved = await second
	resolved.eventChannel.emit('toSecond', 'matches-second')

	expect(fromPage).toHaveBeenCalledExactlyOnceWith('first')
	expect(fromSecondPage).toHaveBeenCalledExactlyOnceWith('second')
	expect(once).toHaveBeenCalledExactlyOnceWith(1, 'one')
	expect(onceSecond).toHaveBeenCalledExactlyOnceWith('matches-second')
	const off = vi.fn()
	const kept = vi.fn()
	result.eventChannel.on('listen', off)
	result.eventChannel.on('listen', kept)
	result.eventChannel.off('listen', off)
	pageOne.getOpenerEventChannel().emit('listen', 'value')
	result.eventChannel.off('listen')
	pageOne.getOpenerEventChannel().emit('listen', 'removed')
	expect(off).not.toHaveBeenCalled()
	expect(kept).toHaveBeenCalledExactlyOnceWith('value')
	expect(pageTwo.getOpenerEventChannel()).not.toBe(pageOne.getOpenerEventChannel())
	vi.restoreAllMocks()
})

it.each(['fail', 'pageUnload', 'resourceLoadFailed'])('discards the channel when the destination ends with %s before startup', (type) => {
	bridge.publish = vi.fn()
	vi.spyOn(router, 'getPageInfo').mockReturnValue({ id: 'opener', route: 'pages/source' })
	const failed = vi.fn()
	const complete = vi.fn()
	const received = vi.fn()
	bridge.invoke = vi.fn()
	globalThis.wx.navigateTo({ url: '/pages/missing', fail: failed, complete, events: { stale: received } })
	const { params } = bridge.invoke.mock.lastCall[0].body
	if (type === 'fail') {
		const error = { errMsg: 'navigateTo:fail page "pages/missing" is not found' }
		callback(params.fail, error)
		callback(params.complete, error)
		expect(failed).toHaveBeenCalledExactlyOnceWith(error)
		expect(complete).toHaveBeenCalledExactlyOnceWith(error)
	}
	else {
		callback(params.success, { errMsg: 'navigateTo:ok' })
		callback(params.complete, { errMsg: 'navigateTo:ok' })
		vi.spyOn(console, 'error').mockImplementation(() => {})
		send(type, { bridgeId: 'canceled', pagePath: 'pages/missing', eventChannelId: params.eventChannelId })
	}
	const replacement = openPage(`replacement-${type}`, `pages/replacement-${type}`, params.eventChannelId, function () {
		this.getOpenerEventChannel().emit('stale', 'discarded')
	})
	expect(replacement.getOpenerEventChannel()).toBeDefined()
	expect(received).not.toHaveBeenCalled()
	vi.restoreAllMocks()
})
