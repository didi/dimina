import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import vm from 'node:vm'

const require = createRequire(new URL('../../fe/packages/compiler/package.json', import.meta.url))
const { transformSync } = require('esbuild')
const root = new URL('../dimina/src/main/ets/', import.meta.url)

function load(path, dependencies) {
  const { code } = transformSync(fs.readFileSync(new URL(path, root), 'utf8'), {
    loader: 'ts', format: 'cjs', target: 'es2022',
  })
  const module = { exports: {} }
  vm.runInNewContext(code, { Promise, module, exports: module.exports, require: name => {
    assert.ok(name in dependencies, `Unexpected dependency: ${name}`)
    return dependencies[name]
  } })
  return module.exports
}

async function bridgeFixture(modules = ['TestDeviceModule']) {
  const { DMPMap } = load('Utils/DMPMap.ts', { '@kit.ArkTS': {} })
  const util = load('Bridges/DMPTSUtil.ts', { '../Utils/DMPMap': { DMPMap }, '@kit.ArkTS': {} })
  const logger = { DMPLogger: { d() {}, e() {} } }
  const tags = { Tags: {} }
  const diagnostics = { DMPRuntimeDiagnostics: { beginCall() {}, recordCall() {} } }
  const workerCalls = []
  const nativeCalls = []
  const extensionCalls = []
  const cancellations = []
  const callbacks = []
  const requestModule = {
    request(params) { workerCalls.push(structuredClone(params.toJSON())); return 'worker' },
    dispatchFileSystemManager(_name, params) { return this.request(params) },
  }
  function succeed(callback) {
    callback(new DMPMap({ ok: true }), util.DMPBridgeCallbackType.Success)
    callback(new DMPMap(), util.DMPBridgeCallbackType.Complete)
  }
  const networkModule = {
    async navigateToMiniProgram(params, callback) {
      await Promise.resolve()
      if (params.get('appId')) {
        succeed(callback)
      } else {
        callback(new DMPMap(), util.DMPBridgeCallbackType.Fail)
        callback(new DMPMap(), util.DMPBridgeCallbackType.Complete)
      }
    },
    getNetworkType(params, callback) {
      nativeCalls.push(structuredClone(params.toJSON()))
      succeed(callback)
      return 'builtin'
    },
    canIUse(params, callback) { return this.getNetworkType(params, callback) },
  }
  const extTypes = load('Bridges/DMPExtModuleHandler.ets', { '../Utils/DMPMap': { DMPMap } })
  const ext = load('Bridges/DMPContainerBridgesModule+Ext.ets', {
    '../Utils/DMPMap': { DMPMap }, './DMPTSUtil': util, './DMPExtModuleHandler': extTypes,
    './DMPContainerBridgesModule': { DMPContainerBridgesModule: class {} },
    '../EventTrack/DMPLogger': logger, '../EventTrack/Tags': tags,
  })
  const handlers = new Map(modules.map(name => [name, (event, data, callback) => {
    data.set('_verified', true)
    delete data.toJSON()._verified
    extensionCalls.push({ event, data: structuredClone(data.toJSON()), name })
    callback.onSuccess(new DMPMap({ ok: true }))
    if (event === 'onStatusChange') return () => cancellations.push(event)
  }]))
  const app = {
    appIndex: 7,
    appConfig: { appId: 'test-app' },
    appModuleManager: {
      getExtBridgeModule: () => extensionModule,
      getModuleObjectByMethodNameAndModuleName: (name, module) =>
        ['getNetworkType', 'canIUse', 'navigateToMiniProgram'].includes(name) && module === 'DMPContainerBridgesModule' ? networkModule : null,
    },
    service: { fromContainerNext: data => callbacks.push(data.get('body').id) },
    render: { fromWebviewNext: data => callbacks.push(data.get('body').id) },
  }
  const extensionModule = modules.length ? new ext.DMPContainerBridgesModuleExt(app, handlers) : null
  // Wire the real bridge, container and channel classes through their cyclic imports.
  const channel = {}
  const bridges = load('Bridges/DMPBridges.ets', {
    './DMPTSUtil': util, '../EventTrack/DMPRuntimeDiagnostics': diagnostics,
    '../Utils/DMPMap': { DMPMap }, '../Service/DMPChannelProxyNext': channel,
    '../EventTrack/DMPLogger': logger, '../EventTrack/Tags': tags,
    './DMPContainerBridgesModule+Ext': ext,
  })
  const container = load('Container/DMPContainer.ets', {
    '../Bridges/DMPTSUtil': util, './DMPEmbeddedHost': {},
    '../Bridges/DMPBridges': bridges, '../EventTrack/DMPRuntimeDiagnostics': diagnostics,
    '../Service/DMPChannelProxyNext': channel, '../Utils/DMPMap': { DMPMap },
    '../Utils/DMPContextUtils': {}, '../Utils/DMPHostEnvBuilder': {},
  })
  Object.assign(channel, load('Service/DMPChannelProxyNext.ets', {
    '../DApp/DMPAppManager': { DMPAppManager: { sharedInstance: () => ({ getApp: () => app }) } },
    '../DApp/config/DMPLaunchConfig': {}, '../EventTrack/DMPLogger': logger,
    '../EventTrack/DMPRuntimeDiagnostics': diagnostics, '../Utils/DMPMap': { DMPMap },
    '../Container/DMPContainer': container, '../EventTrack/Tags': tags,
  }))
  app.container = new container.DMPContainer(app)
  const { DMPWorkerCaller } = load('Service/DMPWorkerCaller.ets', {
    './DMPChannelProxyNext': channel, '../Utils/DMPMap': { DMPMap },
  })
  const caller = new DMPWorkerCaller()
  const port = {
    callGlobalCallObjectMethod(receiver, method, _timeout, ...args) {
      assert.equal(receiver, 'caller')
      return structuredClone(caller[method](...args))
    },
  }
  let invoke
  load('Service/DMPWorker.ets', {
    '@kit.BasicServicesKit': {}, '@kit.ArkTS': { worker: { workerPort: port } },
    '../Bridges/DMPTSUtil': util, '../Utils/DMPMap': { DMPMap },
    '../Bridges/DMPWorkerModuleManager': { DMPWorkerModuleManager: class {
      getModuleObjectByMethodNameAndModuleName(name) {
        return name === 'request' || name === 'FileSystemManager.readFileSync' ? requestModule : null
      }
    } },
    '../EventTrack/DMPLogger': logger, '../EventTrack/Tags': tags,
    './DMPJSEngine': { DMPJSEngine: class { initWithWorker(owner, callback) { invoke = callback } } },
    './DMPSendableObjects': {}, '../Utils/DMPContextUtils': { DMPWorkerContext: { sharedInstance: () => ({}) } },
    '../Bundle/Util/DMPFileUrlConvertor': { DMPVirtualFileConfig: { configure() {} } },
  })
  await port.onmessage({ data: { command: 'init', appIndex: 7 } })
  await port.onmessage({ data: { command: 'updateWorkerAppData', payload: { appData: {} } } })

  const run = (name, params, extBridge, target = 'container') => invoke(1, 0, JSON.stringify({
    type: 'invokeAPI', target, body: { name, params, extBridge, bridgeId: 1 },
  }))
  return { run, workerCalls, nativeCalls, extensionCalls, callbacks, cancellations }
}

