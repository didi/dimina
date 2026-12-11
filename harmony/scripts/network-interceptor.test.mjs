import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import { createRequire } from 'node:module'
import path from 'node:path'
import { test } from 'node:test'
import vm from 'node:vm'

const require = createRequire(new URL('../../fe/packages/compiler/package.json', import.meta.url))
const { transformSync } = require('esbuild')
const root = new URL('../dimina/src/main/ets/', import.meta.url)
const bridgePath = 'Bridges/Network/DMPContainerBridgesModule+Http'
const fixtureUrl = 'https://api.example.com/path'

function makeFileSystem() {
  const files = new Map()
  const openFiles = new Map()
  let nextFd = 0
  const mock = {
    OpenMode: { CREATE: 0x100, WRITE_ONLY: 1, NOFOLLOW: 0o400000 },
    accessSync: file => files.has(file),
    statSync: () => ({ isDirectory: () => false }),
    openSync(file) {
      assert.match(file, /\.part-/)
      const fd = ++nextFd
      files.set(file, Buffer.alloc(0))
      openFiles.set(fd, file)
      return { fd }
    },
    writeSync(fd, array) {
      const file = openFiles.get(fd)
      assert.ok(file)
      const bytes = Buffer.from(array)
      files.set(file, Buffer.concat([files.get(file), bytes]))
      return bytes.length
    },
    closeSync(file) {
      assert.ok(openFiles.delete(typeof file === 'number' ? file : file.fd))
    },
    renameSync(from, to) {
      files.set(to, files.get(from))
      files.delete(from)
    },
    unlinkSync: file => files.delete(file),
  }
  return { mock, files, openFiles }
}

