// Exercise production ArkTS loader/app methods with filesystem and platform services replaced.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import vm from 'node:vm'
const require = createRequire(new URL('../../fe/packages/compiler/package.json', import.meta.url))
const { transformSync } = require('esbuild')
const root = new URL('../dimina/src/main/ets/', import.meta.url)
function load(file, dependencies = {}, globals = {}) {
  const override = process.env.LAUNCH_SOURCE_ROOT
  const path = override && fs.existsSync(`${override}/${file}`) ? `${override}/${file}` : new URL(file, root)
  const { code } = transformSync(fs.readFileSync(path, 'utf8'), {
    loader: 'ts', format: 'cjs', target: 'es2022', tsconfigRaw: { compilerOptions: { experimentalDecorators: true } },
  })
  const module = { exports: {} }
  vm.runInNewContext(code, { module, exports: module.exports, require: name => dependencies[name] ?? {}, ...globals })
  return module.exports
}
const logger = { i() {}, d() {}, e() {} }
const context = { debugMode: false, init() {}, getUIAbilityContext() { return {} } }
const { EngineStatus, StatusMonitor } = load('DApp/utils/DMPStatusMonitor.ets')
const turn = () => new Promise(resolve => setImmediate(resolve))
function loaderFixture({ debug = true, hostDebug = false, appConfig = { versionCode: 7 }, sdkConfig = { versionCode: 50 },
  localAppConfig = null, localSdkConfig = null } = {}) {
  const disk = { appConfig, sdkConfig }
  const calls = { cleanup: 0, ready: 0, errors: [], install: 0, copyApp: 0, copySdk: 0, localReads: 0 }
  const preferences = new Map()
  const preference = {
    get: async (key, fallback) => preferences.get(key) ?? fallback,
    put: (key, value) => preferences.set(key, value),
  }
  const hostBundle = { versionCode: 1, versionName: '1' }
  const platform = { BundleFlag: {}, getBundleInfoForSelf: async () => ({ ...hostBundle }) }
  const timers = new Map()
  let timerId = 0
  const clock = {
    setTimeout(fn, ms) { timers.set(++timerId, { fn, ms }); return timerId },
    clearTimeout(id) { timers.delete(id) },
  }
  const files = {
    initRootDir() {},
    loadJSAppConfig: () => disk.appConfig && {
      config: disk.appConfig, getBoolean: key => Boolean(disk.appConfig[key]),
    },
    loadJSSdkConfig: () => disk.sdkConfig,
    async copyJSAppAndUnZip() { calls.copyApp++; disk.appConfig = { ...localAppConfig } },
    async copyJSSDKAndUnZip() { calls.copySdk++; disk.sdkConfig = { ...localSdkConfig } },
    async clearJSAppHistoryBundle() { calls.cleanup++ }, async clearJSSdkHistoryBundle() { calls.cleanup++ },
  }
  const configParser = { fromJson: x => x?.config ?? x }
  const { DMPBundleLoadInfo } = load('Bundle/Model/DMPBundleLoadInfo.ets')
  const remote = {
    async installInitialPackageIfNeeded() { calls.install++; return false },
    getAppVersionInfo: () => disk.appConfig,
  }
  const loadHost = () => load('Bundle/Loader/DMPReleaseBundleLoader.ets', {
    '../Model/DMPBundleLoadInfo': { DMPBundleLoadInfo },
    '../Util/DMPFileManager': { DMPFileManager: { sharedInstance: () => files } },
    '../Model/DMJSAppBundleConfig': { DMJSAppBundleConfig: configParser },
    '../Model/DMPJSSdkBundleConfig': { DMPJSSdkBundleConfig: configParser },
    '../../Utils/DMPContextUtils': { DMPContextUtils: { ...context, debugMode: hostDebug } },
    '../../Utils/DMPRawFileUtils': { DMPRawFileUtils: { loadFile: (_context, path) => {
      calls.localReads++
      const config = path.startsWith('jsapp/') ? localAppConfig : localSdkConfig
      return config ? JSON.stringify(config) : ''
    } } },
    '../../Utils/DMPMap': { DMPMap: { createFromString: JSON.parse } },
    '../../Utils/DMPStringUtils': { DMPStringUtils: { isNotEmpty: Boolean } },
    '../../EventTrack/DMPLogger': { DMPLogger: logger }, '../../EventTrack/Tags': { Tags: {} },
    '../../Utils/DMPPreference': { DMPPreference: { getInstance: () => preference } },
    '../Model/DMPBundleError': { ErrorCode: { LAUNCH_FAILED: 1, LOAD_LOCAL_BUNDLE_FAILED: 2 } },
    '../DMPRemoteUpdateManager': { DMPRemoteUpdateManager: { sharedInstance: () => remote } },
    '@ohos.bundle.bundleManager': platform,
  }, clock).DMPReleaseBundleLoader
  let Loader = loadHost()
  const app = { appConfig: { isDebugMode: debug } }
  const make = () => new Loader(app)
  const install = loader => loader.install({ appId: 'remote-app', appIndex: 1 }, info => {
    calls.ready++
    assert.equal(info.currentJsAppBundleConfig.versionCode, disk.appConfig.versionCode)
    assert.equal(info.currentJsSdkBundleConfig.versionCode, disk.sdkConfig.versionCode)
  }, undefined, (code, message) => calls.errors.push({ code, message }))
  return { disk, files, calls, remote, hostBundle, make, install, platform, preference, timers, Loader,
    restartHost() { Loader = loadHost() } }
}
for (const mode of [{ debug: true }, { debug: false, hostDebug: true }, { debug: false }]) {
  test(`remote-only cached package survives reopening and cold restart ${JSON.stringify(mode)}`, async () => {
    const f = loaderFixture(mode)
    await f.install(f.make())
    await f.install(f.make())
    assert.equal(f.calls.ready, 2)
    assert.equal(f.calls.errors.length, 0)
    assert.equal(f.disk.appConfig.versionCode, 7)
  })
}
for (const mode of [{ debug: true }, { debug: false, hostDebug: true }, { debug: false }, { debug: true, hostDebug: true }]) {
  test(`bundled package stays updated after activation, reopening and host upgrade ${JSON.stringify(mode)}`, async () => {
    const f = loaderFixture({ ...mode, appConfig: null, sdkConfig: null,
      localAppConfig: { versionCode: 1 }, localSdkConfig: { versionCode: 50 } })
    await f.install(f.make())
    assert.equal(f.calls.copyApp, 1)
    assert.equal(f.calls.copySdk, 1)
    // applyUpdate has activated the downloaded manifest package on disk.
    f.disk.appConfig = { versionCode: 2 }
    for (let restart = 0; restart < 3; restart++) {
      const info = await f.install(f.make())
      assert.equal(info.currentJsAppBundleConfig.versionCode, 2)
    }
    assert.equal(f.calls.localReads, 8, 'each package preparation must compare bundled resource versions')
    f.hostBundle.versionCode++
    f.restartHost()
    const info = await f.install(f.make())
    assert.equal(info.appVersionCode, f.hostBundle.versionCode)
    assert.equal(info.currentJsAppBundleConfig.versionCode, 2)
    assert.equal(f.calls.copyApp, 1, 'older bundled app must not replace the activated remote version')
    assert.equal(f.calls.copySdk, 1, 'equal SDK version must not be reinstalled')
    assert.equal(f.calls.errors.length, 0)
  })
  for (const cachedVersion of [1, 2, 3]) {
    test(`bundled app and SDK use version comparison with cache ${cachedVersion} ${JSON.stringify(mode)}`, async () => {
      const f = loaderFixture({ ...mode, appConfig: { versionCode: cachedVersion }, sdkConfig: { versionCode: cachedVersion },
        localAppConfig: { versionCode: 2 }, localSdkConfig: { versionCode: 2 } })
      const info = await f.install(f.make())
      assert.equal(info.currentJsAppBundleConfig.versionCode, Math.max(2, cachedVersion))
      assert.equal(info.currentJsSdkBundleConfig.versionCode, Math.max(2, cachedVersion))
      assert.equal(f.calls.copyApp, cachedVersion < 2 ? 1 : 0)
      assert.equal(f.calls.copySdk, cachedVersion < 2 ? 1 : 0)
      assert.equal(f.calls.errors.length, 0)
    })
  }
  for (const resource of ['app', 'sdk', 'both']) {
    test(`bundled ${resource} update is detected with unchanged host version ${JSON.stringify(mode)}`, async () => {
      const localAppConfig = { versionCode: 7 }, localSdkConfig = { versionCode: 50 }
      const f = loaderFixture({ ...mode, localAppConfig, localSdkConfig })
      await f.install(f.make())
      if (resource !== 'sdk') localAppConfig.versionCode++
      if (resource !== 'app') localSdkConfig.versionCode++
      const info = await f.install(f.make())
      assert.equal(f.hostBundle.versionCode, 1)
      assert.equal(info.currentJsAppBundleConfig.versionCode, localAppConfig.versionCode)
      assert.equal(info.currentJsSdkBundleConfig.versionCode, localSdkConfig.versionCode)
      await f.install(f.make())
      assert.equal(f.calls.copyApp, resource !== 'sdk' ? 1 : 0)
      assert.equal(f.calls.copySdk, resource !== 'app' ? 1 : 0)
      assert.equal(f.calls.ready, 3)
      assert.equal(f.calls.errors.length, 0)
    })
  }
}
test('missing cached configs are restored without a host version change', async () => {
  const f = loaderFixture({ localAppConfig: { versionCode: 7 }, localSdkConfig: { versionCode: 50 } })
  await f.install(f.make())
  f.disk.appConfig = null
  f.disk.sdkConfig = null
  await f.install(f.make())
  assert.equal(f.calls.ready, 2)
  assert.equal(f.calls.copyApp, 1)
  assert.equal(f.calls.copySdk, 1)
  assert.equal(f.calls.errors.length, 0)
})
test('resource versions remain authoritative when the host version decreases', async () => {
  const localAppConfig = { versionCode: 7 }, localSdkConfig = { versionCode: 50 }
  const f = loaderFixture({ localAppConfig, localSdkConfig })
  await f.install(f.make())
  f.hostBundle.versionCode = 0
  f.restartHost()
  localAppConfig.versionCode++
  localSdkConfig.versionCode++
  const info = await f.install(f.make())
  assert.equal(info.currentJsAppBundleConfig.versionCode, 8)
  assert.equal(info.currentJsSdkBundleConfig.versionCode, 51)
  localAppConfig.versionCode = 6
  localSdkConfig.versionCode = 49
  const reopened = await f.install(f.make())
  assert.equal(reopened.currentJsAppBundleConfig.versionCode, 8)
  assert.equal(reopened.currentJsSdkBundleConfig.versionCode, 51)
  assert.equal(f.calls.copyApp, 1)
  assert.equal(f.calls.copySdk, 1)
  assert.equal(f.calls.errors.length, 0)
})
test('failed bundled SDK update retries with unchanged host version', async () => {
  const localSdkConfig = { versionCode: 50 }
  const f = loaderFixture({ localSdkConfig })
  await f.install(f.make())
  localSdkConfig.versionCode++
  const copy = f.files.copyJSSDKAndUnZip
  f.files.copyJSSDKAndUnZip = async () => { throw new Error('unzip failed') }
  await f.install(f.make())
  assert.equal(f.calls.ready, 1)
  assert.equal(f.calls.errors.length, 1)
  assert.equal(f.calls.cleanup, 2, 'failed update must not clean up cached packages')
  assert.equal(f.disk.sdkConfig.versionCode, 50)
  f.files.copyJSSDKAndUnZip = copy
  const info = await f.install(f.make())
  assert.equal(info.currentJsSdkBundleConfig.versionCode, 51)
  assert.equal(f.calls.ready, 2)
  assert.equal(f.calls.errors.length, 1)
})
test('host-managed package remains authoritative over a newer bundled package', async () => {
  const localAppConfig = { versionCode: 2 }, localSdkConfig = { versionCode: 50 }
  const f = loaderFixture({ appConfig: { versionCode: 1, hostManaged: true }, localAppConfig, localSdkConfig })
  const info = await f.install(f.make())
  assert.equal(info.currentJsAppBundleConfig.versionCode, 1)
  localAppConfig.versionCode++
  localSdkConfig.versionCode++
  const reopened = await f.install(f.make())
  assert.equal(reopened.currentJsAppBundleConfig.versionCode, 1)
  assert.equal(reopened.currentJsSdkBundleConfig.versionCode, 51)
  assert.equal(f.calls.copyApp, 0)
  assert.equal(f.calls.errors.length, 0)
})
test('incomplete configuration reports failure once and skips history cleanup', async () => {
  const f = loaderFixture({ sdkConfig: null })
  await f.install(f.make())
  assert.equal(f.calls.ready, 0)
  assert.equal(f.calls.errors.length, 1)
  assert.equal(f.calls.cleanup, 0)
})
test('a rejected host lookup reports one error and can retry in the same host', async () => {
  const f = loaderFixture()
  f.platform.getBundleInfoForSelf = async () => { throw new Error('version lookup failed') }
  await f.install(f.make())
  assert.equal(f.calls.errors.length, 1)
  assert.match(f.calls.errors[0].message, /version lookup failed/)
  assert.equal(f.calls.cleanup, 0)
  f.platform.getBundleInfoForSelf = async () => f.hostBundle
  await f.install(f.make())
  assert.equal(f.calls.ready, 1)
  assert.equal(f.timers.size, 0)
})
test('successful first manifest installation reloads config from disk', async () => {
  const f = loaderFixture({ appConfig: null })
  f.remote.installInitialPackageIfNeeded = async () => { f.disk.appConfig = { versionCode: 9 }; return true }
  await f.install(f.make())
  assert.equal(f.calls.ready, 1)
  assert.equal(f.calls.errors.length, 0)
})
test('failed manifest installation can retry on the same loader without deleting cached packages', async () => {
  const f = loaderFixture()
  const loader = f.make()
  f.remote.installInitialPackageIfNeeded = async () => { throw new Error('download failed') }
  await f.install(loader)
  assert.equal(f.calls.errors.length, 1)
  assert.equal(f.calls.cleanup, 0)
  assert.equal(f.disk.appConfig.versionCode, 7)
  f.remote.installInitialPackageIfNeeded = async () => false
  await f.install(loader)
  assert.equal(f.calls.ready, 1)
  assert.equal(f.calls.errors.length, 1)
})
const { DMPMap } = load('Utils/DMPMap.ts')
const launchConfig = load('DApp/config/DMPLaunchConfig.ets')
const runtimeDeps = {
  '../Utils/DMPMap': { DMPMap }, '../Utils/DMPContextUtils': { DMPContextUtils: context },
  '../EventTrack/DMPRuntimeDiagnostics': { DMPRuntimeDiagnostics: { launch() {} } },
  '../EventTrack/DMPLogger': { DMPLogger: logger }, '../EventTrack/Tags': { Tags: {} },
  './config/DMPLaunchConfig': launchConfig,
  './DMPMiniProgramPresentationStack': load('DApp/DMPMiniProgramPresentationStack.ets', { '../Utils/DMPMap': { DMPMap } }),
}
const tsUtil = load('Bridges/DMPTSUtil.ts', { ...runtimeDeps, '@kit.ArkTS': { process: { pid: 1, tid: 1 } } })
const bridgeBase = load('Bridges/DMPContainerBridgesModule.ets', {
  ...runtimeDeps, './DMPTSUtil': tsUtil, '../Service/DMPSendableObjects': { AppData: class {} },
})
const { DMPContainerBridgesModuleNavigator } = load('Bridges/DMPContainerBridgesModule+Navigator.ets', {
  ...runtimeDeps, './DMPContainerBridgesModule': bridgeBase, './DMPTSUtil': tsUtil,
})

