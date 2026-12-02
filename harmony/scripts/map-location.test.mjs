import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import vm from 'node:vm'

const require = createRequire(new URL('../../fe/packages/compiler/package.json', import.meta.url))
const { transformSync } = require('esbuild')
const sourceRoot = new URL('../dimina/src/main/ets/', import.meta.url)

function load(name, dependencies = {}, globals = {}, logicOnly = false) {
  const source = fs.readFileSync(new URL(name, sourceRoot), 'utf8')
  const { code } = transformSync(logicOnly ? source.split('\n@Builder\n')[0] : source,
    { loader: 'ts', format: 'cjs', target: 'es2022' })
  const module = { exports: {} }
  vm.runInNewContext(code, {
    module, setTimeout, clearTimeout, ...globals, require: key => dependencies[key] ?? {},
  })
  return module.exports
}

const mapModule = load('Utils/DMPMap.ts')
const { DMPMap } = mapModule

function pickerFixture(notifyDisappearance = false) {
  const outcomes = []
  const resources = []
  let options, closes = 0
  const prompt = {
    async openCustomDialog(_content, dialogOptions) { options = dialogOptions },
    async closeCustomDialog() {
      closes++
      if (notifyDisappearance) options.onDidDisappear()
    },
  }
  class ComponentContent {
    dispose() { resources.push('content') }
  }
  const { DMPChooseLocation } = load('Map/DMPChooseLocation.ets', {
    '@kit.ArkUI': { ComponentContent },
    '../Utils/DMPMap': mapModule,
    './DMPMapProvider': { DMPMapProviders: { create(_params, events) {
      events.ready()
      return { async invoke() {}, destroy() { resources.push('handle') } }
    } } },
  }, {
    wrapBuilder: () => {}, locationPickerBuilder: () => {},
    DialogAlignment: { Center: 0 }, DismissReason: { PRESS_BACK: 0 },
  }, true)
  const initial = new DMPMap({ latitude: 39, longitude: 116 })
  const picker = new DMPChooseLocation({ getPromptAction: () => prompt }, initial,
    (result, error) => outcomes.push(result ? result.getNumber('latitude') : error),
    () => resources.push('released'))
  return {
    picker, outcomes, resources,
    get closes() { return closes },
    disappear: () => options.onDidDisappear(),
    systemBack() {
      if (options.onWillDismiss) options.onWillDismiss({ dismiss: this.disappear, reason: 0 })
      else if (notifyDisappearance) this.disappear()
    },
  }
}

for (const notifyDisappearance of [false, true]) {
  test(`picker confirm resolves exactly once when close ${notifyDisappearance ? 'emits' : 'omits'} onDidDisappear`, async () => {
    const fixture = pickerFixture(notifyDisappearance)
    await fixture.picker.open()
    fixture.picker.confirm()
    await Promise.resolve()
    assert.equal(fixture.closes, 1)
    assert.deepEqual(fixture.outcomes, [39])
    assert.deepEqual(fixture.resources, ['handle', 'content', 'released'])
    fixture.disappear()
    assert.deepEqual(fixture.outcomes, [39])
    assert.deepEqual(fixture.resources, ['handle', 'content', 'released'])
  })
}

test('system Back cancels and releases a picker when its disappearance callback is interrupted', async () => {
  const fixture = pickerFixture()
  await fixture.picker.open()
  fixture.systemBack()
  await Promise.resolve()
  assert.equal(fixture.closes, 1)
  assert.deepEqual(fixture.outcomes, ['cancel'])
  assert.deepEqual(fixture.resources, ['handle', 'content', 'released'])
})

test('map images resolve compiled, package and virtual paths inside the mini program', async () => {
  const bundleRoot = '/bundle'
  const compiledImage = `${bundleRoot}/main/static/hash_overlay.png`
  const files = new Set([compiledImage, '/cache/dimina-file-system/my-app/tmp/location.png'])
  const opened = []
  const filesystem = {
    OpenMode: { READ_ONLY: 0 },
    accessSync: path => files.has(path),
    mkdirSync: () => {},
    lstatSync: () => ({ isSymbolicLink: () => false }),
    async open(path) {
      if (!files.has(path)) throw new Error(`missing image: ${path}`)
      opened.push(path)
      return { fd: 1 }
    },
    async stat() { return { size: 8, isFile: () => true } },
    async read(_fd, bytes) { return bytes.byteLength },
    async close() {},
  }
  const virtualFiles = load('Bundle/Util/DMPFileUrlConvertor.ets')
  const paths = load('Bundle/Util/DMPFilePathResolver.ets', {
    '@ohos.file.fs': filesystem,
    '../../Utils/DMPContextUtils': { DMPContextUtils: {
      getUIAbilityContext: () => ({ filesDir: '/files', cacheDir: '/cache' }),
    } },
    './DMPFileUrlConvertor': virtualFiles,
  })
  const { DMPMapProviders, DMPNativeMapManager } = load('Map/DMPMapProvider.ets', {
    '@ohos.file.fs': filesystem,
    '../Bundle/Util/DMPFilePathResolver': paths,
    '../Bundle/Util/DMPFileUrlConvertor': virtualFiles,
    '../Utils/DMPMap': mapModule,
  })
  let loadImage
  DMPMapProviders.register('amap', { create(_params, events) {
    loadImage = events.loadMapImage
    return { destroy() {} }
  } })
  const app = { appIndex: 1, appConfig: { appId: 'my-app' },
    bundleManager: { getCurrentJSAppDir: () => bundleRoot } }
  DMPNativeMapManager.mount(app, 1, new DMPMap({ id: 'test-map' }))
  assert.equal((await loadImage('/my-app/main/static/hash_overlay.png?version=2#fragment')).byteLength, 8)
  await loadImage('my-app/main/static/hash_overlay.png')
  await loadImage('main/static/hash_overlay.png')
  await loadImage(`${virtualFiles.DMPVirtualFileConfig.getPrefix()}tmp/location.png#fragment`)
  await assert.rejects(loadImage('/my-app/main/static/../hash_overlay.png'), /invalid file path/)
  assert.deepEqual(opened, [compiledImage, compiledImage, compiledImage, '/cache/dimina-file-system/my-app/tmp/location.png'])
})

