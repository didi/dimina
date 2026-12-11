import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import vm from 'node:vm'

const require = createRequire(new URL('../../fe/packages/compiler/package.json', import.meta.url))
const { transformSync } = require('esbuild')
const root = new URL('../dimina/src/main/ets/', import.meta.url)

function load(path, dependencies = {}) {
  const source = readFileSync(new URL(path, root), 'utf8')
  const { code } = transformSync(source, { loader: 'ts', format: 'cjs', target: 'es2022' })
  const module = { exports: {} }
  vm.runInNewContext(code, {
    module, exports: module.exports, console, Error, ArrayBuffer,
    require(name) {
      assert.ok(name in dependencies, `Unexpected dependency: ${name}`)
      return dependencies[name]
    },
  })
  return module.exports
}

const ark = { ArrayList: class {} }
const mapModule = load('Utils/DMPMap.ts', { '@kit.ArkTS': ark })
const bridgeModule = load('Bridges/DMPTSUtil.ts', { '@kit.ArkTS': ark, '../Utils/DMPMap': mapModule })
const interceptorModule = load('HttpManager/DMPNetworkInterceptor.ts')
const { DMPMap } = mapModule
const { Success, Fail, Complete } = bridgeModule.DMPBridgeCallbackType
const target = 'wss://allowed.example/socket'
const secret = 'Bearer fixture-host-secret'

function fixture({ makeTransport = createTransport } = {}) {
  const stockDials = []
  const trustedDials = []
  const events = []
  const logs = []
  const { DMPWebSocketManager } = load('Bridges/Network/DMPWebSocketManager.ts', {
    '@kit.NetworkKit': { webSocket: { createWebSocket: () => createTransport(stockDials) } },
    '../../Utils/DMPMap': mapModule,
    '../DMPTSUtil': bridgeModule,
    '../../HttpManager/DMPNetworkInterceptor': interceptorModule,
  })
  const manager = new DMPWebSocketManager()
  manager.setSchedulerForTest({ schedule: () => 1, cancel() {}, now: () => 0 })
  manager.setProductionEmitter((appIndex, callbackId, payload) => {
    events.push({ appIndex, callbackId, payload: structuredClone(payload) })
  })
  const log = (_tag, message) => logs.push(message)
  manager.setProductionLogger({ d: log, e: log })

  const callbacks = []
  const capture = (payload, phase) => callbacks.push({ payload: structuredClone(payload.toObject()), phase })
  let trustedClients = 0
  return {
    manager, callbacks, events, logs, stockDials, trustedDials,
    trustedClients: () => trustedClients,
    factory() { trustedClients++; return makeTransport(trustedDials) },
    connect(interceptor, factory, url = target) {
      manager.connectSocket('app', 7, '1', new DMPMap({
        socketId: 'socket', url, header: { authorization: 'mini-program-value', 'X-App': 'fixture' },
        protocols: ['chat', 'notifications'],
      }), capture, interceptor, factory)
    },
    close() { manager.closeSocket('app', new DMPMap({ socketId: 'socket' }), capture) },
    dispose() { manager.disposeOwner('app') },
    on(event) {
      manager.onSocketEvent(event, 'app', new DMPMap({ socketId: 'socket', callback: event }), () => {})
    },
  }
}

function createTransport(dials, error) {
  const handlers = new Map()
  return {
    on(type, callback) { handlers.set(type, callback) },
    off(type) { handlers.delete(type) },
    connect(url, options, callback) {
      dials.push({ url, options: structuredClone(options) })
      callback(error, !error)
      if (!error) {
        handlers.get('headerReceive')?.({ 'x-server': 'fixture' })
        handlers.get('open')?.(null, {})
      }
    },
    close(_options, callback) { callback(null, true) },
  }
}

function assertDenied(app, message) {
  assert.deepEqual(app.callbacks, [Fail, Complete].map(phase => ({ phase, payload: { errMsg: message } })))
  assert.equal(app.trustedClients(), 0)
  assert.deepEqual(app.stockDials, [])
  assert.deepEqual(app.trustedDials, [])
}

test('without a policy, the original NetworkKit client receives the mini program headers', async () => {
  const app = fixture()
  app.connect(undefined, app.factory)
  await Promise.resolve()

  assert.equal(app.stockDials.length, 1)
  assert.equal(app.stockDials[0].options.header.authorization, 'mini-program-value')
  assert.equal(app.stockDials[0].options.protocol, 'chat, notifications')
  assert.equal(app.trustedClients(), 0)
  assert.deepEqual(app.callbacks.map(call => call.phase), [Success, Complete])
})

test('policy denial, invalid headers, and host exceptions all stop before constructing any client', async () => {
  const notAllowed = request => new URL(request.url).hostname === 'allowed.example' ? {} : null
  const interceptors = [
    [notAllowed, 'wss://blocked.example/socket'],
    [() => ({ headers: { Authorization: 'bad\r\nheader' } }), target],
    [() => { throw new Error(secret) }, target],
  ]
  for (const [interceptor, url] of interceptors) {
    const app = fixture()
    app.connect(interceptor, app.factory, url)
    await Promise.resolve()

    assertDenied(app, 'connectSocket:fail blocked by host network policy')
    assert.doesNotMatch(JSON.stringify(app.logs), /fixture-host-secret/)
  }
})