function fixture(intercept, remoteResponse) {
  const nativeCalls = []
  const remoteCalls = []
  const fileSystem = makeFileSystem()
  let closedSessions = 0
  let nextId = 0
  const ark = {
    ArrayList: class {},
    url: { URL, URLParams: URLSearchParams },
    util: {
      Base64Helper: class {
        encodeToStringSync(bytes) { return Buffer.from(bytes).toString('base64') }
        decodeSync(text) { return new Uint8Array(Buffer.from(text, 'base64')) }
      },
      TextDecoder: { create: () => ({ decodeToString: bytes => new TextDecoder().decode(bytes) }) },
      generateRandomUUID: () => `fixture-uuid-${++nextId}`,
    },
  }
  const network = {
    http: {
      HttpDataType: { STRING: 0, ARRAY_BUFFER: 2 },
      RequestMethod: { GET: 'GET', POST: 'POST' },
      createHttp: () => ({
        on() {},
        async request(url, options) {
          nativeCalls.push({ url, options })
          return { responseCode: 200, header: {}, result: 'native' }
        },
        destroy() {},
      }),
    },
  }
  const remote = {
    rcp: {
      Request: class {
        constructor(url, method, headers, content, cookies, transferRange, configuration) {
          Object.assign(this, { url: new URL(url), method, headers, content, cookies, transferRange, configuration })
        }
      },
      MultipartForm: class {
        constructor(fields) { this.fields = fields }
      },
      createSession(configuration) {
        return {
          async fetch(request) {
            const requestConfiguration = request.configuration ?? configuration.requestConfiguration
            const transfer = requestConfiguration?.transfer
            const call = { url: request.url.href, method: request.method, headers: request.headers, content: request.content,
              transfer }
            remoteCalls.push(call)
            const response = remoteResponse
              ? await remoteResponse(call)
              : { statusCode: 200, headers: { 'content-length': ['6'] }, body: new TextEncoder().encode('remote').buffer }
            const handlers = requestConfiguration?.tracing?.httpEventsHandler
            if (response.interim) {
              handlers?.onStatusCodeReceive?.(100, request)
              handlers?.onHeaderReceive?.({ 'x-interim': '1' }, request)
            }
            handlers?.onStatusCodeReceive?.(response.statusCode, request)
            handlers?.onHeaderReceive?.(response.headers, request)
            handlers?.onUploadProgress?.(12, 12, request)
            if (handlers?.onDataReceive) {
              await handlers.onDataReceive(response.body, request)
              handlers.onDataEnd?.(request)
              return { ...response, body: undefined }
            }
            handlers?.onDataEnd?.(request)
            return { ...response, toString: () => new TextDecoder().decode(response.body) }
          },
          cancel() {},
          close() { closedSessions++ },
        }
      },
    },
  }
  const platform = {
    '@kit.ArkTS': ark,
    '@kit.NetworkKit': network,
    '@kit.RemoteCommunicationKit': remote,
    '@kit.BasicServicesKit': { request: {} },
    '@ohos.file.fs': fileSystem.mock,
  }
  const stubs = {
    'Bundle/Util/DMPFilePathResolver': { DMPFilePathResolver: {
      resolve: name => name.replace('difile://', '/fixture/'),
      ensureDirectory() {},
      tempRoot: () => '/fixture/tmp',
    } },
    'Bundle/Util/DMPFileUrlConvertor': { DMPFileUrlConvertor: {}, DMPVirtualFileConfig: { getPrefix: () => 'difile://' } },
    'Bundle/Util/DMPFileManager': { DMPFileManager: { sharedInstance: () => ({
      getJSAppVersionDir: () => '/fixture/app',
    }) } },
    'EventTrack/DMPLogger': { DMPLogger: { d() {}, e() {}, w() {} } },
    'Bridges/DMPTSUtil': { DMPBridgeCallbackType: { Success: 'success', Fail: 'fail', Complete: 'complete' },
      isMainThread: () => false },
    'Service/DMPSendableObjects': {},
    'Utils/DMPContextUtils': {},
  }
  const modules = new Map()
  function load(file) {
    if (Object.hasOwn(stubs, file)) return stubs[file]
    if (modules.has(file)) return modules.get(file).exports
    const source = ['.ets', '.ts'].map(extension => new URL(file + extension, root)).find(fs.existsSync)
    assert.ok(source, `Missing ArkTS dependency: ${file}`)
    const { code } = transformSync(fs.readFileSync(source, 'utf8'), { loader: 'ts', format: 'cjs', target: 'es2022' })
    const module = { exports: {} }
    modules.set(file, module)
    vm.runInNewContext(code, {
      module, exports: module.exports, URL, ArrayBuffer, Error, setTimeout,
      require(name) {
        if (Object.hasOwn(platform, name)) return platform[name]
        const localPrefix = '@didi-dimina/dimina/ets/'
        if (name.startsWith(localPrefix)) return load(name.slice(localPrefix.length))
        assert.ok(name.startsWith('.'), `Unexpected platform dependency: ${name}`)
        return load(path.posix.normalize(path.posix.join(path.posix.dirname(file), name)))
      },
    }, { filename: source.pathname })
    return module.exports
  }
  const { DMPContainerBridgesModuleHttp } = load(bridgePath)
  const { DMPMap } = load('Utils/DMPMap')
  const bridge = new DMPContainerBridgesModuleHttp({
    appId: 'fixture', jsAppVersion: '1', bundleManager: { getCurrentJSAppDir: () => '/fixture/app' },
  }, intercept)

  const params = options => new DMPMap({ url: fixtureUrl, ...options })
  function run(api, options = {}) {
    const messages = []
    return new Promise(resolve => {
      bridge[api](params(options), (payload, type, id) => {
        messages.push({ type, id, data: JSON.parse(JSON.stringify(payload)) })
        if (type === 'complete') resolve(messages)
      })
    })
  }
  return { ...fileSystem, bridge, params, run, nativeCalls, remoteCalls, closedSessions: () => closedSessions }
}

const task = { __diminaTaskId: 'task', __diminaTaskEvent: 'event' }
const upload = { taskId: 'upload', filePath: 'difile://usr/source.bin', name: 'upload' }
const withToken = request => ({
  ...request,
  headers: { ...request.headers, Authorization: 'Bearer host-only' },
})

