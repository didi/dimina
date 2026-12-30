// Exercise production ArkTS loader/app methods with filesystem and platform services replaced.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
function concurrentSdkFixture(cachedVersion) {
  const localSdkConfig = { versionCode: 51 }
  const f = loaderFixture({ sdkConfig: cachedVersion ? { versionCode: cachedVersion } : null, localSdkConfig })
  const writes = [], ready = [], failures = []
  f.files.copyJSSDKAndUnZip = version => new Promise((resolve, reject) => {
    writes.push({
      version: Number(version),
      finish() { f.disk.sdkConfig = { versionCode: Number(version) }; resolve() },
      fail() { reject(new Error('SDK unzip failed')) },
    })
  })
  let index = 0
  const start = (appId, version = 51) => {
    localSdkConfig.versionCode = version
    const appIndex = ++index
    const loader = new f.Loader({ appConfig: { appId }, appIndex, runtimeGeneration: 1 })
    return loader.install({ appId, appIndex },
      info => ready.push([info.appId, info.currentJsSdkBundleConfig.versionCode]),
      undefined, (_code, message) => failures.push([appId, message]))
  }
  return { ...f, writes, ready, failures, start }
}

for (const cached of [null, 50]) {
  test(`two apps share one bundled SDK ${cached ? 'upgrade' : 'cold install'} (#475)`, async () => {
    const f = concurrentSdkFixture(cached)
    const launches = [f.start('card-a'), f.start('card-b')]
    await turn()
    assert.deepEqual(f.writes.map(w => w.version), [51])
    assert.deepEqual(f.ready, [])
    assert.equal(f.calls.install, 0)
    assert.equal(f.calls.cleanup, 0)
    f.writes[0].finish()
    await Promise.all(launches)
    assert.deepEqual(f.ready.sort(), [['card-a', 51], ['card-b', 51]])
    assert.deepEqual(f.failures, [])
    assert.equal(f.calls.install, 2, 'each app must finish its own manifest installation')
  })
}

test('a slow app manifest does not block a sibling after the shared SDK is ready (#475)', async () => {
  const f = concurrentSdkFixture(null)
  let release
  const slow = new Promise(resolve => { release = resolve })
  f.remote.installInitialPackageIfNeeded = async app => {
    if (app.appConfig.appId === 'slow') await slow
    return false
  }
  const launches = [f.start('slow'), f.start('sibling')]
  await turn()
  assert.equal(f.writes.length, 1)
  f.writes[0].finish()
  await turn()
  assert.deepEqual(f.ready, [['sibling', 51]])
  release()
  await Promise.all(launches)
  assert.deepEqual(f.ready, [['sibling', 51], ['slow', 51]])
  assert.deepEqual(f.failures, [])
})

test('a rejected shared SDK install fails both waiters once and the next launch retries (#475)', async () => {
  const f = concurrentSdkFixture(50)
  const launches = [f.start('card-a'), f.start('card-b')]
  await turn()
  assert.equal(f.writes.length, 1)
  f.writes[0].fail()
  await Promise.all(launches)
  assert.deepEqual(f.failures.map(([app]) => app).sort(), ['card-a', 'card-b'])
  assert.ok(f.failures.every(([, message]) => message.includes('SDK unzip failed')))
  assert.equal(f.disk.sdkConfig.versionCode, 50)
  assert.equal(f.calls.cleanup, 0)
  const retry = f.start('card-a')
  await turn()
  assert.equal(f.writes.length, 2)
  f.writes[1].finish()
  await retry
  assert.deepEqual(f.ready, [['card-a', 51]])
})

for (const [first, next] of [[51, 52], [52, 51]]) {
  test(`concurrent SDK versions ${first} then ${next} cannot mix files or downgrade the cache (#475)`, async () => {
    const f = concurrentSdkFixture(50)
    const a = f.start('first', first)
    await turn()
    const b = f.start('next', next)
    await turn()
    const hit = f.start('cached', 50)
    await turn()
    assert.deepEqual(f.ready, [['cached', 50]], 'a valid cache hit must not wait for another version')
    assert.deepEqual(f.writes.map(w => w.version), [first])
    f.writes[0].finish()
    await turn()
    assert.deepEqual(f.writes.map(w => w.version), first < next ? [51, 52] : [52])
    if (first < next) f.writes[1].finish()
    await Promise.all([a, b, hit])
    assert.deepEqual(f.ready.sort(), [['cached', 50], ['first', first], ['next', 52]])
    assert.deepEqual(f.failures, [])
    assert.equal(f.disk.sdkConfig.versionCode, 52)
  })
}

