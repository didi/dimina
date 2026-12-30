import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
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

const callbacks = { Success: 'success', Fail: 'fail', Complete: 'complete' }
const bridgeModule = load('Bridges/DMPContainerBridgesModule.ets', {
  '../Utils/DMPMap': mapModule,
  '../EventTrack/DMPLogger': { DMPLogger: { d() {} } },
  '../Service/DMPSendableObjects': { AppData: class {} },
  './DMPTSUtil': { DMPBridgeCallbackType: callbacks, isMainThread: () => true },
})

function loadLocationModule(dependencies) {
  return load('Bridges/DMPContainerBridgesModule+Location.ets', {
    '../Utils/DMPMap': mapModule,
    './DMPContainerBridgesModule': bridgeModule,
    './DMPTSUtil': { DMPBridgeCallbackType: callbacks },
    ...dependencies,
  }).DMPContainerBridgesModuleLocation
}

function pickerFixture() {
  const outcomes = []
  const resources = []
  const interactionBlocked = []
  let options, picker, closes = 0
  const prompt = {
    async openCustomDialog(_content, dialogOptions) { options = dialogOptions },
    async closeCustomDialog() { closes++ },
  }
  class ComponentContent {
    constructor(_context, _builder, model) { picker = model }
    dispose() { resources.push('content') }
  }
  const providers = { DMPMapProviders: { isConfigured: () => true, create(_params, events) {
    events.ready()
    return { async invoke() {}, destroy() { resources.push('handle') } }
  } } }
  const pickerModule = load('Map/DMPChooseLocation.ets', {
    '@kit.ArkUI': { ComponentContent },
    '../Utils/DMPMap': mapModule,
    './DMPMapProvider': providers,
  }, {
    wrapBuilder: () => {}, locationPickerBuilder: () => {},
    DialogAlignment: { Center: 0 }, DismissReason: { PRESS_BACK: 0 },
  }, true)
  const LocationModule = loadLocationModule({
    '../DApp/DMPApp': { DMPApp: { getWindowStage: () => ({ getMainWindowSync: () => ({
      getUIContext: () => ({ getPromptAction: () => prompt }),
    }) }) } },
    '../Map/DMPChooseLocation': pickerModule,
    '../Map/DMPDeviceLocation': { DMPDeviceLocation: class {} },
    '../Map/DMPMapProvider': providers,
  })
  const render = { getController: () => ({ webContainer: {
    setModalInteractionBlocked: blocked => interactionBlocked.push(blocked),
  } }) }
  const location = new LocationModule({ render })
  return {
    location, outcomes, resources, interactionBlocked,
    card() {
      const { DMPPageRecord } = load('Navigator/DMPPageRecord.ets', {}, { Observed: type => type })
      const page = new DMPPageRecord(1, 0, 'pages/card', 1, {})
      const app = {
        render, embeddedHost: {}, currentWebViewId: 1,
        navigatorManager: {
          getPageRecordById: id => id === page.webViewId ? page : undefined,
          getActivePageRecord: () => page,
        },
      }
      const bridge = new LocationModule(app)
      const events = []
      const open = (api = 'chooseLocation', pageId = 1) => {
        bridge[api](new DMPMap({ latitude: 39, longitude: 116 }), (result, type) => {
          if (type !== callbacks.Complete) events.push(result.getString('errMsg'))
        }, pageId)
      }
      return { page, bridge, open, events }
    },
    get picker() { return picker },
    get closes() { return closes },
    disappear: () => options.onDidDisappear(),
    async open() {
      location.chooseLocation(new DMPMap({ latitude: 39, longitude: 116 }), (result, type) => {
        if (type !== callbacks.Complete) outcomes.push(result.getString('errMsg'))
      }, 1)
      await setImmediate()
    },
    systemBack() {
      options.onWillDismiss({ dismiss: this.disappear, reason: 0 })
    },
  }
}

test('embedded pickers stay on their own pages and do not acquire or clear the full-screen picker (#475)', async () => {
  const fixture = pickerFixture()
  const a = fixture.card(), b = fixture.card()
  a.open()
  assert.equal(fixture.picker, undefined)
  assert.ok(a.page.embeddedLocation)
  a.open()
  assert.deepEqual(a.events, ['chooseLocation:fail location picker is already open'])
  await fixture.open()
  const fullPicker = fixture.picker
  assert.ok(fullPicker)
  b.open('openLocation')
  assert.deepEqual(b.events, ['openLocation:ok'])
  assert.equal(fixture.picker, fullPicker)
  a.page.embeddedLocation.confirm()
  assert.deepEqual(a.events, ['chooseLocation:fail location picker is already open', 'chooseLocation:ok'])
  assert.equal(a.page.embeddedLocation, undefined)
  assert.ok(b.page.consumeEmbeddedBack())
  assert.equal(b.page.consumeEmbeddedBack(), false)
  assert.deepEqual(b.events, ['openLocation:ok'])
  assert.deepEqual(fixture.resources, ['handle', 'handle'])
  await fixture.open()
  assert.deepEqual(fixture.outcomes, ['chooseLocation:fail location picker is already open'])
  fixture.disappear()
  assert.deepEqual(fixture.resources, ['handle', 'handle', 'handle', 'content'])
})

test('embedded picker rejects stale page requests and settles once on teardown (#475)', () => {
  const fixture = pickerFixture()
  const { page, bridge, open, events } = fixture.card()
  open('chooseLocation', 2)
  assert.deepEqual(events, ['chooseLocation:fail no active page'])
  open()
  assert.ok(page.embeddedLocation)
  bridge.cancelForPage(2)
  assert.ok(page.embeddedLocation)
  bridge.cancelForPage(1)
  bridge.cancelForPage(1)
  assert.deepEqual(events, ['chooseLocation:fail no active page', 'chooseLocation:fail cancel'])
  assert.equal(page.embeddedLocation, undefined)
  assert.deepEqual(fixture.resources, ['handle'])
  assert.deepEqual(fixture.interactionBlocked, [true, false])
  assert.equal(fixture.closes, 0)
})