test('approved requests send the overriding credentials only to the trusted transport', async () => {
  const app = fixture()
  let inspected
  app.connect(request => {
    inspected = structuredClone(request)
    return { headers: { Authorization: secret, Host: 'other.example', 'Sec-WebSocket-Key': 'invalid-key' } }
  }, app.factory)
  app.on('open')
  await Promise.resolve()

  assert.equal(inspected.api, 'connectSocket')
  assert.equal(inspected.method, 'GET')
  assert.equal(inspected.url, target)
  assert.equal(inspected.headers.authorization, 'mini-program-value')
  assert.equal(app.trustedClients(), 1)
  assert.deepEqual(app.stockDials, [])
  assert.equal(app.trustedDials.length, 1)
  const dial = app.trustedDials[0]
  assert.equal(dial.url, target)
  assert.equal(dial.options.protocol, 'chat, notifications')
  assert.equal(dial.options.header['X-App'], 'fixture')
  assert.deepEqual(Object.entries(dial.options.header).filter(([name]) => name.toLowerCase() === 'authorization'),
    [['Authorization', secret]])
  assert.equal(dial.options.header.Host, undefined)
  assert.equal(dial.options.header['Sec-WebSocket-Key'], undefined)
  assert.deepEqual(app.events, [{ appIndex: 7, callbackId: 'open', payload: { header: { 'x-server': 'fixture' } } }])
  assert.doesNotMatch(JSON.stringify([app.callbacks, app.events, app.logs]), /fixture-host-secret/)
})

test('a configured policy fails closed without a trusted socket factory and does not invoke the policy', async () => {
  const app = fixture()
  let invoked = 0
  app.connect(() => {
    invoked++
    return { headers: { Authorization: secret } }
  })
  await Promise.resolve()

  assert.equal(invoked, 0)
  assertDenied(app, 'connectSocket:fail redirect-safe transport required')
})

test('closing the socket task before dial prevents either transport from receiving credentials', async () => {
  const app = fixture()
  app.connect(() => ({ headers: { Authorization: secret } }), app.factory)
  app.close()
  await Promise.resolve()

  assert.equal(app.trustedClients(), 0)
  assert.deepEqual(app.stockDials, [])
  assert.deepEqual(app.trustedDials, [])
  assert.equal(app.callbacks.at(-1).payload.errMsg, 'closeSocket:ok')
})

test('disposing the app during the host callback denies the pending connection', async () => {
  const app = fixture()
  app.connect(() => {
    app.dispose()
    return { headers: { Authorization: secret } }
  }, app.factory)
  await Promise.resolve()

  assertDenied(app, 'connectSocket:fail interrupted')
})

test('disposing the app inside the socket factory closes the new client without dialing', async () => {
  const closes = []
  const app = fixture({
    makeTransport(dials) {
      app.dispose()
      return {
        ...createTransport(dials),
        close(options, callback) {
          closes.push(structuredClone(options))
          callback(null, true)
        },
      }
    },
  })
  app.connect(() => ({ headers: { Authorization: secret } }), app.factory)
  await Promise.resolve()

  assert.equal(app.trustedClients(), 1)
  assert.deepEqual(app.stockDials, [])
  assert.deepEqual(app.trustedDials, [])
  assert.deepEqual(closes, [{ code: 1000, reason: '' }])
})

test('factory and handshake failures report the same sanitized error without stock fallback', async () => {
  const transportFactories = [
    () => { throw new Error(secret) },
    dials => createTransport(dials, new Error(secret)),
  ]
  for (const makeTransport of transportFactories) {
    const app = fixture({ makeTransport })
    app.connect(() => ({ headers: { Authorization: secret } }), app.factory)
    app.on('error')
    await Promise.resolve()

    assert.equal(app.trustedClients(), 1)
    assert.deepEqual(app.stockDials, [])
    assert.deepEqual(app.events, [{ appIndex: 7, callbackId: 'error',
      payload: { errMsg: 'connectSocket:fail WebSocket connection failed' } }])
    assert.doesNotMatch(JSON.stringify([app.callbacks, app.events, app.logs]), /fixture-host-secret/)
  }
})

test('host transport throwing in off() or close() does not suppress onError or abort disposeOwner cleanup', async () => {
  let secondClosed = false
  let index = 0
  const app = fixture({
    makeTransport(dials) {
      index++
      if (index === 1) {
        const base = createTransport(dials, new Error(secret))
        return {
          ...base,
          off() { throw new Error('broken off') },
          close() { throw new Error('broken close') },
        }
      }
      if (index === 2) {
        const base = createTransport(dials)
        return {
          ...base,
          off() { throw new Error('broken off on dispose') },
          close() { throw new Error('broken close on dispose') },
        }
      }
      const base = createTransport(dials)
      return {
        ...base,
        close(_options, cb) { secondClosed = true; cb(null, true) },
      }
    },
  })
  app.connect(() => ({ headers: { Authorization: secret } }), app.factory)
  app.on('error')
  await Promise.resolve()
  assert.equal(app.events.length, 1)
  assert.equal(app.events[0].callbackId, 'error')

  // Open two more sockets where the first throws in off/close during disposeOwner; the second must still close.
  const manager = app.manager
  manager.connectSocket('app', 7, '1', new DMPMap({ socketId: 's1', url: target }), () => {}, () => ({}), app.factory)
  manager.connectSocket('app', 7, '1', new DMPMap({ socketId: 's2', url: target }), () => {}, () => ({}), app.factory)
  await Promise.resolve()
  assert.doesNotThrow(() => app.dispose())
  assert.equal(secondClosed, true)
})

test('re-entrant connectSocket inside host interceptor cannot overwrite an active socketId', async () => {
  const app = fixture()
  app.connect(() => {
    app.manager.connectSocket('app', 7, '1', new DMPMap({ socketId: 'socket', url: target }), () => {}, () => ({}), app.factory)
    return { headers: { Authorization: secret } }
  }, app.factory)
  await Promise.resolve()
  assert.equal(app.callbacks.at(-2).phase, Fail)
  assert.match(app.callbacks.at(-2).payload.errMsg, /invalid socketId/)
})