const extension = {
  module: 'TestDeviceModule', data: { from: 'mini-program' }, success: 'success', fail: 'fail', complete: 'complete',
}
const nativeAliases = ['DMPContainerBridgesModule', 'DMServiceBridgeModule', 'DMWebViewBridgeModule']

test('cancels extension subscriptions by evtId without registering another listener', async () => {
  const { run, callbacks, cancellations, extensionCalls } = await bridgeFixture()
  const evtId = 'TestDeviceModule_onStatusChange'
  run(evtId, { evtId, success: 'ext:1' })
  run(evtId, { evtId })
  run(evtId, { evtId })
  assert.deepEqual(cancellations, ['onStatusChange'])
  run(evtId, { evtId, success: 'ext:2' })
  run(evtId, { evtId })
  assert.deepEqual(callbacks, ['ext:1', 'ext:2'])
  assert.deepEqual(cancellations, ['onStatusChange', 'onStatusChange'])
  assert.equal(extensionCalls.length, 2)
})

test('forwards explicit extension events past a matching Worker API and returns host callbacks', async () => {
  const { run, workerCalls, extensionCalls, callbacks } = await bridgeFixture()
  run('request', extension, true)
  assert.deepEqual(extensionCalls, [{ event: 'request', name: extension.module, data: extension.data }])
  assert.deepEqual(callbacks, ['success', 'complete'])
  assert.deepEqual(workerCalls, [])
})

test('keeps ordinary requests in the Worker when their options contain a business module', async () => {
  const { run, workerCalls, extensionCalls } = await bridgeFixture()
  const params = { url: 'https://example.com', module: extension.module }
  assert.equal(run('request', params, false), 'worker')
  assert.deepEqual(workerCalls, [params])
  assert.deepEqual(extensionCalls, [])
})