test('picker keeps the map and blocks another dialog until the exit animation finishes', async () => {
  const fixture = pickerFixture()
  await fixture.open()
  fixture.picker.confirm()
  await setImmediate()
  assert.equal(fixture.closes, 1)
  assert.deepEqual(fixture.outcomes, [])
  assert.deepEqual(fixture.resources, [])
  assert.deepEqual(fixture.interactionBlocked, [true])
  await fixture.open()
  assert.deepEqual(fixture.outcomes, ['chooseLocation:fail location picker is already open'])
  fixture.disappear()
  fixture.disappear()
  assert.deepEqual(fixture.outcomes, ['chooseLocation:fail location picker is already open', 'chooseLocation:ok'])
  assert.deepEqual(fixture.resources, ['handle', 'content'])
  assert.deepEqual(fixture.interactionBlocked, [true, false])
  await fixture.open()
  assert.deepEqual(fixture.interactionBlocked, [true, false, true])
  fixture.disappear()
})

test('page teardown releases a canceled picker if system Back never completes its animation', async () => {
  const fixture = pickerFixture()
  await fixture.open()
  fixture.systemBack()
  await setImmediate()
  assert.equal(fixture.closes, 1)
  assert.deepEqual(fixture.outcomes, [])
  fixture.location.cancelForPage(2)
  assert.deepEqual(fixture.resources, [])
  fixture.location.cancelForPage(1)
  assert.deepEqual(fixture.outcomes, ['chooseLocation:fail cancel'])
  assert.deepEqual(fixture.resources, ['handle', 'content'])
  assert.deepEqual(fixture.interactionBlocked, [true, false])
  fixture.disappear()
  assert.equal(fixture.outcomes.length, 1)
})

test('map images resolve compiled, package and virtual paths inside the mini program', async () => {
  const bundleRoot = '/bundle'
  const compiledImage = `${bundleRoot}/main/static/hash_overlay.png`
  const tempRoot = '/cache/dimina-file-system/my-app/tmp'
  const compiledImageWithHash = `${bundleRoot}/main/static/hash_overlay#copy.png`
  const tempImageWithQuestionMark = `${tempRoot}/location?copy.png`
  const files = new Set([compiledImage, compiledImageWithHash, `${tempRoot}/location.png`, tempImageWithQuestionMark])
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
  await loadImage('/my-app/main/static/hash_overlay#copy.png')
  await loadImage(`${virtualFiles.DMPVirtualFileConfig.getPrefix()}tmp/location?copy.png`)
  await assert.rejects(loadImage('/my-app/main/static/../hash_overlay.png'), /invalid file path/)
  assert.deepEqual(opened, [compiledImage, compiledImage, compiledImage, `${tempRoot}/location.png`,
    compiledImageWithHash, tempImageWithQuestionMark])
})

function deviceLocationFixture() {
  const location = { latitude: 39, longitude: 116, altitude: 54, accuracy: 12, speed: 2 }
  const providers = load('Map/DMPMapProvider.ets')
  const deviceModule = load('Map/DMPDeviceLocation.ets', {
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
    './DMPMapProvider': providers,
  }, { canIUse: () => true })
  return { providers, deviceModule }
}

test('single location returns altitude only on request while continuous location keeps it', async () => {
  const { deviceModule: { DMPDeviceLocation } } = deviceLocationFixture()
  const device = new DMPDeviceLocation()
  const defaultResult = await device.read(new DMPMap(), false)
  assert.equal(defaultResult.hasOwnKey('altitude'), false)
  const requestedResult = await device.read(new DMPMap({ altitude: true }), false)
  assert.equal(requestedResult.getNumber('altitude'), 54)
  const changes = []
  device.watch(undefined, result => changes.push(result.getNumber('altitude')), assert.fail)
  assert.deepEqual(changes, [54])
})

test('continuous location defaults to the selected converter and works without a map provider', async () => {
  const { providers, deviceModule } = deviceLocationFixture()
  const { DMPMapProviders } = providers
  const LocationModule = loadLocationModule({
    '../Map/DMPDeviceLocation': deviceModule,
    '../Map/DMPMapProvider': providers,
  })
  const bridge = new LocationModule({})
  const positions = []
  const outcomes = []
  bridge.onLocationChange(new DMPMap({ callbackId: 'change' }), result => positions.push(result.getNumber('latitude')))
  const start = (options = {}) => bridge.startLocationUpdate(new DMPMap(options), (result, type) => {
    if (type !== callbacks.Complete) outcomes.push(result.getString('errMsg'))
  })

  await start()
  await start({ type: 'gcj02' })
  DMPMapProviders.register('map-only', {})
  await start()
  DMPMapProviders.register('convert', {
    getWGS84Converter: () => (latitude, longitude) => new DMPMap({ latitude: latitude + 1, longitude }),
  })
  await start()
  await start({ type: 'wgs84' })
  await start({ type: 'gcj02' })
  assert.deepEqual(positions, [39, 39, 40, 39, 40])
  assert.deepEqual(outcomes, [
    'startLocationUpdate:ok', 'startLocationUpdate:fail GCJ-02 requires a coordinate conversion provider',
    'startLocationUpdate:ok', 'startLocationUpdate:ok', 'startLocationUpdate:ok', 'startLocationUpdate:ok',
  ])
  const oneShot = await new deviceModule.DMPDeviceLocation().read(new DMPMap(), false)
  assert.equal(oneShot.getNumber('latitude'), 39)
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
