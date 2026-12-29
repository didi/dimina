import { afterEach, expect, it, vi } from 'vitest'
import loader from '../src/core/loader'
import '../src/index'

vi.mock('@dimina/common', async importOriginal => ({ ...await importOriginal(), isWebWorker: true }))

afterEach(() => vi.unstubAllGlobals())

it('retries failed scripts in package order and reuses successful loads in the same worker', () => {
	const main = 'https://example.com/main.js'
	const sub = 'https://example.com/feature.js'
	const send = vi.fn()
	const load = vi.fn()
		.mockImplementationOnce(() => { throw new Error('main unavailable') })
		.mockImplementationOnce(() => globalThis.modDefine('shared', (require, module) => { module.exports = 'ready' }))
		.mockImplementationOnce(() => { throw new Error('feature unavailable') })
	vi.stubGlobal('postMessage', send)
	vi.stubGlobal('importScripts', load)
	const body = {
		appId: 'demo', bridgeId: 'bridge', pagePath: 'feature/home', root: 'sub_feature', loadMainPackage: true,
		resourceUrls: { 'main/logic.js': main, 'sub_feature/logic.js': sub },
	}
	const start = () => globalThis.onmessage({ data: { type: 'loadResource', body } })

	start()
	start()
	const errors = send.mock.calls.map(([msg]) => msg).filter(msg => msg.type === 'serviceResourceLoadFailed')
	expect(errors.map(msg => msg.body.errors[0])).toEqual([
		'Failed to load feature/home (main/logic.js): Error: main unavailable',
		'Failed to load feature/home (sub_feature/logic.js): Error: feature unavailable',
	])

	body.resourceContents = { 'sub_feature/logic.js': "modDefine('feature/home', require => Page({ data: { value: require('shared') } }), {})" }
	start()
	expect(loader.getModuleByPath(body.pagePath).moduleInfo.data.value).toBe('ready')
	body.resourceContents = {}
	start()
	expect(load.mock.calls).toEqual([[main], [main], [sub]])
	expect(send.mock.calls.filter(([msg]) => msg.type === 'serviceResourceLoaded')).toHaveLength(2)
})
