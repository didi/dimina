import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import vm from 'node:vm'

const require = createRequire(new URL('../../fe/packages/compiler/package.json', import.meta.url))
const { transformSync } = require('esbuild')

function load(file, dependencies) {
  const path = new URL('../dimina/src/main/ets/' + file, import.meta.url)
  const { code } = transformSync(readFileSync(path, 'utf8'), { loader: 'ts', format: 'cjs', target: 'es2022' })
  const module = { exports: {} }
  vm.runInNewContext(code, { module, exports: module.exports, require(name) {
    assert.ok(name in dependencies, name)
    return dependencies[name]
  } })
  return module.exports
}

const map = load('Utils/DMPMap.ts', { '@kit.ArkTS': {} })
const util = load('Bridges/DMPTSUtil.ts', { '../Utils/DMPMap': map, '@kit.ArkTS': {} })

function fixture() {
  const subscriptions = []
  const events = []
  let cancellations = 0
  const network = {
    subscribe(options) { subscriptions.push(options) },
    unsubscribe() { cancellations++ },
  }
  const { DMPContainerBridgesModuleNetwork } = load('Bridges/Network/DMPContainerBridgesModule+Network.ets', {
    '../DMPContainerBridgesModule': { DMPContainerBridgesModule: class {} },
    '../DMPTSUtil': util, '../../Utils/DMPMap': map, '@system.network': network,
  })
  const host = new DMPContainerBridgesModuleNetwork()
  const on = callbackId => host.onNetworkStatusChange(new map.DMPMap({ callbackId }), (data, phase) => {
    events.push([callbackId, phase, data.getString('networkType')])
  })
  const off = callbackId => host.offNetworkStatusChange(new map.DMPMap({ callbackId }))
  return { host, network, on, off, subscriptions, events, cancellations: () => cancellations }
}

test('delayed network status callbacks cannot publish into or clear a replacement subscription', () => {
  const { on, off, subscriptions, events, cancellations } = fixture()
  on('old')
  off('old')
  on('active')
  subscriptions[0].success({ type: 'wifi' })
  subscriptions[0].fail()
  subscriptions[1].success({ type: '5G' })
  assert.deepEqual(events, [['active', util.DMPBridgeCallbackType.Success, '5g']])
  off('active')
  assert.equal(cancellations(), 2)
})

test('a failed or disposed network subscription cannot notify listeners registered later', () => {
  const { host, on, off, subscriptions, events, cancellations } = fixture()
  on('first')
  subscriptions[0].fail()
  on('second')
  host.dispose()
  on('third')
  on('fourth')
  off('third')
  subscriptions[0].success({ type: 'wifi' })
  subscriptions[1].fail()
  subscriptions[2].success({ type: 'none' })
  assert.deepEqual(events, [
    ['first', util.DMPBridgeCallbackType.Fail, undefined],
    ['fourth', util.DMPBridgeCallbackType.Success, 'none'],
  ])
  host.dispose()
  assert.equal(cancellations(), 2)
})

test('a synchronous network registration error releases the slot for a retry', () => {
  const { network, on, off, subscriptions, events, cancellations } = fixture()
  const subscribe = network.subscribe
  network.subscribe = () => { throw new Error('network unavailable') }
  on('failed')
  network.subscribe = subscribe
  on('retry')
  assert.equal(subscriptions.length, 1)
  subscriptions[0].success({ type: 'wifi' })
  off('retry')
  assert.equal(cancellations(), 1)
  assert.deepEqual(events, [
    ['failed', util.DMPBridgeCallbackType.Fail, undefined],
    ['retry', util.DMPBridgeCallbackType.Success, 'wifi'],
  ])
})
