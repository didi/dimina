// Exercises the real Harmony bridge and navigator without an ArkUI device.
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
  vm.runInNewContext(code, { module, exports: module.exports, Observed: type => type, setTimeout, clearTimeout, require: name => {
    assert.ok(name in dependencies, 'Unexpected dependency: ' + name)
    return dependencies[name]
  } })
  return module.exports
}
const { DMPMap } = load('Utils/DMPMap.ts', { '@kit.ArkTS': { ArrayList: class {} } })
const dataTransformer = load('Utils/DataTransformer.ets', { './DMPMap': { DMPMap } })
const { DMPBundleAppConfigNext } = load('Bundle/Model/DMPBundleAppConfigNext.ets', { '../../Utils/DMPMap': { DMPMap } })
const log = { DMPLogger: { d() {}, i() {}, e() {} } }
const { DMPWebViewController } = load('HybridContainer/DMPWebViewController.ets', {
  '@ohos.web.webview': { WebviewController: class {} }, '@kit.ArkTS': {}, '@kit.IMEKit': {},
  '../DApp/config/DMPAppConfig': {}, '../DApp/DMPAppManager': {}, '../Utils/DMPContextUtils': {},
  './DMPWebViewLifeCycle': { WebViewLifeCycle: class {} }, './DMPWebViewProxy': { DMPWebViewProxy: class {} },
  './DMPKeyboardFocus': {}, '../EventTrack/DMPLogger': log, '../EventTrack/Tags': { Tags: {} },
})
const base = load('Bridges/DMPContainerBridgesModule.ets', {
  '../Utils/DMPMap': { DMPMap }, '../Service/DMPSendableObjects': { AppData: class {} },
  './DMPTSUtil': { isMainThread: () => true, DMPBridgeCallbackType: { Success: 'success', Fail: 'fail', Complete: 'complete' } },
  '../EventTrack/DMPLogger': log, '../Bundle/Util/DMPFileUrlConvertor': {},
})
const { DMPContainerBridgesModuleNavigator } = load('Bridges/DMPContainerBridgesModule+Navigator.ets', {
  './DMPContainerBridgesModule': base, '../Utils/DMPMap': { DMPMap },
  '../EventTrack/DMPLogger': log, '../EventTrack/Tags': { Tags: {} },
  '../DApp/config/DMPAppConfig': { DMPLaunchType: {} },
  '../Bundle/Util/DMPFileManager': {}, '../Utils/DataTransformer': dataTransformer,
  '../Service/DMPJavaScriptSourceURL': {},
})
function fixture(counts, action) {
  const requests = []
  const navigators = counts.map(count => ({
    count, getPageCount() { return this.count },
    async navigateBack(delta) {
      requests.push(delta)
      if (action) await action()
      this.count -= delta
      if (!this.count) navigators.pop()
    },
  }))
  const manager = {
    getCurNavigator: () => navigators.at(-1),
    navigationPageCount: () => navigators.reduce((n, navigator) => n + navigator.count, 0),
  }
  const bridge = new DMPContainerBridgesModuleNavigator({ navigatorManager: manager })
  const calls = []
  return { bridge, manager, requests, calls, callback: (result, type) => calls.push({ result, type }) }
}
test('first page fails without popping or hiding its navigator', async () => {
  const f = fixture([1])
  await f.bridge.navigateBack(new DMPMap(), f.callback)
  assert.deepEqual(f.requests, [])
  assert.deepEqual(f.calls.map(x => x.type), ['fail', 'complete'])
  assert.equal(f.calls[0].result.get('errMsg'), 'navigateBack:fail cannot navigate back at first page.')
  assert.equal(f.calls[1].result.get('errMsg'), f.calls[0].result.get('errMsg'))
})
test('oversized delta retains the root page', async () => {
  const f = fixture([3])
  await f.bridge.navigateBack(new DMPMap({ delta: 99 }), f.callback)
  assert.deepEqual(f.requests, [2])
  assert.equal(f.manager.navigationPageCount(), 1)
})
test('delta can traverse multiple app-owned navigators while retaining the app root', async () => {
  const f = fixture([2, 2])
  await f.bridge.navigateBack(new DMPMap({ delta: 3 }), f.callback)
  assert.deepEqual(f.requests, [2, 1])
  assert.equal(f.manager.navigationPageCount(), 1)
})
for (const [delta, expected] of [['2', 1], [0, 1], [-2, 1], [2.9, 2]]) {
  test('normalizes delta ' + JSON.stringify(delta), async () => {
    const f = fixture([4])
    await f.bridge.navigateBack(new DMPMap({ delta }), f.callback)
    assert.deepEqual(f.requests, [expected])
  })
}
test('success and complete wait for native navigation to settle', async () => {
  let finish
  const f = fixture([2], () => new Promise(resolve => { finish = resolve }))
  const pending = f.bridge.navigateBack(new DMPMap(), f.callback)
  assert.deepEqual(f.calls, [])
  finish()
  await pending
  assert.deepEqual(f.calls.map(x => x.type), ['success', 'complete'])
  assert.equal(f.calls[0].result.get('errMsg'), 'navigateBack:ok')
})
test('a rejected native operation reports fail and complete', async () => {
  const f = fixture([2], async () => { throw new Error('navigateBack:fail router unavailable') })
  await f.bridge.navigateBack(new DMPMap(), f.callback)
  assert.deepEqual(f.calls.map(x => x.type), ['fail', 'complete'])
  assert.equal(f.calls[0].result.get('errMsg'), 'navigateBack:fail router unavailable')
})