// Exercise the real router, navigator, retained entry and runtime replacement. Count
// pushes at the NavPathStack boundary so an extra push followed by a pop is visible.
function onlineApp() {
  const f = loaderFixture({ debug: false, appConfig: { versionCode: 61 } })
  const opened = [], stack = [], messages = []
  const { DMPAppManager } = load('DApp/DMPAppManager.ets', {
    ...runtimeDeps, '../Utils/DMPCapsuleAppearance': { DMPCapsuleAppearance: class {} },
  })
  const manager = new DMPAppManager()
  Object.assign(manager, { async collectRetainedApps() {}, observeMemoryPressure() {}, retentionVisibility() {} })
  const remote = {
    isPackageOperationInProgress: () => false,
    async activatePendingUpdate() {
      f.disk.appConfig = { versionCode: f.disk.appConfig.versionCode + 1 }
      return true
    },
  }
  const router = {}
  const request = load('Navigator/DRouterRequest.ets', { ...runtimeDeps, './DRouter': router })
  Object.assign(router, load('Navigator/DRouter.ets', { './DRouterRequest': request }))
  const navStack = {
    size: () => stack.length,
    popToIndex(index) { stack.splice(index + 1) },
    pushPathByName(_name, params) {
      const record = app.navigatorManager.getPageRecordById(params.get('webViewId'))
      const entry = [app.bundleManager.getBundleInfo().currentJsAppBundleConfig.versionCode, record.pagePath]
      opened.push(entry)
      stack.push(entry)
    },
  }
  router.DRouter.getInstance().init(navStack)
  const navDeps = {
    ...runtimeDeps, './DRouter': router, '../Utils/DMPStack': load('Utils/DMPStack.ets'),
    './DMPPageRecord': load('Navigator/DMPPageRecord.ets', {}, { Observed: type => type }),
    './DMPPageStateTeardown': load('Navigator/DMPPageStateTeardown.ets'),
    '../DApp/config/DMPLaunchConfig': launchConfig, '../Bridges/DMPTSUtil': tsUtil,
    '../DPages/DMPPage': { DMPPage: { ROUTE_NAME: 'page' } }, '../DPages/DMPPageStyle': { DMPPageStyle: class {} },
    '../DPages/DMPPageLifecycle': { DMPPageLifecycle: class { onShow() {} onHide() {} onUnload() {} } },
    '@kit.ArkUI': { promptAction: { showToast() {} } },
  }
  const delegate = load('Navigator/DMPNavigatorDelegate.ets', {
    './DMPNavigator': load('Navigator/DMPNavigator.ets', navDeps, { Alignment: { Center: 0 } }),
    './DMPIdProvider': load('Navigator/DMPIdProvider.ets'),
  })
  const appConfig = { DMPLaunchType: { OnLine: 0 } }
  let webViewId = 0
  class WebViewPool {
    getWebViewNodeController() { return { webViewId: ++webViewId, loadResource() {}, dispose() {} } }
  }
  class AppModules {
    constructor(app) { this.navigator = new DMPContainerBridgesModuleNavigator(app) }
    getModuleObjectByMethodName() { return this.navigator }
    setLocationForeground() {}
    dispose() {}
  }
  const { DMPApp } = load('DApp/DMPApp.ets', {
    ...runtimeDeps, './config/DMPAppConfig': appConfig,
    './utils/DMPStatusMonitor': { EngineStatus, StatusMonitor },
    './utils/DMPAppRuntimeLifecycle': load('DApp/utils/DMPAppRuntimeLifecycle.ets'),
    './utils/DMPAppVisibilityLedger': load('DApp/utils/DMPAppVisibilityLedger.ets'),
    './DMPAppManager': { DMPAppManager: { sharedInstance: () => manager } },
    '../Bundle/Util/DMPFileManager': { DMPFileManager: { sharedInstance: () => ({ createLocalBundleDirectoryForApp() {} }) } },
    '../Bundle/Model/DMPBundleInstallConfig': load('Bundle/Model/DMPBundleInstallConfig.ets', {
      '../../DApp/config/DMPAppConfig': appConfig,
    }),
    '../Bundle/DMPRemoteUpdateManager': { DMPRemoteUpdateManager: { sharedInstance: () => remote } },
    '../Bundle/DMPBundleManager': load('Bundle/DMPBundleManager.ets', {
      './Loader/DMPReleaseBundleLoader': { DMPReleaseBundleLoader: f.Loader }, '../DApp/config/DMPAppConfig': appConfig,
    }),
    '../Navigator/DRouter': router, '../Navigator/DMPNavigatorDelegate': delegate,
    '../Navigator/DMPNavigatorManager': load('Navigator/DMPNavigatorManager.ets', navDeps),
    '../Navigator/DMPPageStateTeardown': navDeps['./DMPPageStateTeardown'],
    '../Bridges/DMPAppModuleManagerLifecycle': load('Bridges/DMPAppModuleManagerLifecycle.ets'),
    '../Bridges/DMPAppModuleManager': { DMPAppModuleManager: AppModules },
    '../Bridges/DMPBridges': { DMPBridges: class {} }, '../Bridges/Map/DMPMapBridgeManager': { DMPMapManager: class {} },
    '../Bridges/CanvasExportJobRegistry': { CanvasExportJobRegistry: { activate() {}, deactivate() {} } },
    '../Bridges/Network/DMPWebSocketManager': { DMPWebSocketManager: { sharedInstance: () => ({ disposeOwner() {} }) } },
    '../HybridContainer/DMPWebViewCachePool': { DMPWebViewCachePool: WebViewPool },
    '../Render/DMPRender': { DMPRender: class {} }, '../Container/DMPContainer': { DMPContainer: class {} },
    '../Service/DMPService': { DMPService: class { async flush() {} destroy() {} updateWorkerAppData() {} } },
    '../Service/DMPChannelProxyNext': { DMPChannelProxyNext: { ContainerToService(m) { messages.push(JSON.parse(m.toStr())) } } },
  })
  const app = new DMPApp({ appId: 'remote', launchAppType: 0 }, 1)
  manager.appPools.set(app.appIndex, app)
  app.bundleManager.loadConfigFile = async () => {
    app.bundleManager.bundleAppConfigNext = { entryPagePath: 'home', getRootPackage: () => 'main', getPageConfigNext: () => new DMPMap() }
  }
  app.startEngineService = async () => {}
  app.startMainService = async () => {}
  app.startRemoteUpdateCheck = () => {}
  async function open(config) {
    const target = manager.appWithConfig(app.appConfig)
    await target.startPackageLoader({})
    target.launch(config)
  }
  function delayFirstRoute() {
    const bridge = app.appModuleManager.navigator
    const load = bridge.loadSubPackage.bind(bridge)
    let finish
    bridge.loadSubPackage = (params, callback) => { finish = () => load(params, callback) }
    return () => {
      bridge.loadSubPackage = load
      return finish()
    }
  }
  return { ...f, app, manager, open, opened, stack, navStack, messages, delayFirstRoute }
}

