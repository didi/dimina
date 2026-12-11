// Node regression for ArkTS HTTP dispatch; NetworkKit is mocked (no device traffic).
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import http from 'node:http'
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

function fixture(result = '', send, createHttp) {
  const calls = []
  const { DMPMap } = load('Utils/DMPMap.ts', { '@kit.ArkTS': { ArrayList: class {} } })
  const network = { http: {
    RequestMethod: { GET: 'GET', HEAD: 'HEAD', DELETE: 'DELETE', POST: 'POST', PUT: 'PUT', PATCH: 'PATCH', OPTIONS: 'OPTIONS', TRACE: 'TRACE', CONNECT: 'CONNECT' },
    HttpDataType: { STRING: 0, ARRAY_BUFFER: 2 },
    createHttp: createHttp ?? (() => ({ request: async (url, options) => {
      calls.push({ url, options })
      if (send) return send(url, options)
      return { responseCode: 200, header: {}, result }
    }, destroy() {} })),
  } }
  const ark = { util: { Base64Helper: class {
    encodeToStringSync(bytes) { return Buffer.from(bytes).toString('base64') }
    decodeSync(text) { return new Uint8Array(Buffer.from(text, 'base64')) }
  }, TextDecoder: { create: () => ({ decodeToString: bytes => new TextDecoder().decode(bytes) }) },
  generateRandomUUID: () => 'test-token' } }
  const params = load('HttpManager/DMPHttpParamsNext.ets', { '../Utils/DMPMap': { DMPMap } })
  const transport = load('HttpManager/DMPHttp.ets', {
    '@kit.NetworkKit': network, '../Utils/DMPMap': { DMPMap },
    './DMPInterceptedHttp': { DMPInterceptedHttp: class {
      constructor() { assert.fail('legacy path opened an intercepted transport') }
    } },
  })
  const { DMPNetServiceNext } = load('HttpManager/DMPNetServiceNext.ets', {
    './DMPHttpParamsNext': params, '../Utils/DMPMap': { DMPMap },
    '../EventTrack/DMPLogger': { DMPLogger: { d() {} } },
    '@kit.NetworkKit': network, './DMPHttp': transport, '@kit.ArkTS': ark,
  })
  return { calls, network, ark, transport, DMPMap, DMPNetServiceNext,
    run: options => new DMPNetServiceNext(new DMPMap(options), 'test', '1').request() }
}

for (const method of ['GET', 'HEAD', 'DELETE']) {
  test(`${method} forwards normalized query without a JSON body and resolves an empty response`, async () => {
    const f = fixture()
    const url = 'https://example.com/api?old=1&transType=20%2C30&list=a&list=b'
    const pending = f.run({ url, method })
    assert.equal(f.calls.length, 1)
    assert.equal(f.calls[0].url, url)
    assert.equal(f.calls[0].options.method, method)
    assert.equal(f.calls[0].options.extraData, undefined)
    const response = await pending
    assert.equal(response.get('data'), '')
    assert.equal(response.get('statusCode'), 200)
  })
}

test('POST still sends its JSON body and parses JSON responses', async () => {
  const f = fixture('{"ok":true}')
  const response = await f.run({ url: 'https://example.com', method: 'POST', data: { page: 1 } })
  assert.equal(f.calls[0].options.method, 'POST')
  assert.equal(f.calls[0].options.extraData, '{"page":1}')
  assert.equal(response.get('data').ok, true)
})

test('unsupported methods reject instead of leaving the callback pending', async () => {
  const f = fixture()
  await assert.rejects(f.run({ url: 'https://example.com', method: 'INVALID' }), /unsupported method/)
  assert.equal(f.calls.length, 0)
})

test('binary responses take precedence over JSON and survive bridge JSON serialization', async () => {
  const bytes = new Uint8Array([0, 255, 128, 195, 40])
  const f = fixture(bytes.buffer)
  const result = await f.run({ url: 'https://example.com', responseType: 'arraybuffer' })
  assert.equal(f.calls[0].options.expectDataType, 2)
  const response = JSON.parse(JSON.stringify(result))
  assert.equal(response.errMsg, 'request:ok')
  assert.equal(response.data.__diminaArrayBufferBase64, Buffer.from(bytes).toString('base64'))
})

test('invalid JSON remains text and does not turn HTTP success into a transport failure', async () => {
  const f = fixture('not-json')
  const response = await f.run({ url: 'https://example.com', dataType: 'json' })
  assert.equal(response.get('data'), 'not-json')
})