test('configured request sends transformed headers only through the configured transport', async () => {
  let observed
  const f = fixture(async request => {
    observed = request
    return withToken(request)
  })
  const messages = await f.run('request', { header: { 'X-Mini': 'present' } })
  assert.equal(observed.api, 'request')
  assert.equal(observed.url, fixtureUrl)
  assert.equal(observed.method, 'GET')
  assert.equal(observed.headers['X-Mini'], 'present')
  assert.equal(f.remoteCalls[0].headers.Authorization, 'Bearer host-only')
  assert.equal(f.remoteCalls[0].headers['X-Mini'], 'present')
  assert.equal(f.remoteCalls[0].transfer.autoRedirect, false)
  assert.equal(f.closedSessions(), 1)
  assert.equal(f.nativeCalls.length, 0)
  assert.deepEqual(messages.map(message => message.type), ['success', 'complete'])
  assert.equal(messages[0].data.data, 'remote')
  assert.doesNotMatch(JSON.stringify(messages), /host-only/)
})

test('request without a resolver retains the default transport', async () => {
  const f = fixture()
  const messages = await f.run('request', { header: { 'X-Mini': 'present' } })
  assert.equal(f.nativeCalls[0].url, fixtureUrl)
  assert.equal(f.nativeCalls[0].options.header['X-Mini'], 'present')
  assert.equal(f.remoteCalls.length, 0)
  assert.deepEqual(messages.map(message => message.type), ['success', 'complete'])
  assert.equal(messages[0].data.data, 'native')
})

for (const [name, api, options] of [
  ['request', 'request', {}],
  ['stream', 'request', { ...task, enableChunked: true }],
  ['legacy download', 'downloadFile', { filePath: 'difile://usr/destination' }],
  ['streamed download', 'downloadFile', { ...task, filePath: 'difile://usr/destination' }],
  ['upload', 'uploadFile', upload],
]) {
  test(`denied ${name} fails before starting any transport`, async () => {
    const intercepted = []
    const f = fixture(async request => {
      intercepted.push(request.api)
      return null
    })
    const messages = await f.run(api, options)
    assert.deepEqual(intercepted, [api])
    assert.equal(f.nativeCalls.length, 0)
    assert.equal(f.remoteCalls.length, 0)
    assert.equal(f.openFiles.size, 0)
    assert.equal(f.files.size, 0)
    assert.deepEqual(messages.map(message => message.type), ['fail', 'complete'])
    assert.match(messages[0].data.errMsg, new RegExp(`^${api}:fail`))
  })
}

test('a rejected resolver fails without disclosing the host error', async () => {
  const f = fixture(async () => { throw new Error('private host detail') })
  const messages = await f.run('request')
  assert.deepEqual(messages.map(message => message.type), ['fail', 'complete'])
  assert.doesNotMatch(JSON.stringify(messages), /private host detail/)
  assert.equal(f.nativeCalls.length, 0)
  assert.equal(f.remoteCalls.length, 0)
})

test('aborting while the resolver is pending prevents a late approval from opening a transport', async () => {
  let resolvePolicy
  const f = fixture(request => new Promise(resolve => { resolvePolicy = () => resolve(withToken(request)) }))
  const pending = f.run('request', task)
  f.bridge.abortNetworkTask(f.params(task), () => {})
  const messages = await pending
  assert.deepEqual(messages.map(message => message.type), ['fail', 'complete'])
  assert.match(messages[0].data.errMsg, /abort/)
  resolvePolicy()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.nativeCalls.length, 0)
  assert.equal(f.remoteCalls.length, 0)
})

test('configured chunked request keeps chunk and terminal callbacks', async () => {
  const f = fixture(async request => withToken(request))
  const messages = await f.run('request', { ...task, enableChunked: true, responseType: 'arraybuffer' })
  assert.equal(f.remoteCalls[0].headers.Authorization, 'Bearer host-only')
  assert.equal(f.remoteCalls[0].transfer.autoRedirect, false)
  assert.deepEqual(messages.map(message => message.data.type ?? message.type), ['headers', 'chunk', 'success', 'complete'])
  const encoded = Buffer.from('remote').toString('base64')
  assert.equal(messages[1].data.data.__diminaArrayBufferBase64, encoded)
  assert.equal(messages[2].data.data.__diminaArrayBufferBase64, encoded)
  assert.doesNotMatch(JSON.stringify(messages), /host-only/)
})

