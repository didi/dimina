import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import vm from 'node:vm'

const require = createRequire(new URL('../../fe/packages/compiler/package.json', import.meta.url))
const { transformSync } = require('esbuild')
const root = new URL('../dimina/src/main/ets/', import.meta.url)

function load(path, dependencies, globals = {}) {
  const source = readFileSync(new URL(path, root), 'utf8')
  const { code } = transformSync(source, { loader: 'ts', format: 'cjs', target: 'es2022' })
  const module = { exports: {} }
  vm.runInNewContext(code, {
    module, exports: module.exports, Sendable: value => value, ...globals,
    require(name) {
      assert.ok(name in dependencies, `Unexpected dependency: ${name}`)
      return dependencies[name]
    },
  })
  return module.exports
}

const messages = load('Service/DMPSendableObjects.ets', {})
const barrier = load('Service/DMPWorkerFlushBarrier.ets', {})
const realInterceptor = load('HttpManager/DMPNetworkInterceptor.ts', {})
const log = { d() {}, e() {} }
const virtualFiles = { DMPVirtualFileConfig: { configure() {}, getPrefix: () => 'difile://' } }

function timers() {
  let next = 0
  const pending = new Map()
  return {
    pending,
    setTimeout(callback) { pending.set(++next, callback); return next },
    clearTimeout(id) { pending.delete(id) },
  }
}

async function fixture(appIndex, intercept) {
  const workerTimers = timers()
  const workerMessages = []
  const hostMessages = []
  let resolveRequest
  const port = { postMessage: message => workerMessages.push(structuredClone(message)) }
  class ThreadWorker {
    registerGlobalCallObject() {}
    postMessage(message) { hostMessages.push(structuredClone(message)) }
    postMessageWithSharedSendable(message) { this.postMessage(message) }
    terminate() {}
  }
  const common = {
    '../EventTrack/DMPLogger': { DMPLogger: log },
    '../EventTrack/Tags': { Tags: {} },
    '../Bundle/Util/DMPFileUrlConvertor': virtualFiles,
    '../Utils/DMPMap': {},
    './DMPSendableObjects': messages,
  }
  load('Service/DMPWorker.ets', {
    ...common,
    '@kit.ArkTS': { worker: { workerPort: port } },
    '@kit.BasicServicesKit': {},
    '../Bridges/DMPTSUtil': {},
    '../Bridges/DMPWorkerModuleManager': { DMPWorkerModuleManager: class {
      constructor(_app, resolve) { resolveRequest = resolve }
      dispose() {}
    } },
    './DMPJSEngine': { DMPJSEngine: class {
      initWithWorker() {}
      destroy() {}
    } },
    '../Utils/DMPContextUtils': { DMPWorkerContext: { sharedInstance: () => ({}) } },
  }, workerTimers)
  const { DMPWorkerWrapper } = load('Service/DMPWorkerWrapper.ets', {
    ...common,
    '@kit.ArkTS': { worker: { ThreadWorker } },
    '../DApp/DMPApp': { DMPApp: { context: {} } },
    '../DApp/DMPAppManager': {},
    '../EventTrack/DMPRuntimeDiagnostics': { DMPRuntimeDiagnostics: {} },
    '../HttpManager/DMPNetworkInterceptor': realInterceptor,
    '../Utils/DMPContextUtils': { DMPContextUtils: {} },
    './DMPChannelProxyNext': {},
    './DMPWorkerCaller': { DMPWorkerCaller: class {} },
    './DMPWorkerFlushBarrier': barrier,
  }, timers())
  const wrapper = new DMPWorkerWrapper(appIndex, '', undefined, intercept)
  await wrapper.initEngine(appIndex)
  await wrapper.updateWorkerAppData(new messages.WorkerAppData())
  const init = hostMessages.shift()
  await port.onmessage({ data: init })
  await port.onmessage({ data: hostMessages.shift() })
  return {
    init, workerMessages, hostMessages, workerTimers, resolveRequest,
    handleOnHost: message => wrapper.w.onmessage({ data: message }),
    handleOnWorker: message => port.onmessage({ data: message }),
    destroy: () => wrapper.destroy(),
  }
}

const request = url => ({ api: 'request', method: 'GET', url, headers: { Accept: 'application/json' } })

test('network policy replies on the native Worker port reach the correct app and request', async () => {
  const a = await fixture(1, input => ({ headers: { Authorization: `auth-a-${input.url}` } }))
  const b = await fixture(2, input => ({ headers: { Authorization: `auth-b-${input.url}` } }))
  assert.equal(a.init.networkInterceptionEnabled, true)
  assert.equal('networkInterceptor' in a.init, false)

  const first = a.resolveRequest(request('https://one.example'))
  const second = a.resolveRequest(request('https://two.example'))
  const other = b.resolveRequest(request('https://one.example'))
  assert.notEqual(a.workerMessages[0].requestId, a.workerMessages[1].requestId)
  assert.equal(a.workerMessages[0].requestId, b.workerMessages[0].requestId)
  assert.equal(a.workerMessages[0].type, 'networkIntercept')
  assert.equal(a.hostMessages.length, 0)
  a.handleOnHost(a.workerMessages[1])
  b.handleOnHost(b.workerMessages[0])
  a.handleOnHost(a.workerMessages[0])
  assert.equal(a.hostMessages[0].command, 'networkInterceptResult')
  await a.handleOnWorker(a.hostMessages[0])
  await b.handleOnWorker(b.hostMessages[0])
  await a.handleOnWorker(a.hostMessages[1])

  assert.equal((await first).headers.Authorization, 'auth-a-https://one.example')
  assert.equal((await second).headers.Authorization, 'auth-a-https://two.example')
  assert.equal((await other).headers.Authorization, 'auth-b-https://one.example')
  assert.equal(a.workerTimers.pending.size + b.workerTimers.pending.size, 0)
})