test('page routes reject unknown paths before dispatching to a navigator', () => {
  const config = new DMPBundleAppConfigNext({ app: { pages: ['pages/home'] }, modules: {} })
  const navigator = {}
  const bridge = new DMPContainerBridgesModuleNavigator({
    navigatorManager: { getCurNavigator: () => navigator },
    bundleManager: { getJsAppModuleConfig: () => config },
  })
  for (const name of ['navigateTo', 'redirectTo', 'reLaunch', 'switchTab']) {
    const calls = []
    const url = '/pages/missing' + (name === 'switchTab' ? '' : '?a=1')
    bridge[name](new DMPMap({ url }), (result, type) => calls.push([type, result.get('errMsg')]))
    const error = `${name}:fail page "${url.slice(1)}" is not found`
    assert.deepEqual(calls, [['fail', error], ['complete', error]])
  }
})

test('navigateTo dispatches a declared subpackage page and keeps the channel out of its query', async () => {
  const config = new DMPBundleAppConfigNext({
    app: { pages: ['pages/home'], subPackages: [{ root: 'feature', pages: ['pages/detail'] }] }, modules: {},
  })
  assert.equal(config.getRootPackage('feature/pages/detail'), 'feature')
  const bridge = new DMPContainerBridgesModuleNavigator({
    navigatorManager: { getCurNavigator: () => ({ async navigateTo(params) {
      assert.equal(params.get('pagePath'), 'feature/pages/detail')
      assert.equal(params.get('eventChannelId'), 'channel')
      assert.equal(params.get('query').get('a'), '1')
      assert.equal(params.get('query').hasKey('eventChannelId'), false)
    } }) },
    bundleManager: { getJsAppModuleConfig: () => config },
  })
  const callbacks = []
  await new Promise(resolve => {
    bridge.navigateTo(new DMPMap({ url: '/feature/pages/detail?a=1', eventChannelId: 'channel' }), (_, type) => {
      callbacks.push(type)
      if (type === 'complete') resolve()
    })
  })
  assert.deepEqual(callbacks, ['success', 'complete'])
})