test('loadError settles separate launch waiters and late launch, then permits retry', async () => {
  const { app, opened } = onlineApp(), results = []
  const install = app.bundleManager.install
  app.bundleManager.install = async (_config, _ready, _complete, error) => error(1, 'incomplete')
  app.launch({ completion: result => results.push(result) })
  await app.startPackageLoader({})
  app.launch({ completion: result => results.push(result) })
  assert.deepEqual(results, [false, false])
  assert.equal(app.engineStatus.currentStatus, EngineStatus.STOP)
  app.bundleManager.install = install
  const retry = app.startPackageLoader({})
  app.launch({ completion: result => results.push(result) })
  await retry
  await turn()
  assert.deepEqual(opened, [[61, 'home']])
  assert.deepEqual(results, [false, false, true])
})
test('installer rejection settles completion exactly once and clears waiters', async () => {
  const { app } = onlineApp(), results = []
  const config = { completion: result => results.push(result) }
  app._bundleManager.install = async () => { throw new Error('installer failure') }
  app.launch(config)
  await app.startPackageLoader({}, config)
  app.engineStatus.setStatus(EngineStatus.RUN)
  assert.deepEqual(results, [false])
  assert.equal(app._engineStatus.statusListeners.size, 0)
})


test('applyUpdate reopens the original route twice without a second host query (#446)', async () => {
  const { app, platform, hostBundle, opened, timers } = onlineApp()
  let queries = 0
  platform.getBundleInfoForSelf = () => ++queries === 1 ? Promise.resolve(hostBundle) : new Promise(() => {})
  await app.startPackageLoader({})
  app.launch({ appEntryPath: 'pages/detail', openType: 0 })
  await turn()
  for (const version of [62, 63]) {
    assert.equal(await app.updateApp(), true)
    await turn()
    assert.equal(queries, 1)
    assert.equal(app.engineStatus.currentStatus, EngineStatus.RUN)
    assert.deepEqual(opened.at(-1), [version, 'pages/detail'])
    assert.equal(app.bundleManager.getBundleInfo().cacheVersionCode, hostBundle.versionCode)
  }
  assert.equal(opened.length, 3)
  assert.equal(timers.size, 0)
})