test('keeps async navigation on the UI thread and delivers both callbacks through the Worker', async () => {
  const { run, callbacks } = await bridgeFixture()
  const params = { success: 'success', fail: 'fail', complete: 'complete' }
  assert.deepEqual(run('navigateToMiniProgram', { ...params, appId: 'guest' }), {})
  assert.deepEqual(callbacks, [])
  await Promise.resolve()
  assert.deepEqual(callbacks, ['success', 'complete'])
  assert.deepEqual(run('navigateToMiniProgram', params), {})
  await Promise.resolve()
  assert.deepEqual(callbacks, ['success', 'complete', 'fail', 'complete'])
})

test('passes business module options intact to main-thread builtins', async () => {
  const { run, nativeCalls, extensionCalls, callbacks } = await bridgeFixture()
  assert.equal(run('getNetworkType', extension, false), 'builtin')
  assert.deepEqual(nativeCalls, [extension])
  assert.deepEqual(extensionCalls, [])
  assert.deepEqual(callbacks, ['success', 'complete'])
})

test('keeps legacy and native aliases on their original routes', async () => {
  const { run, workerCalls, extensionCalls, callbacks } = await bridgeFixture()
  assert.equal(run('request', { url: 'https://example.com' }), 'worker')
  assert.equal(run('request', extension), 'worker')
  for (const module of nativeAliases) {
    assert.equal(run('request', { module, data: {} }), 'worker')
  }
  assert.equal(workerCalls.length, 5)

  run('getDeviceInfo', extension)
  run('getDeviceInfo', extension, undefined, 'webview')
  assert.deepEqual(extensionCalls, Array.from({ length: 2 }, () => ({
    event: 'getDeviceInfo', name: extension.module, data: extension.data,
  })))
  assert.deepEqual(callbacks, ['success', 'complete', 'success', 'complete'])
})

test('uses the registered extension module verbatim for aliases and builtin event names', async () => {
  const { run, workerCalls, nativeCalls, extensionCalls, callbacks } = await bridgeFixture(nativeAliases)
  const events = ['request', 'canIUse', 'FileSystemManager.readFileSync']
  for (const [index, module] of nativeAliases.entries()) {
    run(events[index], { ...extension, module }, true)
  }
  assert.deepEqual(extensionCalls, nativeAliases.map((name, index) => ({ event: events[index], name, data: extension.data })))
  assert.deepEqual(callbacks, Array.from({ length: 3 }, () => ['success', 'complete']).flat())
  assert.deepEqual(workerCalls, [])
  assert.deepEqual(nativeCalls, [])
})

test('fails missing explicit extension modules without invoking a same-named builtin', async () => {
  const { run, workerCalls, nativeCalls, extensionCalls, callbacks } = await bridgeFixture()
  run('request', { ...extension, module: 'MissingModule' }, true)
  run('getNetworkType', { ...extension, module: 'DMWebViewBridgeModule' }, true)
  assert.deepEqual(callbacks, ['fail', 'complete', 'fail', 'complete'])
  assert.deepEqual(workerCalls, [])
  assert.deepEqual(nativeCalls, [])
  assert.deepEqual(extensionCalls, [])
})

test('fails an explicit extension call when no extension modules are installed', async () => {
  const { run, workerCalls, callbacks } = await bridgeFixture([])
  run('request', { ...extension, module: undefined }, true)
  assert.deepEqual(callbacks, ['fail', 'complete'])
  assert.deepEqual(workerCalls, [])
})

test('prioritizes main-thread builtins over params.module on legacy unmarked calls', async () => {
  const { run, nativeCalls, extensionCalls, callbacks } = await bridgeFixture()
  const businessParams = { module: 'Checkout', orderId: 'o1', success: 's', complete: 'c' }
  assert.equal(run('getNetworkType', extension), 'builtin')
  assert.equal(run('getNetworkType', businessParams), 'builtin')
  assert.deepEqual(nativeCalls, [extension, businessParams])
  assert.deepEqual(extensionCalls, [])
  assert.deepEqual(callbacks, ['success', 'complete', 's', 'c'])
})

test('forwards extBridge flag on webview target and guards primitive extension data', async () => {
  const { run, nativeCalls, extensionCalls, callbacks } = await bridgeFixture()
  run('getNetworkType', { ...extension, module: 'MissingModule' }, true, 'webview')
  assert.equal(run('getNetworkType', extension, false, 'webview'), 'builtin')
  run('getDeviceInfo', { ...extension, data: 'primitive-payload' }, true)
  // Non-boolean extBridge must normalize to legacy semantics rather than explicit true.
  assert.equal(run('getNetworkType', extension, 'true'), 'builtin')
  assert.deepEqual(nativeCalls, [extension, extension])
  assert.deepEqual(extensionCalls, [{ event: 'getDeviceInfo', name: extension.module, data: {} }])
  assert.deepEqual(callbacks, ['fail', 'complete', 'success', 'complete', 'success', 'complete', 'success', 'complete'])
})