function nativeNavigatorFixture({ busy = false, routerFailure = false } = {}) {
  const { DMPStack } = load('Utils/DMPStack.ets', {})
  const records = load('Navigator/DMPPageRecord.ets', {})
  const styles = load('DPages/DMPPageStyle.ets', {
    '../DApp/DMPAppManager': { DMPAppManager: { sharedInstance: () => ({ getApp() {} }) } },
    '../EventTrack/DMPLogger': log,
  })
  const router = {
    build() { return this }, putExtra() { return this }, setNavMode() { return this }, start() {},
    pop() { if (routerFailure) throw new Error('router unavailable') },
  }
  const { DMPNavigator } = load('Navigator/DMPNavigator.ets', {
    './DMPPageRecord': records,
    '../DApp/config/DMPLaunchConfig': { DMPOpenType: {} },
    '../EventTrack/DMPLogger': log, '../EventTrack/Tags': { Tags: {} },
    '../DPages/DMPPageStyle': styles, '../Utils/DMPMap': { DMPMap },
    '../DPages/DMPPageLifecycle': { DMPPageLifecycle: class { onUnload() {} onShow() {} onHide() {} } },
    '../Bridges/DMPTSUtil': { DMPBridgeCallbackType: { Success: 'success', Fail: 'fail', Complete: 'complete' }, DMPTSUtil: {} },
    '@kit.ArkUI': { promptAction: {} }, '../Utils/DMPStack': { DMPStack },
    './DRouter': { DRouter: { getInstance: () => router } },
    '../DPages/DMPPage': { DMPPage: {} }, './DMPPageStateTeardown': {},
  })
  const app = {
    currentWebViewId: 2, container: { isNavigating: busy }, appConfig: { isKeepAlive: true },
    render: { getController() {} },
    bundleManager: { getJsAppModuleConfig: () => new DMPBundleAppConfigNext({ app: {}, modules: {} }) },
    navigatorManager: {
      isRetainedInBackground: false, popGlobalPageRecord() {}, popNavigator() {},
      notifyPopListener() {}, getActivePageRecord: () => ({ webViewId: 1 }),
    },
  }
  const navigator = new DMPNavigator(app)
  navigator.stacks.push({ webViewId: 1, ownsRouterEntry: true })
  navigator.stacks.push({ webViewId: 2, ownsRouterEntry: true })
  return navigator
}

function resourceNavigationFixture() {
  const navigator = nativeNavigatorFixture()
  const app = navigator.app
  const diagnostics = { DMPRuntimeDiagnostics: { launch() {} } }
  const container = load('Container/DMPContainer.ets', {
    '../Bridges/DMPTSUtil': {}, './DMPEmbeddedHost': {},
    '../Bridges/DMPBridges': {}, '../EventTrack/DMPRuntimeDiagnostics': diagnostics,
    '../Service/DMPChannelProxyNext': {}, '../Utils/DMPMap': { DMPMap },
    '../Utils/DMPContextUtils': {}, '../Utils/DMPHostEnvBuilder': {},
  })
  const { DMPChannelProxyNext } = load('Service/DMPChannelProxyNext.ets', {
    '../DApp/DMPAppManager': {}, '../DApp/config/DMPLaunchConfig': { DMPScene: {} },
    '../EventTrack/DMPLogger': log, '../EventTrack/Tags': { Tags: {} },
    '../EventTrack/DMPRuntimeDiagnostics': diagnostics, '../Utils/DMPMap': { DMPMap },
    '../Container/DMPContainer': container,
  })
  let id = 2
  const posted = []
  app.container = new container.DMPContainer(app)
  app.service = { postMessage: msg => posted.push(msg) }
  app.notifyDomReady = () => posted.push('domReady')
  app.notifyServiceReady = app.invokeUpdateResult = () => {}
  app.navigatorManager.getPageRecordById = id => navigator.stacks.data.find(page => page.webViewId === id)
  app.navigatorManager.findNavigatorByWebViewId = () => undefined
  app.navigatorManager.pushGlobalPageRecord = () => {}
  const config = new DMPBundleAppConfigNext({ app: { window: {} }, modules: { 'pages/broken': { navigationStyle: 'custom' } } })
  app.bundleManager.getJsAppModuleConfig = () => config
  app.webViewCachePool = { getWebViewNodeController: () => ({ webViewId: ++id, loadResource() {} }) }
  navigator.loadSubPackage = (_, callback) => callback(new DMPMap(), 'success')
  const open = () => navigator.navigateTo(1, new DMPMap({ pagePath: 'pages/broken', eventChannelId: 'channel' }))
  const send = (type, bridgeId = id) => DMPChannelProxyNext.messageHandlerNext(
    type, new DMPMap({ bridgeId }), type === 'domReady' ? 'container' : 'service', app)
  return { navigator, app, open, send, posted, config }
}