test('configured download retains file writes and progress callbacks', async () => {
  const f = fixture(async request => withToken(request))
  const messages = await f.run('downloadFile', { ...task, filePath: 'difile://usr/destination' })
  assert.equal(f.remoteCalls[0].headers.Authorization, 'Bearer host-only')
  assert.equal(f.remoteCalls[0].transfer.autoRedirect, false)
  assert.equal(f.files.get('/fixture/usr/destination').toString(), 'remote')
  assert.ok(messages.some(message => message.data.progress === 100))
  assert.deepEqual(messages.slice(-2).map(message => message.type), ['success', 'complete'])
  assert.equal(f.openFiles.size, 0)
})

test('configured upload preserves multipart data and progress callbacks', async () => {
  const f = fixture(async request => withToken(request))
  const messages = await f.run('uploadFile', { ...upload, progressCallback: 'progress', formData: { note: 'hello' } })
  const call = f.remoteCalls[0]
  assert.equal(call.headers.Authorization, 'Bearer host-only')
  assert.equal(call.method, 'POST')
  assert.equal(call.transfer.autoRedirect, false)
  assert.equal(call.content.fields.note[0], 'hello')
  assert.equal(call.content.fields.upload[0].contentOrPath, '/fixture/usr/source.bin')
  assert.ok(messages.some(message => message.id === 'progress' && message.data.progress === 100))
  assert.deepEqual(messages.slice(-2).map(message => message.type), ['success', 'complete'])
})

test('upload without a resolver preserves the native multipart transport', async () => {
  const f = fixture()
  const messages = await f.run('uploadFile', { ...upload, formData: { note: 'hello' } })
  const options = f.nativeCalls[0].options
  assert.equal(options.header['Content-Type'], 'multipart/form-data')
  assert.equal(options.multiFormDataList[0].data, 'hello')
  assert.equal(options.multiFormDataList[1].filePath, '/fixture/usr/source.bin')
  assert.equal(f.remoteCalls.length, 0)
  assert.deepEqual(messages.map(message => message.type), ['success', 'complete'])
})