test('an unanswered host lookup stops all waiters, allows retry and ignores the late result (#446)', async () => {
  const { app, platform, timers, calls, opened } = onlineApp()
  const late = Promise.withResolvers()
  const results = []
  platform.getBundleInfoForSelf = () => late.promise
  const request = app.startPackageLoader({})
  app.launch({ completion: ok => results.push(ok) })
  await app.startPackageLoader({})
  app.launch({ completion: ok => results.push(ok) })
  await turn()
  assert.equal(app.engineStatus.currentStatus, EngineStatus.LOADING)
  assert.equal(timers.size, 1)
  const [timeout] = timers.values()
  assert.equal(timeout.ms, 5000)
  timeout.fn()
  await request
  assert.equal(app.engineStatus.currentStatus, EngineStatus.STOP)
  assert.equal(app.engineStatus.statusListeners.size, 0)
  assert.deepEqual(results, [false, false])
  assert.equal(calls.cleanup, 0)
  assert.equal(calls.install, 0)

  platform.getBundleInfoForSelf = async () => ({ versionCode: 3, versionName: '3' })
  await app.startPackageLoader({})
  app.launch({ appEntryPath: 'retry', completion: ok => results.push(ok) })
  late.resolve({ versionCode: 1, versionName: 'stale' })
  await turn()
  assert.equal(app.engineStatus.currentStatus, EngineStatus.RUN)
  assert.equal(app.bundleManager.getBundleInfo().appVersionCode, 3)
  assert.equal(calls.install, 1)
  assert.deepEqual(opened, [[61, 'retry']])
  assert.deepEqual(results, [false, false, true])
  assert.equal(timers.size, 0)
})