test('unconfigured apps do not install a Worker network policy resolver', async () => {
  const app = await fixture(1)
  assert.equal(app.init.networkInterceptionEnabled, false)
  assert.equal(app.resolveRequest, undefined)
  assert.deepEqual(app.workerMessages, [])
})

test('host exceptions, expired requests and runtime teardown deny without sending private errors', async () => {
  let intercepted = 0
  const app = await fixture(1, () => {
    intercepted++
    throw new Error('private-host-credential')
  })
  const failure = app.resolveRequest(request('https://one.example'))
  app.handleOnHost(app.workerMessages.shift())
  const reply = app.hostMessages.shift()
  assert.equal(reply.result, 'null')
  await app.handleOnWorker(reply)
  assert.equal(await failure, null)

  const timedOut = app.resolveRequest(request('https://one.example'))
  const expired = app.workerMessages.shift()
  expired.deadline = 0
  app.handleOnHost(expired)
  assert.deepEqual(app.hostMessages, [])
  app.workerTimers.pending.values().next().value()
  assert.equal(await timedOut, null)

  const interrupted = app.resolveRequest(request('https://one.example'))
  await app.destroy()
  app.handleOnHost(app.workerMessages.shift())
  await app.handleOnWorker(app.hostMessages.shift())
  assert.equal(await interrupted, null)
  assert.deepEqual(app.hostMessages, [])
  assert.equal(app.workerTimers.pending.size, 0)
  assert.equal(intercepted, 1)
})

test('real DMPNetworkInterceptor enforces URL, method, plain-object, and header security rules on HTTP', () => {
  const { interceptNetworkRequest } = realInterceptor
  const allow = (options = {}) => () => options

  assert.equal(interceptNetworkRequest(allow(), { api: 'request', url: 'wss://api.example.com', method: 'GET', headers: {} }), null)
  assert.equal(interceptNetworkRequest(allow(), { api: 'connectSocket', url: 'https://api.example.com', method: 'GET', headers: {} }), null)
  assert.equal(interceptNetworkRequest(allow(), { api: 'request', url: 'https://user@api.example.com', method: 'GET', headers: {} }), null)
  assert.equal(interceptNetworkRequest(allow(), { api: 'request', url: 'https://api.example.com:0/x', method: 'GET', headers: {} }), null)
  assert.equal(interceptNetworkRequest(allow(), { api: 'request', url: 'https://api.example.com:65536/x', method: 'GET', headers: {} }), null)
  assert.equal(interceptNetworkRequest(allow(), { api: 'request', url: 'https://api.example.com/a\\b', method: 'GET', headers: {} }), null)
  assert.equal(interceptNetworkRequest(allow(), { api: 'request', url: 'https://api.example.com', method: 'CONNECT', headers: {} }), null)
  assert.equal(interceptNetworkRequest(allow(), { api: 'request', url: 'https://api.example.com', method: 'TRACE', headers: {} }), null)
  assert.equal(interceptNetworkRequest(async () => ({}), { api: 'request', url: 'https://api.example.com', method: 'GET', headers: {} }), null)
  // Non-plain objects such as Map must fail closed instead of allowing zero injected headers.
  assert.equal(interceptNetworkRequest(() => ({ headers: new Map([['Authorization', 'Bearer x']]) }), {
    api: 'request', url: 'https://api.example.com', method: 'GET', headers: {},
  }), null)
  assert.equal(interceptNetworkRequest(() => new Map(), {
    api: 'request', url: 'https://api.example.com', method: 'GET', headers: {},
  }), null)
  // Non-ASCII header values must be rejected consistently across HTTP and WebSocket.
  assert.equal(interceptNetworkRequest(allow({ headers: { 'X-Token': 'héllo' } }), {
    api: 'request', url: 'https://api.example.com', method: 'GET', headers: {},
  }), null)

  const approved = interceptNetworkRequest(
    allow({ headers: { Authorization: 'Bearer host', Host: 'spoof.example' } }),
    { api: 'request', url: 'https://api.example.com:443/v1', method: 'post', headers: { authorization: 'mini', 'Transfer-Encoding': 'chunked' } },
  )
  assert.deepEqual(structuredClone(approved), {
    api: 'request', url: 'https://api.example.com:443/v1', method: 'POST', headers: { Authorization: 'Bearer host' },
  })
})
