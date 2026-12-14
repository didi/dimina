import { afterEach, expect, it, vi } from 'vitest'
import '../src/index'
import runtime from '../src/core/runtime'

const bridgeId = 'web-view-page'
const moduleId = 'page'

function bindWebViews(nodes) {
	const handlers = { onMessage: vi.fn(), onUpdatedMessage: vi.fn() }
	runtime.instances[bridgeId] = { [moduleId]: handlers }
	publishWebViews(nodes)
	return handlers
}

function publishWebViews(nodes) {
	globalThis.DiminaServiceBridge.onMessage({
		type: 'mW',
		body: { bridgeId, nodes: nodes.map(node => ({
			tag: 'web-view', scopeId: moduleId, eventAttr: { message: { bind: 'onMessage' } }, ...node,
		})) },
	})
}

function postMessage(nativeWebViewId, nativeWebViewMountToken, attrs) {
	globalThis.DiminaServiceBridge.onMessage({
		type: 'h5SdkAction',
		body: {
			name: 'h5postMessage', parentWebViewId: bridgeId, moduleId,
			nativeWebViewId,
			nativeWebViewMountToken,
			attrs: { message: 'onMessage', ...attrs },
			params: { data: { params: { data: { hello: true } } } },
		},
	})
}

afterEach(() => {
	delete runtime.instances[bridgeId]
	runtime.wxmlTrees.delete(bridgeId)
})

it('resolves the WebView id and typed dataset when two WebViews share a message handler', async () => {
	const { onMessage } = bindWebViews([
		{ nodeId: 'v:1', id: 'first', nativeId: 'first', nativeMountToken: 'mount-1', dataset: { slot: 1 } },
		{
			nodeId: 'v:2', id: 'second', nativeId: 'second', nativeMountToken: 'mount-2',
			nativeMountStartedAt: Date.now() - 50, dataset: { slot: 2 },
		},
	])
	postMessage('second', 'mount-2')
	await vi.waitFor(() => expect(onMessage).toHaveBeenCalledWith({
		type: 'message',
		target: { id: 'second', dataset: { slot: 2 } },
		currentTarget: { id: 'second', dataset: { slot: 2 } },
		timeStamp: expect.any(Number),
		detail: { data: [{ hello: true }] },
	}))
	expect(onMessage.mock.calls[0][0].timeStamp).toBeGreaterThanOrEqual(50)
})

it('uses the handler and dataset from the latest committed WXML tree', async () => {
	const { onMessage, onUpdatedMessage } = bindWebViews([
		{
			nodeId: 'v:1', id: 'first', nativeId: 'first', nativeMountToken: 'mount-1', dataset: { slot: 'updated' },
			eventAttr: { message: { bind: 'onUpdatedMessage' } },
		},
	])
	postMessage('first', 'mount-1')
	await vi.waitFor(() => expect(onUpdatedMessage).toHaveBeenCalledWith({
		type: 'message',
		target: { id: 'first', dataset: { slot: 'updated' } },
		currentTarget: { id: 'first', dataset: { slot: 'updated' } },
		timeStamp: expect.any(Number),
		detail: { data: [{ hello: true }] },
	}))
	expect(onMessage).not.toHaveBeenCalled()
})

it('drops stale native bindings when incremental updates replace attributes or remove a WebView', () => {
	const node = {
		nodeId: 'v:1', tag: 'web-view', scopeId: moduleId, nativeId: 'checkout',
		nativeMountToken: 'first', eventAttr: { message: { bind: 'onMessage' } },
	}
	bindWebViews([node])
	const binding = token => runtime.getNativeWebViewMessageBinding(bridgeId, moduleId, 'checkout', token)
	expect(binding('first')?.methodName).toBe('onMessage')
	runtime.wxmlTreeUpdated({ bridgeId, changes: [{ ...node, nativeMountToken: 'second', dataset: { step: 2 } }] })
	expect(binding('first')).toBeUndefined()
	expect(binding('second')?.currentTarget.dataset).toEqual({ step: 2 })
	runtime.wxmlTreeUpdated({ bridgeId, changes: [{ nodeId: node.nodeId, tag: node.tag, scopeId: moduleId }] })
	expect(binding('second')).toBeUndefined()
	runtime.wxmlTreeUpdated({ bridgeId, changes: [node] })
	expect(binding('first')?.methodName).toBe('onMessage')
	runtime.wxmlTreeUpdated({ bridgeId, changes: [], order: [] })
	expect(binding('first')).toBeUndefined()
})

it('keeps a delayed message with its host handler when the public id is reused', async () => {
	const { onMessage, onUpdatedMessage } = bindWebViews([
		{ nodeId: 'v:1', id: 'checkout', nativeId: 'checkout', nativeMountToken: 'mount-1', dataset: { old: true } },
	])
	publishWebViews([{
		nodeId: 'v:2', id: 'checkout', nativeId: 'checkout', nativeMountToken: 'mount-2', dataset: { old: false },
		eventAttr: { message: { bind: 'onUpdatedMessage' } },
	}])
	postMessage('checkout', 'mount-1')
	await vi.waitFor(() => expect(onMessage).toHaveBeenCalledWith({ detail: { data: [{ hello: true }] } }))
	expect(onUpdatedMessage).not.toHaveBeenCalled()
})

it('isolates nested datasets across consecutive messages', async () => {
	const { onMessage } = bindWebViews([
		{ nodeId: 'v:1', id: 'first', nativeId: 'first', nativeMountToken: 'mount-1', dataset: { slot: { value: 4 } } },
	])
	const values = []
	onMessage.mockImplementation(({ currentTarget }) => {
		values.push(currentTarget.dataset.slot.value)
		currentTarget.dataset.slot.value = 99
	})
	postMessage('first', 'mount-1')
	postMessage('first', 'mount-1')
	await vi.waitFor(() => expect(values).toEqual([4, 4]))
})

it('keeps legacy messages working without using guest attributes to identify their WebView', async () => {
	const { onMessage } = bindWebViews([
		{ nodeId: 'v:1', id: 'first', nativeId: 'first', nativeMountToken: 'mount-1', dataset: { slot: 1 } },
	])
	postMessage(undefined, undefined, { diminaWebViewId: 'first' })
	await vi.waitFor(() => expect(onMessage).toHaveBeenCalledWith({
		detail: { data: [{ hello: true }] },
	}))
})
