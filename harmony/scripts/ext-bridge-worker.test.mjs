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
  vm.runInNewContext(code, { module, exports: module.exports, require: name => {
    assert.ok(name in dependencies, `Unexpected dependency: ${name}`)
    return dependencies[name]
  } })
  return module.exports
}

test('forwards a custom module request past the Worker API with the same name', async () => {
  const { DMPMap } = load('Utils/DMPMap.ts', { '@kit.ArkTS': {} })
  const util = load('Bridges/DMPTSUtil.ts', { '../Utils/DMPMap': { DMPMap }, '@kit.ArkTS': {} })
  let invoke
  const workerCalls = []
  const hostCalls = []
  const requestModule = { request(params) { workerCalls.push(params); return 'worker' } }
  const port = {
    callGlobalCallObjectMethod(...args) { hostCalls.push(args); return 'host' },
  }
  load('Service/DMPWorker.ets', {
    '@kit.BasicServicesKit': {}, '@kit.ArkTS': { worker: { workerPort: port } },
    '../Bridges/DMPTSUtil': util, '../Utils/DMPMap': { DMPMap },
    '../Bridges/DMPWorkerModuleManager': { DMPWorkerModuleManager: class {
      getModuleObjectByMethodNameAndModuleName(name) { return name === 'request' ? requestModule : null }
    } },
    '../EventTrack/DMPLogger': { DMPLogger: { d() {}, e() {} } }, '../EventTrack/Tags': { Tags: {} },
    './DMPJSEngine': { DMPJSEngine: class { initWithWorker(owner, callback) { invoke = callback } } },
    './DMPSendableObjects': {}, '../Utils/DMPContextUtils': { DMPWorkerContext: { sharedInstance: () => ({}) } },
    '../Bundle/Util/DMPFileUrlConvertor': { DMPVirtualFileConfig: { configure() {} } },
  })
  await port.onmessage({ data: { command: 'init', appIndex: 7 } })
  await port.onmessage({ data: { command: 'updateWorkerAppData', payload: { appData: {} } } })

  const run = params => invoke(1, 0, JSON.stringify({ type: 'invokeAPI', target: 'container', body: { name: 'request', params } }))
  const extension = { module: 'TestDeviceModule', data: { from: 'mini-program' }, success: 'success', fail: 'fail' }
  assert.equal(run(extension), 'host')
  assert.deepEqual(JSON.parse(JSON.stringify(hostCalls)), [
    ['caller', 'toContainer', 0, 'invokeAPI', { name: 'request', params: extension }, 'container', 7],
  ])
  assert.equal(workerCalls.length, 0)

  assert.equal(run({ url: 'https://example.com' }), 'worker')
  for (const module of ['DMPContainerBridgesModule', 'DMServiceBridgeModule', 'DMWebViewBridgeModule']) {
    assert.equal(run({ module, data: {} }), 'worker')
  }
  assert.equal(workerCalls.length, 4)
  assert.equal(hostCalls.length, 1)
})