test('raw request and response bytes round-trip through the real HTTP modules', async () => {
  const bytes = new Uint8Array([0, 255, 128, 195, 40, 13, 10])
  let received
  const server = http.createServer(async (request, response) => {
    const parts = []
    for await (const part of request) parts.push(part)
    received = Buffer.concat(parts)
    response.writeHead(429, { 'Content-Type': 'application/octet-stream' })
    response.end(bytes)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const f = fixture('', async (url, options) => {
      const response = await fetch(url, { method: options.method, body: options.extraData })
      return { responseCode: response.status, header: {}, result: await response.arrayBuffer() }
    })
    const result = await f.run({
      url: `http://127.0.0.1:${server.address().port}/bytes`, method: 'POST',
      responseType: 'arraybuffer', data: { __diminaArrayBufferBase64: Buffer.from(bytes).toString('base64') },
    })
    assert.deepEqual([...received], [...bytes])
    assert.equal(result.get('statusCode'), 429)
    assert.equal(result.get('data').__diminaArrayBufferBase64, Buffer.from(bytes).toString('base64'))
  } finally { await new Promise(resolve => server.close(resolve)) }
})

function taskFixture() {
  const listeners = new Map()
  const calls = []
  let finishStatus
  let closed = 0
  const transportFactory = () => ({
    on: (name, callback) => listeners.set(name, callback),
    requestInStream: (url, options) => {
      calls.push({ url, options })
      return new Promise(resolve => { finishStatus = resolve })
    },
    destroy: () => { closed++ },
  })
  const { network, ark, transport, DMPMap, DMPNetServiceNext } = fixture('', undefined, transportFactory)
  const files = new Map([['/fixture/usr/dest', Buffer.from('old')]])
  const openFiles = new Map()
  let nextFd = 0
  const fsMock = {
    OpenMode: { CREATE: 0x100, WRITE_ONLY: 1, NOFOLLOW: 0o400000 },
    openSync(path) {
      assert.match(path, /\.part-/)
      files.set(path, Buffer.alloc(0))
      const fd = ++nextFd
      openFiles.set(fd, path)
      return { fd }
    },
    writeSync(fd, array) {
      const path = openFiles.get(fd)
      assert.ok(path)
      const bytes = Buffer.from(array)
      files.set(path, Buffer.concat([files.get(path), bytes]))
      return bytes.length
    },
    closeSync(file) { assert.ok(openFiles.delete(typeof file === 'number' ? file : file.fd)) },
    renameSync(from, to) {
      files.set(to, files.get(from))
      files.delete(from)
    },
    accessSync: path => files.has(path),
    statSync: () => ({ isDirectory: () => false }),
    unlinkSync: path => files.delete(path),
  }
  const names = load('Bridges/Network/DMPHttpApiNames.ets', {})
  const bridgeUtil = { DMPBridgeCallbackType: { Success: 'success', Fail: 'fail', Complete: 'complete' },
    isMainThread: () => false }
  const converter = { DMPFileUrlConvertor: {}, DMPVirtualFileConfig: { getPrefix: () => 'difile://' } }
  const base = load('Bridges/DMPContainerBridgesModule.ets', {
    '../Utils/DMPMap': { DMPMap }, './DMPTSUtil': bridgeUtil, '../EventTrack/DMPLogger': { DMPLogger: { d() {} } },
    '../Bundle/Util/DMPFileUrlConvertor': converter, '../Service/DMPSendableObjects': {},
  })
  const { DMPContainerBridgesModuleHttp } = load('Bridges/Network/DMPContainerBridgesModule+Http.ets', {
    '../../HttpManager/DMPNetServiceNext': { DMPNetServiceNext }, '../../HttpManager/DMPHttp': transport,
    './DMPHttpApiNames': names, '../DMPContainerBridgesModule': base, '../DMPTSUtil': bridgeUtil,
    '@kit.BasicServicesKit': {}, '@kit.NetworkKit': network, '@kit.ArkTS': ark, '@ohos.file.fs': fsMock,
    '@didi-dimina/dimina/ets/Utils/DMPMap': { DMPMap }, '../../Utils/DMPContextUtils': {},
    '../../Bundle/Util/DMPFileManager': {},
    '../../Bundle/Util/DMPFileUrlConvertor': converter, '../../Bundle/Util/DMPFilePathResolver': {
      DMPFilePathResolver: { resolve: path => path.replace('difile://', '/fixture/'),
        ensureDirectory() {}, tempRoot: () => '/fixture/tmp' },
    },
  })
  const module = new DMPContainerBridgesModuleHttp({ appId: 'test', jsAppVersion: '1' })
  const messages = []
  let complete
  const settled = new Promise(resolve => { complete = resolve })
  const callback = (payload, type, id) => {
    messages.push({ data: JSON.parse(JSON.stringify(payload)), type, id })
    if (type === 'complete') complete()
  }
  const params = options => new DMPMap({
    url: 'https://example.com/result', __diminaTaskId: 'fixture-task', __diminaTaskEvent: 'fixture-event', ...options,
  })
  return { module, files, openFiles, messages, calls, settled, callback, params,
    emit: (name, value) => listeners.get(name)?.(value), finishStatus: code => finishStatus(code),
    closeCount: () => closed }
}

test('request task delivers binary chunks and waits for the end of the body', async () => {
  const f = taskFixture()
  assert.ok(f.module.getExportMethods().includes('abortNetworkTask'))
  f.module.request(f.params({ enableChunked: true, responseType: 'arraybuffer' }), f.callback)
  assert.equal(f.calls.length, 1)
  f.emit('headersReceive', { 'status-line': 'HTTP/2 429', 'set-cookie': ['first=1'] })
  f.emit('dataReceive', new Uint8Array([0, 255]).buffer)
  f.finishStatus(429)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(f.messages.map(message => message.data.type), ['headers', 'chunk'])
  assert.equal(f.messages[0].data.statusCode, 429)
  assert.deepEqual(f.messages[0].data.cookies, ['first=1'])
  f.emit('dataReceive', new Uint8Array([45, 128]).buffer)
  f.emit('dataEnd')
  await f.settled
  const chunks = f.messages.filter(message => message.data.type === 'chunk')
  assert.equal(chunks.length, 2)
  const terminal = f.messages.slice(-2)
  assert.deepEqual(terminal.map(message => message.type), ['success', 'complete'])
  assert.equal(terminal[0].data.data.__diminaArrayBufferBase64, Buffer.from([0, 255, 45, 128]).toString('base64'))
  assert.deepEqual(terminal[0].data.cookies, ['first=1'])
  assert.deepEqual(terminal[0].data, terminal[1].data)
  assert.equal(f.closeCount(), 1)
})

test('download task streams an HTTP error body into the target and reports progress first', async () => {
  const f = taskFixture()
  f.module.downloadFile(f.params({ filePath: 'difile://usr/dest' }), f.callback)
  f.emit('headersReceive', {})
  f.emit('dataReceive', new Uint8Array([0, 255, 45, 128]).buffer)
  assert.equal(f.files.get('/fixture/usr/dest').toString(), 'old')
  assert.deepEqual(f.messages[1].data, { type: 'progress', progress: 0, totalBytesWritten: 4, totalBytesExpectedToWrite: 0 })
  f.emit('dataEnd')
  f.finishStatus(404)
  await f.settled
  assert.deepEqual(f.messages.at(-3).data, { type: 'progress', progress: 100, totalBytesWritten: 4, totalBytesExpectedToWrite: 4 })
  assert.deepEqual(f.messages.slice(-2).map(message => message.type), ['success', 'complete'])
  assert.equal(f.messages.at(-1).data.statusCode, 404)
  assert.deepEqual([...f.files.get('/fixture/usr/dest')], [0, 255, 45, 128])
  assert.deepEqual([...f.files.keys()], ['/fixture/usr/dest'])
  assert.equal(f.openFiles.size, 0)
})

test('abort destroys transport, removes staging bytes and settles once without overwriting the destination', async () => {
  const f = taskFixture()
  f.module.downloadFile(f.params({ filePath: 'difile://usr/dest' }), f.callback)
  f.emit('headersReceive', { 'content-length': '4' })
  f.emit('dataReceive', new Uint8Array([0]).buffer)
  f.module.abortNetworkTask(f.params(), f.callback)
  f.module.abortNetworkTask(f.params(), f.callback)
  assert.equal(f.closeCount(), 1)
  await f.settled
  f.emit('dataReceive', new Uint8Array([1, 2, 3]).buffer)
  f.emit('dataEnd')
  f.finishStatus(200)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.files.get('/fixture/usr/dest').toString(), 'old')
  assert.deepEqual([...f.files.keys()], ['/fixture/usr/dest'])
  assert.equal(f.openFiles.size, 0)
  assert.deepEqual(f.messages.map(message => message.id ?? message.type), ['fixture-event', 'fixture-event', 'fail', 'complete'])
  assert.equal(f.messages.at(-1).data.errMsg, 'downloadFile:fail abort')
})

test('worker disposal synchronously cleans partial download data and ignores late callbacks', async () => {
  const f = taskFixture()
  f.module.downloadFile(f.params({ filePath: 'difile://usr/dest' }), f.callback)
  f.emit('headersReceive', { 'content-length': '4' })
  f.emit('dataReceive', new Uint8Array([0]).buffer)
  f.module.dispose()
  assert.equal(f.closeCount(), 1)
  assert.equal(f.openFiles.size, 0)
  assert.deepEqual([...f.files.keys()], ['/fixture/usr/dest'])
  f.emit('dataEnd')
  f.finishStatus(200)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(f.messages.map(message => message.data.type), ['headers', 'progress'])
})