test('single location returns altitude only on request while continuous location keeps it', async () => {
  const location = { latitude: 39, longitude: 116, altitude: 54, accuracy: 12, speed: 2 }
  const { DMPDeviceLocation } = load('Map/DMPDeviceLocation.ets', {
    '@kit.AbilityKit': { abilityAccessCtrl: { GrantStatus: { PERMISSION_GRANTED: 0 } } },
    '@kit.LocationKit': { geoLocationManager: {
      isLocationEnabled: () => true,
      getCurrentLocation: async () => location,
      LocatingPriority: { PRIORITY_ACCURACY: 1, PRIORITY_LOCATING_SPEED: 2 },
      UserActivityScenario: { DAILY_LIFE_SERVICE: 1 },
      on(type, _options, callback) {
        if (type === 'locationChange') callback(location)
      },
    } },
    '../Utils/DMPMap': mapModule,
    '../Utils/DMPPermissionUtils': { DMPPermissionUtils: { checkPermissionGrant: async () => 0 } },
    './DMPChooseLocation': { hasLocationCoordinates: () => true },
  }, { canIUse: () => true })
  const device = new DMPDeviceLocation()
  const defaultResult = await device.read(new DMPMap(), false)
  assert.equal(defaultResult.hasOwnKey('altitude'), false)
  const requestedResult = await device.read(new DMPMap({ altitude: true }), false)
  assert.equal(requestedResult.getNumber('altitude'), 54)
  const changes = []
  device.watch(undefined, result => changes.push(result.getNumber('altitude')), assert.fail)
  assert.deepEqual(changes, [54])
})

async function restartInBackground() {
  const { DMPAppVisibilityLedger } = load('DApp/utils/DMPAppVisibilityLedger.ets')
  class Navigator {
    getActivePageRecord() { return undefined }
    getCurNavigator() { return undefined }
    closeAllNavigators() {}
  }
  class Empty {}
  const { DMPApp } = load('DApp/DMPApp.ets', {
    './DMPAppManager': { DMPAppManager: { sharedInstance: () => ({ retentionVisibility() {} }) } },
    './config/DMPLaunchConfig': { DMPLaunchConfig: Empty },
    '../Bridges/CanvasExportJobRegistry': { CanvasExportJobRegistry: { activate() {} } },
    '../Bridges/Map/DMPMapBridgeManager': { DMPMapManager: Empty },
    '../Container/DMPContainer': { DMPContainer: Empty },
    '../EventTrack/DMPLogger': { DMPLogger: { i() {} } },
    '../EventTrack/Tags': { Tags: {} },
    '../HybridContainer/DMPWebViewCachePool': { DMPWebViewCachePool: Empty },
    '../Navigator/DMPNavigatorManager': { DMPNavigatorManager: Navigator },
    '../Navigator/DMPPageStateTeardown': { DMPPageStateTeardown: { Exit: 0 } },
    '../Render/DMPRender': { DMPRender: Empty },
    '../Service/DMPChannelProxyNext': { DMPChannelProxyNext: { ContainerToService() {} } },
    '../Service/DMPService': { DMPService: Empty },
    '../Utils/DMPMap': mapModule,
    './utils/DMPStatusMonitor': { StatusMonitor: Empty },
  })
  let finishFlush
  const makeManager = () => ({ foreground: true, setLocationForeground(visible) { this.foreground = visible } })
  const app = Object.create(DMPApp.prototype)
  Object.assign(app, {
    appConfig: { appId: 'test-app' },
    _runtimeGeneration: 1,
    _runtimeLifecycle: { markReady() {} },
    _visibilityLedger: new DMPAppVisibilityLedger(),
    _deferredLaunchConfigs: [],
    _navigatorManager: new Navigator(),
    _service: { flush: () => new Promise(resolve => { finishFlush = resolve }) },
    _appModuleManagerLifecycle: { manager: makeManager(), rebuild() { this.manager = makeManager() } },
    destroyEngine() {},
    resetAndStartDimina() { this.rebuildRuntime() },
  })
  app._visibilityLedger.markServiceReady()
  const restarting = app.reEnter()
  app.notifyMiniProgramHide()
  finishFlush()
  await restarting
  return app
}

test('restart seeds the new location bridge from visibility before the Worker is ready', async () => {
  const app = await restartInBackground()
  assert.equal(app.appModuleManager.foreground, false)
  app.notifyServiceReady()
  assert.equal(app.appModuleManager.foreground, false)
})

test('returning to foreground updates location before the new Worker is ready', async () => {
  const app = await restartInBackground()
  assert.equal(app.appModuleManager.foreground, false)
  app.notifyMiniProgramShow(1001)
  assert.equal(app.appModuleManager.foreground, true)
})