test('a stalled preference read after activation can retry on the same instance with the new version', async () => {
  const { app, preference, timers, opened, calls } = onlineApp()
  await app.startPackageLoader({})
  app.launch({ appEntryPath: 'pages/detail' })
  await turn()
  const read = preference.get
  const pending = Promise.withResolvers()
  preference.get = (key, fallback) => key.endsWith('_versionCode') ? pending.promise : read(key, fallback)
  assert.equal(await app.updateApp(), true)
  await turn()
  assert.equal(app.engineStatus.currentStatus, EngineStatus.LOADING)
  assert.equal(timers.size, 1)
  timers.values().next().value.fn()
  await turn()
  assert.equal(app.engineStatus.currentStatus, EngineStatus.STOP)
  assert.equal(app.engineStatus.statusListeners.size, 0)
  assert.equal(calls.install, 1)
  preference.get = read
  await app.startPackageLoader({})
  app.launch({ appEntryPath: 'pages/retry' })
  pending.resolve(0)
  await turn()
  assert.equal(app.engineStatus.currentStatus, EngineStatus.RUN)
  assert.deepEqual(opened, [[61, 'pages/detail'], [62, 'pages/retry']])
  assert.equal(calls.install, 2)
  assert.equal(timers.size, 0)
})

test('a host lookup returning after runtime teardown cannot start an obsolete installation', async () => {
  const { app, platform, calls, opened } = onlineApp()
  const pending = Promise.withResolvers()
  platform.getBundleInfoForSelf = () => pending.promise
  const request = app.startPackageLoader({})
  await turn()
  app.destroyEngine()
  pending.resolve({ versionCode: 1, versionName: '1' })
  await request
  assert.equal(calls.install, 0)
  assert.equal(calls.cleanup, 0)
  assert.deepEqual(opened, [])
})