test('an unrelated app can install its own SDK version after a shared write fails (#475)', async () => {
  const f = concurrentSdkFixture(50)
  const a = f.start('first', 51)
  await turn()
  const b = f.start('next', 52)
  await turn()
  f.writes[0].fail()
  await turn()
  assert.deepEqual(f.writes.map(w => w.version), [51, 52])
  f.writes[1].finish()
  await Promise.all([a, b])
  assert.deepEqual(f.failures.map(([app]) => app), ['first'])
  assert.deepEqual(f.ready, [['next', 52]])
})

test('the shared SDK publishes a complete matching version and retries a partial extraction (#475)', async t => {
  const sandbox = fs.mkdtempSync(join(tmpdir(), 'dimina-sdk-install-'))
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }))
  const root = join(sandbox, 'jssdk')
  fs.mkdirSync(join(root, '50'), { recursive: true })
  fs.writeFileSync(join(root, 'config.json'), JSON.stringify({ versionCode: 50 }))
  let rawVersion = 51, complete = false
  const { DMPFileManager } = load('Bundle/Util/DMPFileManager.ets', {
    '@ohos.file.fs': {
      accessSync: fs.existsSync, statSync: fs.statSync, readTextSync: path => fs.readFileSync(path, 'utf8'),
      mkdir: async (path, recursive = false) => fs.mkdirSync(path, { recursive }),
      rmdirSync: path => fs.rmSync(path, { recursive: true }),
      copyFileSync: fs.copyFileSync, unlinkSync: fs.unlinkSync, renameSync: fs.renameSync, moveFileSync: fs.renameSync,
    },
    '../../Utils/DMPContextUtils': { DMPContextUtils: context },
    '../../Utils/DMPMap': load('Utils/DMPMap.ts'),
    '../../Utils/DMPRawFileUtils': { DMPRawFileUtils: {
      copyRawFileToSandBox(_, source, dest) {
        fs.writeFileSync(dest, source.endsWith('.zip') ? 'archive' : JSON.stringify({ versionCode: rawVersion }))
      },
    } },
    './DMPUnzipManager': { DMPUnzipManager: {
      async unzipFileAtPathAsync(_, path) {
        fs.mkdirSync(join(path, 'main', 'assets'), { recursive: true })
        fs.writeFileSync(join(path, 'main', 'assets', 'service.js'), 'sdk')
        if (complete) fs.writeFileSync(join(path, 'main', 'pageFrame.html'), 'page')
        return complete
      },
    } },
  })
  const manager = Object.create(DMPFileManager.prototype)
  manager.sandboxPath = sandbox
  await assert.rejects(manager.copyJSSDKAndUnZip('51'), /解压/)
  assert.deepEqual(fs.readdirSync(root).sort(), ['50', 'config.json'])
  complete = true
  rawVersion = 52
  await assert.rejects(manager.copyJSSDKAndUnZip('51'), /version/)
  assert.equal(manager.loadJSSdkConfig().getNumber('versionCode'), 50)
  assert.deepEqual(fs.readdirSync(root).sort(), ['50', 'config.json'])
  rawVersion = 51
  await manager.copyJSSDKAndUnZip('51')
  assert.deepEqual(fs.readdirSync(root).sort(), ['50', '51', 'config.json'])
  assert.equal(manager.loadJSSdkConfig().getNumber('versionCode'), 51)
  assert.equal(fs.readFileSync(join(root, '51', 'main', 'assets', 'service.js'), 'utf8'), 'sdk')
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
function onlineApp(embeddedStack) {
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
    dispose() {}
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
  const { DMPEmbeddedHost, DMPViewport } = load('Container/DMPEmbeddedHost.ets', {
    ...runtimeDeps, '../Navigator/DRouter': router,
    '../DApp/DMPMiniProgramPresentationStack': runtimeDeps['./DMPMiniProgramPresentationStack'],
  })
  const embedded = embeddedStack && new DMPEmbeddedHost(embeddedStack, new DMPViewport(350, 320))
  const app = new DMPApp({ appId: 'remote', launchAppType: 0 }, 1, embedded)
  if (embedded) {
    embedded.rootIndex = app.appIndex
    embedded.presentations.ensureRoot(app.appIndex, app.appConfig.appId)
  }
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

test('an embedded launch and teardown only change their own NavPathStack (#475)', async () => {
  const local = []
  const { app, stack, opened, manager } = onlineApp({
    size: () => local.length,
    pushPathByName: (_, params) => local.push(params.get('webViewId')),
    getParamByIndex: index => new DMPMap({ appIndex: app.appIndex, webViewId: local[index] }),
    popToIndex: index => local.splice(index + 1),
  })
  stack.push('native host')
  assert.equal(manager.getPresentedApp(), undefined)
  assert.equal(manager.getPresentedApp(app.embeddedHost), app)
  assert.throws(() => manager.appWithConfig(app.appConfig), /already embedded/)
  await app.startPackageLoader({})
  app.launch({ appEntryPath: 'pages/card', openType: 0 })
  await turn()
  assert.deepEqual(stack, ['native host'])
  assert.deepEqual(opened, [])
  assert.deepEqual(local, [app.currentWebViewId])
  await app.closeDimina()
  assert.deepEqual(local, [])
  assert.deepEqual(stack, ['native host'])
})

test('a card closes its media preview with its page and leaves the opener untouched (#475)', async () => {
  const opener = new DMPMap({ appIndex: 30, webViewId: 40 })
  const local = [opener]
  const { app } = onlineApp({
    size: () => local.length,
    pushPathByName: (_, params) => local.push(params),
    getParamByIndex: index => local[index],
    popToIndex: index => local.splice(index + 1),
  })
  await app.startPackageLoader({})
  app.launch({ appEntryPath: 'pages/card', openType: 0 })
  await turn()
  app.router.build('onetravel://dimina/photopreview')
    .putExtra('appIndex', app.appIndex).putExtra('urls', ['photo.png']).setNavMode(0).start()
  assert.equal(local.length, 3)
  app.router.dismissPreviews(app.appIndex)
  assert.equal(local.length, 2)
  assert.equal(local.at(-1).get('webViewId'), app.currentWebViewId)
  app.router.build('onetravel://dimina/photopreview')
    .putExtra('appIndex', app.appIndex).putExtra('urls', ['second.png']).setNavMode(0).start()
  assert.equal(local.length, 3)
  await app.closeDimina()
  assert.deepEqual(local, [opener])
})

test('a covered card cannot navigate through its guest’s destination (#475)', async () => {
  const local = []
  const { app } = onlineApp({
    size: () => local.length,
    pushPathByName: (_, params) => local.push(params),
    getParamByIndex: index => local[index],
    popToIndex: index => local.splice(index + 1),
    pop: () => local.pop(),
  })
  await app.startPackageLoader({})
  app.launch({ appEntryPath: 'pages/card', openType: 0 })
  await turn()
  app.embeddedHost.presentations.push(app.appIndex, 30, 'guest')
  const guest = new DMPMap({ appIndex: 30, webViewId: 12 })
  local.push(guest)
  const nav = app.navigatorManager.getCurNavigator().getNavigator()
  await assert.rejects(nav.pop(), /background/)
  await assert.rejects(nav.navigateTo(1, new DMPMap({ pagePath: 'pages/other' })), /background/)
  await assert.rejects(nav.redirectTo(1, new DMPMap({ pagePath: 'pages/other' })), /background/)
  await assert.rejects(nav.relaunchTo(new DMPMap({ pagePath: 'pages/other' })), /background/)
  await assert.rejects(nav.switchTab(new DMPMap({ pagePath: 'pages/other' })), /background/)
  assert.equal(local.length, 2)
  assert.equal(local.at(-1), guest)
  assert.equal(nav.pageCount(), 1)
})

test('disposing a card releases WebViews not yet handed to the navigator (#475)', () => {
  const { app } = onlineApp({})
  const releases = []
  const { DMPWebViewCachePool } = load('HybridContainer/DMPWebViewCachePool.ets', runtimeDeps)
  const pool = new DMPWebViewCachePool(app)
  app._webViewCachePool = pool
  pool.generalCachePool.push({ dispose: () => releases.push('idle') })
  pool.fullCachePool.set('tabs/home', { webViewNodeController: { dispose: () => releases.push('preloaded') } })
  app.destroyEngine()
  app.destroyEngine()
  assert.deepEqual(releases.sort(), ['idle', 'preloaded'])
  assert.equal(pool.generalCachePool.length, 0)
  assert.equal(pool.fullCachePool.size, 0)
})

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

test('embedded resize updates Worker metrics before events without changing the display snapshot (#475)', () => {
  const device = new DMPMap({
    screenWidth: 390, screenHeight: 844, windowWidth: 390, windowHeight: 791, statusBarHeight: 44,
    safeArea: new DMPMap({ top: 44, bottom: 835 }),
  })
  const host = load('Container/DMPEmbeddedHost.ets', runtimeDeps)
  const metrics = load('Utils/DMPHostEnvBuilder.ets', {
    './DMPDeviceUtils': { DMPDeviceUtil: { getSafeAreaAndDisplayWHSync: () => device } },
    './DMPMap': { DMPMap }, './DMPContextUtils': { DMPContextUtils: context },
    '@kit.LocalizationKit': { i18n: { System: { getSystemLocale: () => 'zh' } } },
  })
  const trace = []
  const { DMPContainer, ResourceLoadType } = load('Container/DMPContainer.ets', {
    ...runtimeDeps, './DMPEmbeddedHost': host, '../Bridges/DMPTSUtil': tsUtil,
    '../Utils/DMPHostEnvBuilder': metrics,
    '../Service/DMPChannelProxyNext': {
      DMPChannelProxyNext: { ContainerToService: message => trace.push(JSON.parse(message.toStr())) },
    },
  })
  const records = [{}, {}]
  const app = {
    appConfig: { appId: 'card' }, appIndex: 1, currentWebViewId: 1, isVisible: true,
    embeddedHost: { size: new host.DMPViewport(350, 320) },
    bundleManager: { getJsAppModuleConfig: () => undefined },
    navigatorManager: {
      getPageRecordById: id => records[id - 1],
      findNavigatorByWebViewId: () => undefined,
    },
  }
  const container = new DMPContainer(app)
  container.windowResizeCallback = event => trace.push({ type: 'window', body: JSON.parse(event.toStr()) })
  container.loadResourceService(1, 'pages/card')
  const initial = trace.shift().body.hostEnv
  assert.equal(initial.systemInfo.windowWidth, 350)
  assert.equal(initial.systemInfo.windowHeight, 320)
  assert.equal(initial.systemInfo.screenWidth, 390)
  assert.equal(initial.systemInfo.screenHeight, 844)
  assert.equal(initial.systemInfo.statusBarHeight, 0)
  assert.deepEqual(initial.systemInfo.safeArea, { left: 0, top: 0, right: 350, bottom: 320, width: 350, height: 320 })
  assert.equal(initial.menuRect.width, 0)
  // A layout change during startup waits for the page rather than losing the event.
  container.measureEmbeddedPage(1, 280, 260)
  assert.deepEqual(trace, [])
  container.hasLoadResource(1, ResourceLoadType.ServiceLoaded)
  container.embeddedDomReady(1)
  assert.deepEqual(trace.map(msg => msg.type), ['hostEnvUpdate', 'window', 'pageResize'])
  assert.equal(trace[0].body.systemInfo.windowWidth, 280)
  assert.deepEqual(trace[1].body.size, { windowWidth: 280, windowHeight: 260 })
  assert.deepEqual(trace[2].body, { bridgeId: 1, size: trace[1].body })
  trace.length = 0
  container.measureEmbeddedPage(1, 0, 0)
  container.measureEmbeddedPage(1, 280.1, 260.3)
  assert.deepEqual(trace, [])

  // Resize while a second page is on top, then restore the first one.
  app.currentWebViewId = 2
  container.measureEmbeddedPage(2, 280, 260)
  container.loadResourceService(2, 'pages/detail')
  container.embeddedDomReady(2)
  trace.length = 0
  container.measureEmbeddedPage(1, 350, 320)
  container.measureEmbeddedPage(2, 350, 320)
  app.currentWebViewId = 1
  container.refreshEmbeddedPage(1)
  assert.deepEqual(trace.map(m => m.type), ['hostEnvUpdate', 'window', 'pageResize', 'hostEnvUpdate', 'pageResize'])
  assert.deepEqual(trace.filter(m => m.type === 'pageResize').map(m => m.body.bridgeId), [2, 1])
  assert.equal(metrics.DMPHostEnvBuilder.windowMetrics({}), device)
  assert.equal(device.getNumber('windowWidth'), 390)
  assert.equal(device.get('safeArea').getNumber('top'), 44)

  // The opener still owns its own current page while a guest covers the
  // card. Defer delivery until the opener appears, using just its latest size.
  trace.length = 0
  app.isVisible = false
  container.measureEmbeddedPage(1, 300, 250)
  container.measureEmbeddedPage(1, 280, 240)
  assert.deepEqual(trace, [])
  app.isVisible = true
  container.refreshEmbeddedPage(1)
  assert.deepEqual(trace.map(m => m.type), ['hostEnvUpdate', 'window', 'pageResize'])
  assert.deepEqual(trace[1].body.size, { windowWidth: 280, windowHeight: 240 })
  trace.length = 0
  app.embeddedHost.disposed = true
  container.measureEmbeddedPage(1, 230, 200)
  assert.deepEqual(trace, [])

  // A warm WebView can request a tab's resources before its NodeContainer
  // is attached. The tab bar is outside the page's usable window.
  app.embeddedHost.disposed = false
  const config = { getRootPackage: () => 'main', isTabBarPage: () => true }
  app.bundleManager.getJsAppModuleConfig = () => config
  records[0] = {}
  const tabs = new DMPContainer(app)
  tabs.loadResourceService(1, 'pages/home')
  assert.deepEqual(trace, [])
  tabs.measureEmbeddedPage(1, 350, 0)
  assert.deepEqual(trace, [])
  tabs.measureEmbeddedPage(1, 350, 270)
  assert.deepEqual(trace.map(m => m.type), ['loadResource'])
  assert.equal(trace.shift().body.hostEnv.systemInfo.windowHeight, 270)
  tabs.hasLoadResource(1, ResourceLoadType.ServiceLoaded)
  tabs.embeddedDomReady(1)
  assert.deepEqual(trace.map(m => m.type), ['hostEnvUpdate'])

  // The next page may start at a different height (no tab bar). A resize
  // to the last tab's height is still a change for the active window.
  trace.length = 0
  tabs.windowResizeCallback = event => trace.push({ type: 'window', body: JSON.parse(event.toStr()) })
  app.embeddedHost.size = new host.DMPViewport(350, 300)
  tabs.measureEmbeddedPage(1, 350, 250)
  assert.deepEqual(trace.map(m => m.type), ['hostEnvUpdate', 'window', 'pageResize'])
  app.currentWebViewId = 2
  app.bundleManager.getJsAppModuleConfig = () => undefined
  records[1] = {}
  tabs.loadResourceService(2, 'pages/detail')
  tabs.measureEmbeddedPage(2, 350, 300)
  tabs.embeddedDomReady(2)
  trace.length = 0
  app.embeddedHost.size = new host.DMPViewport(350, 250)
  tabs.measureEmbeddedPage(2, 350, 250)
  assert.deepEqual(trace.map(m => m.type), ['hostEnvUpdate', 'window', 'pageResize'])
})

test('embedded back dismisses the top prompt before the host route (#475)', () => {
  const { DMPPageRecord } = load('Navigator/DMPPageRecord.ets', {}, { Observed: type => type })
  const page = new DMPPageRecord(1, 0, 'pages/card', undefined, 1, {})
  const events = []
  page.actionSheetController = {
    onCancelListener: () => events.push('sheet'),
    onSelectListener: index => events.push(index),
  }
  page.embeddedModal = {
    cancel: () => { page.embeddedModal = undefined; events.push('modal') },
  }
  page.embeddedSheet = { items: ['first', 'second'] }
  assert.equal(page.consumeEmbeddedBack(), true)
  assert.equal(page.consumeEmbeddedBack(), true)
  assert.equal(page.consumeEmbeddedBack(), false)
  page.embeddedSheet = { items: ['first', 'second'] }
  page.dismissEmbeddedSheet(1)
  page.dismissEmbeddedSheet()
  page.embeddedModal = { showCancel: false, cancel: () => events.push('unexpected') }
  assert.equal(page.consumeEmbeddedBack(), true)
  assert.deepEqual(events, ['sheet', 'modal', 1])
})