function renderPage(app, webViewId, backgroundColor, overlaysAt = () => []) {
  const controller = new DMPWebViewController(webViewId, app, 'test')
  controller.isControllerAttached = true
  const viewport = { left: 0, top: 0, right: 400, bottom: 700 }
  const layers = [
    { getBoundingClientRect: () => ({ ...viewport, left: 100 }), backgroundColor: 'rgb(0, 0, 255)' },
    { getBoundingClientRect: () => viewport, backgroundColor: 'rgba(0, 0, 0, 0)' },
    { getBoundingClientRect: () => viewport, backgroundColor },
  ]
  controller.runJavaScript = async script => String(vm.runInNewContext(script, {
    window: { innerWidth: 400, innerHeight: 700 },
    document: { elementsFromPoint: (x, y) => [...overlaysAt(x, y), ...layers] },
    getComputedStyle: node => node,
  }))
  return controller
}

for (const [scenario, opacity, clipped, expected] of [
  ['hidden ancestor', '0', false, '#202020'],
  ['translucent ancestor', '0.5', false, '#202020'],
  ['clipped to the center strip', '1', true, '#202020'],
  ['visible full-screen layer', '1', false, '#ab1000'],
]) {
  test('navigateTo samples a full-screen child with ' + scenario, async () => {
    const { app, navigator, open } = resourceNavigationFixture()
    const child = {
      backgroundColor: 'rgb(171, 16, 0)', opacity: '1',
      parentElement: { opacity: '1', parentElement: { opacity } },
      // Clipping affects hit testing but leaves the child's own bounds unchanged.
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 400, bottom: 700 }),
    }
    const source = renderPage(app, 1, 'rgb(32, 32, 32)', (_, y) =>
      clipped && Math.abs(y - 350) > 25 ? [] : [child])
    app.render.getController = () => source
    await open()
    assert.equal(navigator.stacks.peek().transitionBackgroundColor, expected)
  })
}

test('navigateTo keeps the visible tab background through resource load and DOM mount, then restores the page default', async () => {
  const { navigator, app, open, send } = resourceNavigationFixture()
  for (const [css, theme] of [['rgb(32, 32, 32)', '#202020'], ['rgb(244, 244, 244)', '#f4f4f4']]) {
    const source = renderPage(app, 1, css)
    let target
    app.render.getController = id => id === 1 ? source : target
    await open()
    const page = navigator.stacks.peek()
    target = renderPage(app, page.webViewId, css)
    target.finishPageTransition() // A paint from the preloaded shell is too early.
    assert.equal(page.transitionBackgroundColor, theme)
    send('renderResourceLoaded')
    send('serviceResourceLoaded')
    assert.equal(app.container.isNavigating, false)
    send('domReady')
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(page.transitionBackgroundColor, theme)
    target.finishPageTransition()
    assert.equal(page.transitionBackgroundColor, undefined)
    assert.equal(page.pageStyle.getBackGroundColor(), '#fff')
    await navigator.navigateBack(1)
  }
})

test('transparent content gets its default backing immediately after DOM mount, even without a paint callback', async () => {
  const { navigator, app, open, send } = resourceNavigationFixture()
  const source = renderPage(app, 1, 'rgb(0, 0, 0)')
  const target = renderPage(app, 3, 'rgba(0, 0, 0, 0)')
  app.render.getController = id => id === 1 ? source : target
  await open()
  assert.equal(navigator.stacks.peek().transitionBackgroundColor, '#000000')
  send('domReady')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(navigator.stacks.peek().transitionBackgroundColor, undefined)
})

test('a stale source color cannot push a page or unlock a newer navigateTo', async () => {
  const { app, open, navigator } = resourceNavigationFixture()
  let answer
  const slow = new Promise(resolve => { answer = resolve })
  app.render.getController = () => ({ readPageBackgroundColor: () => slow })
  const first = open()
  app.render.getController = () => renderPage(app, 1, 'rgb(0, 8, 255)')
  await open()
  answer('#202020')
  await assert.rejects(first, /superseded/)
  assert.equal(navigator.pageCount(), 3)
  assert.equal(navigator.stacks.peek().transitionBackgroundColor, '#0008ff')
  assert.equal(app.container.isNavigating, true)
})