test('configured request does not forward a host-injected header to a redirect destination', async t => {
  const received = []
  const server = http.createServer((request, response) => {
    received.push({ path: request.url, authorization: request.headers.authorization })
    if (request.url === '/redirect') response.writeHead(302, { Location: '/destination' })
    response.end('redirect response')
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  t.after(() => new Promise(resolve => server.close(resolve)))
  const f = fixture(async request => withToken(request), async call => {
    const response = await fetch(call.url, {
      method: call.method, headers: call.headers, redirect: call.transfer?.autoRedirect === false ? 'manual' : 'follow',
    })
    return { statusCode: response.status, headers: {}, body: await response.arrayBuffer() }
  })
  const messages = await f.run('request', { url: `http://127.0.0.1:${server.address().port}/redirect` })
  assert.equal(messages[0].data.statusCode, 302)
  assert.deepEqual(received, [{ path: '/redirect', authorization: 'Bearer host-only' }])
})

test('RCP headers are normalized to strings, expose statusCode on onHeadersReceived, and ignore 1xx interim headers', async () => {
  const f = fixture(async request => withToken(request), async () => ({
    statusCode: 201,
    interim: true,
    headers: {
      'content-length': ['6', '6'],
      'x-multi': ['a', 'b'],
      'x-empty': undefined,
      'set-cookie': ['a=1; Path=/', 'b=2; Path=/'],
    },
    body: new TextEncoder().encode('remote').buffer,
  }))
  const messages = await f.run('request', { ...task, enableChunked: true })
  const headerEvents = messages.filter(message => message.data.type === 'headers')
  assert.equal(headerEvents.length, 1)
  assert.equal(headerEvents[0].data.statusCode, 201)
  assert.equal(headerEvents[0].data.header['x-multi'], 'a, b')
  assert.equal(headerEvents[0].data.header['content-length'], '6, 6')
  assert.equal('x-empty' in headerEvents[0].data.header, false)
  assert.deepEqual(headerEvents[0].data.cookies, ['a=1; Path=/', 'b=2; Path=/'])
  const success = messages.at(-2).data
  assert.equal(success.header['x-multi'], 'a, b')
  assert.equal(typeof success.header['content-length'], 'string')
  assert.deepEqual(success.cookies, ['a=1; Path=/', 'b=2; Path=/'])
})

test('intercepted download enforces MAX_DOWNLOAD_BYTES for mixed-case or repeated content-length headers', async () => {
  const f = fixture(async request => withToken(request), async () => ({
    statusCode: 200,
    headers: { 'CONTENT-LENGTH': ['300000000', '300000000'] },
    body: new ArrayBuffer(0),
  }))
  const messages = await f.run('downloadFile', { ...task, filePath: 'difile://usr/huge' })
  assert.deepEqual(messages.slice(-2).map(message => message.type), ['fail', 'complete'])
  assert.match(messages.at(-1).data.errMsg, /file too large/)
})

test('preserves non-standard CONTENT-TYPE casing under real DMPNetworkInterceptor', async () => {
  const f = fixture()
  const { interceptNetworkRequest } = (() => {
    const source = fs.readFileSync(new URL('HttpManager/DMPNetworkInterceptor.ts', root), 'utf8')
    const { code } = transformSync(source, { loader: 'ts', format: 'cjs', target: 'es2022' })
    const module = { exports: {} }
    vm.runInNewContext(code, { module, exports: module.exports })
    return module.exports
  })()
  const intercepted = fixture(async request => interceptNetworkRequest(() => ({ headers: { Authorization: 'Bearer host-only' } }), request))
  await intercepted.run('request', { method: 'POST', header: { 'CONTENT-TYPE': 'text/plain' }, data: 'hello' })
  const ctEntries = Object.entries(intercepted.remoteCalls[0].headers)
    .filter(([key]) => key.toLowerCase() === 'content-type')
  assert.deepEqual(ctEntries, [['CONTENT-TYPE', 'text/plain']])
  assert.equal(f.remoteCalls.length, 0)
})

test('DMPInterceptedHttp preserves abort errors and closes its session on standalone failure', async () => {
  let closed = 0
  const { DMPInterceptedHttp } = (() => {
    const source = fs.readFileSync(new URL('HttpManager/DMPInterceptedHttp.ets', root), 'utf8')
    const { code } = transformSync(source, { loader: 'ts', format: 'cjs', target: 'es2022' })
    const module = { exports: {} }
    vm.runInNewContext(code, {
      module, exports: module.exports, Error, ArrayBuffer,
      require(name) {
        if (name === '@kit.RemoteCommunicationKit') {
          return {
            rcp: {
              Request: class {},
              MultipartForm: class {},
              createSession: () => ({
                fetch: () => Promise.reject(Object.assign(new Error('Request is canceled'), { code: 1007900992 })),
                cancel() {},
                close() { closed++ },
              }),
            },
          }
        }
        if (name === '@kit.ArkTS') return { util: { TextDecoder: { create: () => ({ decodeToString: () => '' }) } } }
        if (name === '@kit.BasicServicesKit' || name === '@kit.NetworkKit') return {}
        if (name === '../EventTrack/DMPLogger') return { DMPLogger: { e() {}, d() {} } }
        if (name === '../EventTrack/Tags') return { Tags: { BRIDGE: 'bridge' } }
        throw new Error(`Unexpected dep ${name}`)
      },
    })
    return module.exports
  })()
  const client = new DMPInterceptedHttp()
  await assert.rejects(
    client.send({ api: 'request', url: fixtureUrl, method: 'GET', headers: {} }, {}),
    /^Error: abort$/,
  )
  assert.equal(closed, 1)
})