test('a slow host lookup cannot consume the timeout of another app or clear its cached result', async () => {
  const f = loaderFixture()
  const blocked = Promise.withResolvers()
  let queries = 0
  f.platform.getBundleInfoForSelf = () => ++queries === 1 ? blocked.promise : Promise.resolve(f.hostBundle)
  const first = f.install(f.make())
  await turn()
  const [timeout] = f.timers.values()
  const ready = []
  const second = f.make().install({ appId: 'other-app', appIndex: 2 }, info => ready.push(info.appId))
  await turn()
  assert.deepEqual(ready, ['other-app'])
  timeout.fn()
  await Promise.all([first, second])
  assert.equal(f.calls.errors.length, 1)
  await f.install(f.make())
  assert.equal(queries, 2)
  assert.equal(f.calls.ready, 1)
  assert.equal(f.timers.size, 0)
})

test('four simultaneous launches push once and each receives the accepted route (#446)', async () => {
  const { app, open, opened, stack, hostBundle, platform, messages } = onlineApp()
  const pending = Promise.withResolvers()
  platform.getBundleInfoForSelf = () => pending.promise
  const results = []
  const entry = id => ({
    appEntryPath: '/pages/detail', query: new DMPMap({ id: '42' }), completion: ok => results.push([id, ok]),
  })
  await app.startDimina({}, entry(0))
  await Promise.all([open(entry(1)), open(entry(2)), open(entry(3))])
  assert.deepEqual(opened, [])
  assert.deepEqual(results, [])
  pending.resolve(hostBundle)
  await turn()
  app.notifyServiceReady()
  assert.deepEqual(opened, [[61, 'pages/detail']])
  assert.deepEqual(stack, opened)
  assert.deepEqual(results, [[0, true], [1, true], [2, true], [3, true]])
  assert.equal(messages.filter(m => m.type === 'appShow').length, 0)
  assert.equal(app.engineStatus.statusListeners.size, 0)
})