test('an explicit page or window background wins, including explicit white', async () => {
  const { navigator, app, open, send, config } = resourceNavigationFixture()
  config.app.window.backgroundColor = '#123456'
  let reads = 0
  app.render.getController = () => { reads++; return undefined }
  for (const color of ['#fff', undefined]) {
    config.modules['pages/broken'].backgroundColor = color
    await open()
    const page = navigator.stacks.peek()
    assert.equal(page.pageStyle.getBackGroundColor(), color ?? '#123456')
    assert.equal(page.transitionBackgroundColor, undefined)
    send('domReady')
    await navigator.navigateBack(1)
  }
  assert.equal(reads, 0)
})

for (const failure of ['serviceResourceLoadFailed', 'renderResourceLoadFailed']) {
  for (const first of [false, true]) {
    test(failure + ' releases only its own navigation and permits back, failure first=' + first, async () => {
      const { navigator, app, open, send, posted } = resourceNavigationFixture()
      app.render.getController = id => renderPage(app, id, 'rgb(32, 32, 32)')
      await open()
      assert.equal(navigator.stacks.peek().transitionBackgroundColor, '#202020')
      const other = failure === 'serviceResourceLoadFailed' ? 'renderResourceLoaded' : 'serviceResourceLoaded'
      for (const type of first ? [failure, other] : [other, failure]) send(type)
      assert.equal(app.container.isNavigating, false)
      assert.equal(navigator.stacks.peek().resourceLoadFailed, true)
      assert.equal(navigator.stacks.peek().transitionBackgroundColor, undefined)
      send(failure)
      send('domReady')
      assert.equal(posted.length, 1)
      assert.equal(posted[0].get('type'), 'resourceLoadFailed')
      assert.equal(posted[0].get('body').get('eventChannelId'), 'channel')
      await navigator.navigateBack(1)
      assert.equal(navigator.pageCount(), 2)
    })
  }
}

test('stale success, failure and DOM signals cannot unlock a different page', async () => {
  const { app, open, send } = resourceNavigationFixture()
  await open()
  send('serviceResourceLoadFailed', 1)
  send('serviceResourceLoaded', 2)
  send('renderResourceLoaded', 2)
  send('domReady', 2)
  assert.equal(app.container.isNavigating, true)
  send('serviceResourceLoaded')
  send('renderResourceLoaded')
  assert.equal(app.container.isNavigating, false)
})

test('a failed initial page cannot emit domReady after its error', () => {
  const { app, send, posted } = resourceNavigationFixture()
  send('serviceResourceLoadFailed', 1)
  send('domReady', 1)
  assert.equal(app.navigatorManager.getPageRecordById(1).resourceLoadFailed, true)
  assert.equal(posted.includes('domReady'), false)
})
test('real navigator keeps navigateTo pending until the package loads and rejects a failed load', async () => {
  const navigator = nativeNavigatorFixture()
  let loadCallback
  navigator.loadSubPackage = (_, callback) => { loadCallback = callback }
  navigator.openPage = () => assert.fail('attempted to open a page after a failed package load')
  let settled = false
  const navigating = navigator.navigateTo(1, new DMPMap({ pagePath: 'feature/pages/detail' }))
  const markSettled = () => { settled = true }
  navigating.then(markSettled, markSettled)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(settled, false)
  loadCallback(new DMPMap({ errMsg: 'package unavailable' }), 'fail')
  await assert.rejects(navigating, /navigateTo:fail package unavailable/)
})
test('real navigator propagates a native router rejection to its API caller', async () => {
  const navigator = nativeNavigatorFixture({ routerFailure: true })
  await assert.rejects(navigator.navigateBack(1), /router unavailable/)
})
test('real navigator rejects a busy page navigation instead of claiming success', async () => {
  const navigator = nativeNavigatorFixture({ busy: true })
  await assert.rejects(navigator.navigateBack(1), /navigation is in progress/)
})
test('internal relaunch preserves the existing busy-pop behavior', async () => {
  const navigator = nativeNavigatorFixture({ busy: true })
  await navigator.navigateBack(1, false, false, true)
  assert.equal(navigator.pageCount(), 2)
})

test('a native error without an API prefix gets a navigateBack failure message', async () => {
  const f = fixture([2], async () => { throw new Error('router unavailable') })
  await f.bridge.navigateBack(new DMPMap(), f.callback)
  assert.deepEqual(f.calls.map(x => x.type), ['fail', 'complete'])
  assert.equal(f.calls[0].result.get('errMsg'), 'navigateBack:fail router unavailable')
})