test('a rejected first push fails all waiting callers and permits a fresh launch', async () => {
  const { app, open, navStack, stack, messages, delayFirstRoute } = onlineApp()
  const results = []
  let pushes = 0
  const push = navStack.pushPathByName
  navStack.pushPathByName = () => { pushes++; throw new Error('route rejected') }
  const finishRoute = delayFirstRoute()
  await app.startDimina({}, { appEntryPath: 'original', completion: ok => results.push([0, ok]) })
  await open({ appEntryPath: 'original', completion: ok => results.push([1, ok]) })
  await turn()
  assert.equal(app.engineStatus.currentStatus, EngineStatus.RUN)
  await open({ appEntryPath: 'other', completion: ok => results.push([2, ok]) })
  assert.deepEqual(results, [])
  await finishRoute()
  app.notifyServiceReady()
  assert.equal(pushes, 1)
  assert.deepEqual(stack, [])
  assert.deepEqual(results, [[0, false], [1, false], [2, false]])
  assert.equal(messages.filter(m => m.type === 'appShow').length, 0)
  assert.equal(app.engineStatus.statusListeners.size, 0)
  navStack.pushPathByName = push
  await open({ appEntryPath: 'retry', completion: ok => results.push([3, ok]) })
  assert.deepEqual(results.at(-1), [3, true])
  assert.deepEqual(stack, [[61, 'retry']])
  assert.equal(app.navigatorManager.navigationPageCount(), 1)
})

test('a different entry during applyUpdate reaches App.onShow without pushing another page', async () => {
  const { app, open, opened, stack, messages, preference } = onlineApp()
  await open({ appEntryPath: 'original', query: new DMPMap({ id: 'old' }) })
  await turn()
  app.notifyServiceReady()
  const blocked = Promise.withResolvers()
  const read = preference.get
  preference.get = (key, fallback) => key.endsWith('_versionCode') ? blocked.promise : read(key, fallback)
  await app.updateApp()
  await turn()
  const results = []
  await open({ appEntryPath: '/pages/second', query: new DMPMap({ id: 'new' }),
    scene: 1037, referrerInfo: new DMPMap({ appId: 'from' }), completion: ok => results.push(ok) })
  assert.deepEqual(results, [])
  blocked.resolve(1)
  await turn()
  app.notifyServiceReady()
  assert.deepEqual(opened, [[61, 'original'], [62, 'original']])
  assert.deepEqual(stack, [[62, 'original']])
  assert.deepEqual(results, [true])
  assert.deepEqual(messages.filter(m => m.type === 'appShow').map(m => m.body), [{
    bridgeId: app.currentWebViewId, path: 'pages/second', pagePath: 'pages/second',
    query: { id: 'new' }, scene: 1037, referrerInfo: { appId: 'from' },
  }])
})

for (const [method, stage] of [['reset', 'preferences'], ['reset', 'route'], ['restart', 'route']]) {
  test(`${method} during ${stage} cancels the old launch and ignores its late callback`, async () => {
    const { app, preference, opened, calls, delayFirstRoute } = onlineApp()
    const blocked = Promise.withResolvers()
    const read = preference.get
    const finish = stage === 'preferences' ? () => blocked.resolve('old') : delayFirstRoute()
    if (stage === 'preferences') preference.get = () => blocked.promise
    const previous = app.engineStatus, results = []
    await app.startDimina({}, { appEntryPath: 'old', completion: ok => results.push(['old', ok]) })
    await turn()
    preference.get = read
    const next = { appEntryPath: 'new', completion: ok => results.push(['new', ok]) }
    if (method === 'restart') await app.reEnter(next)
    else app.resetAndStartDimina(next)
    await turn()
    await finish()
    await turn()
    assert.equal(app.engineStatus.currentStatus, EngineStatus.RUN)
    assert.deepEqual(opened, [[61, 'new']])
    assert.equal(calls.install, stage === 'preferences' ? 1 : 2)
    assert.deepEqual(results, [['old', false], ['new', true]])
    assert.equal(previous.statusListeners.size, 0)
    assert.equal(app.engineStatus.statusListeners.size, 0)
  })
}

test('a direct reset replaces the active page on the shared navigation stack', async () => {
  const { app, open, stack } = onlineApp()
  await open({ appEntryPath: 'old' })
  await turn()
  app.resetAndStartDimina({ appEntryPath: 'new' })
  await turn()
  assert.deepEqual(stack, [[61, 'new']])
})

for (const success of [false, true]) {
  test(`throwing host completions do not strand other callers (success=${success})`, async () => {
    const { app, open, opened, platform, hostBundle } = onlineApp()
    const pending = Promise.withResolvers()
    platform.getBundleInfoForSelf = () => pending.promise
    const results = []
    const entry = id => ({ appEntryPath: 'home', completion(ok) {
      results.push([id, ok])
      if (id !== 2) throw new Error('host callback failed')
    } })
    await app.startDimina({}, entry(0))
    await open(entry(1))
    await open(entry(2))
    if (success) pending.resolve(hostBundle)
    else pending.reject(new Error('metadata failed'))
    await turn()
    assert.deepEqual(results, [[0, success], [1, success], [2, success]])
    assert.deepEqual(opened, success ? [[61, 'home']] : [])
    assert.equal(app.engineStatus.currentStatus, success ? EngineStatus.RUN : EngineStatus.STOP)
    assert.equal(app.engineStatus.statusListeners.size, 0)
  })
}

test('a click during the old Worker flush only opens on version 62 (#446)', async () => {
  const { app, open, opened, stack, messages } = onlineApp()
  await open({ appEntryPath: 'original' })
  await turn()
  app.notifyServiceReady()
  const barrier = Promise.withResolvers(), results = []
  app.service.flush = () => barrier.promise
  const update = app.updateApp()
  await turn()
  await open({ appEntryPath: 'new-entry', completion: ok => results.push(ok) })
  assert.deepEqual(opened, [[61, 'original']])
  assert.deepEqual(stack, [])
  assert.deepEqual(results, [])
  barrier.resolve()
  assert.equal(await update, true)
  await turn()
  app.notifyServiceReady()
  assert.deepEqual(opened, [[61, 'original'], [62, 'original']])
  assert.deepEqual(stack, [[62, 'original']])
  assert.deepEqual(results, [true])
  assert.equal(messages.filter(m => m.type === 'appShow').at(-1)?.body.path, 'new-entry')
})

test('an old loader becoming ready during Worker flush cannot open a page', async () => {
  const { app, opened, stack, preference } = onlineApp()
  const blocked = Promise.withResolvers(), barrier = Promise.withResolvers()
  const read = preference.get
  preference.get = () => blocked.promise
  const results = []
  await app.startDimina({}, { appEntryPath: 'old', completion: ok => results.push(['old', ok]) })
  await turn()
  app.service.flush = () => barrier.promise
  const restart = app.reEnter({ appEntryPath: 'new', completion: ok => results.push(['new', ok]) })
  preference.get = read
  blocked.resolve('old')
  await turn()
  assert.deepEqual(opened, [])
  barrier.resolve()
  await restart
  await turn()
  assert.deepEqual(opened, [[61, 'new']])
  assert.deepEqual(stack, opened)
  assert.deepEqual(results, [['old', false], ['new', true]])
})

test('a failed Worker flush releases queued clicks and allows the next launch', async () => {
  const { app, open, opened } = onlineApp()
  await open({ appEntryPath: 'original' })
  await turn()
  const barrier = Promise.withResolvers(), results = []
  app.service.flush = () => barrier.promise
  const restart = app.reEnter({ appEntryPath: 'restart', completion: ok => results.push(['restart', ok]) })
  await open({ appEntryPath: 'repeat', completion: ok => results.push(['repeat', ok]) })
  barrier.reject(new Error('flush failed'))
  await assert.rejects(restart, /flush failed/)
  await open({ appEntryPath: 'retry', completion: ok => results.push(['retry', ok]) })
  assert.deepEqual(results, [['restart', false], ['repeat', false], ['retry', true]])
  assert.deepEqual(opened, [[61, 'original'], [61, 'retry']])
})

test('restartMiniProgram handles a Worker failure without an unhandled route rejection', async () => {
  const { app, manager, open } = onlineApp()
  await open({ appEntryPath: 'original' })
  await turn()
  app.service.flush = async () => { throw new Error('flush failed') }
  await assert.rejects(manager.restartMiniProgram(app, 'restart', async () => {}), /fail/)
  await turn()
})

for (const reuse of [false, true]) {
  test(`a synchronous retry cannot receive the previous STOP (reuse config=${reuse})`, async () => {
    const { app, platform, hostBundle, opened } = onlineApp()
    const results = []
    let attempts = 0
    platform.getBundleInfoForSelf = async () => {
      if (++attempts === 1) throw new Error('metadata failed')
      return hostBundle
    }
    const config = { appEntryPath: 'first', completion(ok) {
      results.push(['first', ok])
      const retry = reuse ? config : {}
      retry.appEntryPath = 'retry'
      retry.completion = result => results.push(['retry', result])
      if (!ok) app.startDimina({}, retry)
    } }
    await app.startDimina({}, config)
    await turn()
    assert.equal(attempts, 2)
    assert.deepEqual(opened, [[61, 'retry']])
    assert.deepEqual(results, [['first', false], ['retry', true]])
    assert.equal(app.engineStatus.statusListeners.size, 0)
  })
}
