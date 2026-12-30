import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import vm from 'node:vm'

const require = createRequire(new URL('../../fe/packages/compiler/package.json', import.meta.url))
const { transformSync } = require('esbuild')
const sourceRoot = new URL('../dimina/src/main/ets/', import.meta.url)

function load(path, deps = {}, globals = {}) {
  const { code } = transformSync(fs.readFileSync(new URL(path, sourceRoot), 'utf8'), {
    loader: 'ts', format: 'cjs', target: 'es2022',
  })
  const module = { exports: {} }
  vm.runInNewContext(code, {
    module,
    exports: module.exports,
    AppStorage: { setOrCreate() {} },
    Alignment: { Center: 'Center' },
    ...globals,
    require(name) {
      assert.ok(name in deps, `Unexpected dependency: ${name}`)
      return deps[name]
    },
  })
  return module.exports
}

const map = load('Utils/DMPMap.ts', { '@kit.ArkTS': {} })
const base = load('Bridges/DMPContainerBridgesModule.ets', {
  '../Service/DMPSendableObjects': { AppData: class {} },
  './DMPTSUtil': {
    isMainThread: () => true,
    DMPBridgeCallbackType: { Success: 'success', Complete: 'complete', Fail: 'fail' },
  },
  '../EventTrack/DMPLogger': { DMPLogger: { d() {} } },
  '../Utils/DMPMap': map,
  '../Bundle/Util/DMPFileUrlConvertor': {},
})

test('Toast keeps duration in milliseconds, defaults to 1500ms, dismisses loading, and settles hideToast on API < 18', async () => {
  const promptCalls = []
  const promptAction = {
    openToast: async (opts) => {
      promptCalls.push(['openToast', opts])
      return 101
    },
    showToast: (opts) => {
      promptCalls.push(['showToast', opts])
    },
    closeToast: (id) => {
      promptCalls.push(['closeToast', id])
    },
  }
  const { DMPContainerBridgesModuleToast: Toast } = load('Bridges/DMPContainerBridgesModule+Toast.ets', {
    '@ohos.promptAction': promptAction,
    '../Utils/DMPMap': map,
    './DMPContainerBridgesModule': base,
    './DMPTSUtil': {},
    '@kit.BasicServicesKit': { deviceInfo: { sdkApiVersion: 17 } },
  })

  const pageRecord = { isShowLoading: true, showLoadingMask: true }
  const toast = new Toast({
    navigatorManager: {
      getPageRecordById: () => pageRecord,
      getActivePageRecord: () => pageRecord,
    },
  })

  const showEvents = []
  toast.showToast(new map.DMPMap({ title: 'Saved', duration: 2500 }), (res, type) => {
    showEvents.push([type, res?.get?.('errMsg')])
  }, 1)
  assert.equal(promptCalls[0][1].duration, 2500)
  assert.equal(pageRecord.isShowLoading, false)
  assert.deepEqual(showEvents, [['success', 'showToast:ok'], ['complete', 'showToast:ok']])

  // Missing duration defaults to 1500ms (not NaN)
  toast.showToast(new map.DMPMap({ title: 'Default' }), () => {}, 1)
  assert.equal(promptCalls[1][1].duration, 1500)

  // hideToast on API < 18 still invokes callback and dismisses active loading
  pageRecord.isShowLoading = true
  const hideEvents = []
  toast.hideToast(new map.DMPMap(), (res, type) => {
    hideEvents.push([type, res?.get?.('errMsg')])
  }, 1)
  assert.equal(pageRecord.isShowLoading, false)
  assert.deepEqual(hideEvents, [['success', 'hideToast:ok'], ['complete', 'hideToast:ok']])
})

test('the unsupported share toast stays on the calling card, while fullscreen keeps the system toast (#475)', () => {
  const local = [], system = []
  const component = load('Bridges/Share/DMPShareComponent.ets', {
    '@kit.ArkTS': { List: class {} },
    '@kit.ArkUI': { promptAction: { showToast: options => system.push(options.message) } },
  })
  const { DMPContainerBridgesModuleShare: Share } = load('Bridges/Share/DMPContainerBridgesModule+Share.ets', {
    '../DMPContainerBridgesModule': base, './DMPShareComponent': component,
  })
  const page = { showEmbeddedToast: title => local.push(title) }
  const card = new Share({ embeddedHost: {}, navigatorManager: { getActivePageRecord: () => page } })
  card.shareWeixinAppmsg(new map.DMPMap(), () => {})
  card.showShareEntrance(new map.DMPMap(), () => {})
  assert.deepEqual(system, [])
  assert.deepEqual(local, ['暂不支持微信分享', '暂不支持微信分享'])
  new Share({}).shareWeixinAppmsg(new map.DMPMap(), () => {})
  assert.deepEqual(system, ['暂不支持微信分享'])
})

test('Loading records showLoadingMask from params', () => {
  const { default: Loading } = load('Bridges/DMPContainerBridgesModule+Loading.ets', {
    '../Utils/DMPMap': map,
    './DMPContainerBridgesModule': base,
  })
  const record = { isShowLoading: false, showLoadingTitle: '', showLoadingMask: false }
  const loading = new Loading({ navigatorManager: { getPageRecordById: () => record } })

  loading.showLoading(new map.DMPMap({ title: 'Wait', mask: true }), () => {}, 1)
  assert.equal(record.isShowLoading, true)
  assert.equal(record.showLoadingMask, true)

  loading.hideLoading(new map.DMPMap(), () => {}, 1)
  assert.equal(record.isShowLoading, false)
  assert.equal(record.showLoadingMask, false)
})

test('Popup showModal returns paired confirm and cancel booleans with errMsg', () => {
  let dialogOptions
  const { DMPContainerBridgesModulePopUp: PopUp } = load('Bridges/DMPContainerBridgesModule+Popup.ets', {
    '../Utils/DMPMap': map,
    './DMPContainerBridgesModule': base,
    './DMPTSUtil': {},
    './Widget/DialogManager': {
      DialogManager: {
        getInstance: () => ({
          showDialog: (opts) => { dialogOptions = opts },
        }),
      },
    },
  })
  const popup = new PopUp({
    navigatorManager: { getActivePageRecord: () => ({ webViewId: 1 }) },
    render: { getController: () => ({ webContainer: { setModalInteractionBlocked() {} } }) },
  })

  const confirmEvents = []
  popup.showModal(new map.DMPMap({ title: 'T', content: 'C' }), (res, type) => {
    if (type === 'success') confirmEvents.push(res.toJSON())
  }, 1)
  dialogOptions.confirm()
  assert.deepEqual({ ...confirmEvents[0] }, { confirm: true, cancel: false, errMsg: 'showModal:ok' })

  const cancelEvents = []
  popup.showModal(new map.DMPMap({ title: 'T', content: 'C' }), (res, type) => {
    if (type === 'success') cancelEvents.push(res.toJSON())
  }, 1)
  dialogOptions.cancel()
  assert.deepEqual({ ...cancelEvents[0] }, { confirm: false, cancel: true, errMsg: 'showModal:ok' })
})

test('ActionSheet exports only showActionSheet, validates itemList 1..6, and settles cancel with fail cancel', () => {
  const { ActionSheetController } = load('Bridges/Widget/DMPActionSheetController.ets')
  const { DMPContainerBridgesModuleActionSheet: ActionSheet } = load('Bridges/DMPContainerBridgesModule+ActionSheet.ets', {
    '../Utils/DMPMap': map,
    './DMPContainerBridgesModule': base,
    './DMPTSUtil': {},
  })

  const controller = new ActionSheetController()
  let opened = false
  controller.setOnShowCallback(() => { opened = true })
  const sheet = new ActionSheet({
    navigatorManager: { getPageRecordById: () => ({ actionSheetController: controller }) },
  })

  assert.deepEqual([...sheet.getExportMethods()], ['showActionSheet'])

  // Empty itemList fails
  const emptyEvents = []
  sheet.showActionSheet(new map.DMPMap({ itemList: [] }), (res, type) => emptyEvents.push([type, res?.get?.('errMsg')]), 1)
  assert.equal(emptyEvents[0][0], 'fail')

  // >6 items fails
  const tooManyEvents = []
  sheet.showActionSheet(new map.DMPMap({ itemList: ['1', '2', '3', '4', '5', '6', '7'] }), (res, type) => tooManyEvents.push([type, res?.get?.('errMsg')]), 1)
  assert.equal(tooManyEvents[0][0], 'fail')

  // Valid sheet cancel invokes fail cancel
  const cancelEvents = []
  sheet.showActionSheet(new map.DMPMap({ itemList: ['A', 'B'] }), (res, type) => cancelEvents.push([type, res?.get?.('errMsg')]), 1)
  assert.equal(opened, true)
  controller.onCancelListener?.()
  assert.deepEqual(cancelEvents, [
    ['fail', 'showActionSheet:fail cancel'],
    ['complete', 'showActionSheet:fail cancel'],
  ])
})

test('Popup showModal editable forwards placeholderText and returns edited content on confirm', () => {
  let dialogOptions
  const { DMPContainerBridgesModulePopUp: PopUp } = load('Bridges/DMPContainerBridgesModule+Popup.ets', {
    '../Utils/DMPMap': map,
    './DMPContainerBridgesModule': base,
    './DMPTSUtil': {},
    './Widget/DialogManager': {
      DialogManager: {
        getInstance: () => ({
          showDialog: (opts) => { dialogOptions = opts },
        }),
      },
    },
  })
  const popup = new PopUp({
    navigatorManager: { getActivePageRecord: () => ({ webViewId: 1 }) },
    render: { getController: () => ({ webContainer: { setModalInteractionBlocked() {} } }) },
  })

  const confirmEvents = []
  popup.showModal(new map.DMPMap({
    title: '备注',
    content: '默认',
    editable: true,
    placeholderText: '请输入备注',
  }), (res, type) => {
    if (type === 'success') confirmEvents.push(res.toJSON())
  }, 1)

  assert.equal(dialogOptions.editable, true)
  assert.equal(dialogOptions.placeholderText, '请输入备注')
  dialogOptions.confirm('用户输入内容')
  assert.deepEqual({ ...confirmEvents[0] }, {
    confirm: true,
    cancel: false,
    content: '用户输入内容',
    errMsg: 'showModal:ok',
  })
})

function embeddedUiFixture() {
  const { DMPPageRecord } = load('Navigator/DMPPageRecord.ets', {}, { Observed: type => type, setTimeout, clearTimeout })
  const { ActionSheetController } = load('Bridges/Widget/DMPActionSheetController.ets')
  const page = new DMPPageRecord(1, 0, 'pages/card', 1, {})
  page.actionSheetController = new ActionSheetController()
  page.actionSheetController.setOnShowCallback(data => { page.embeddedSheet = data })
  const blocked = []
  const app = {
    embeddedHost: {}, currentWebViewId: 1,
    navigatorManager: {
      getPageRecordById: id => id === page.webViewId ? page : undefined,
      getActivePageRecord: () => page,
    },
    render: { getController: () => ({ webContainer: { setModalInteractionBlocked: value => blocked.push(value) } }) },
  }
  const deps = {
    '../Utils/DMPMap': map, './DMPContainerBridgesModule': base, './DMPTSUtil': {},
    './Widget/DialogManager': {}, '@ohos.promptAction': {}, '@kit.BasicServicesKit': { deviceInfo: { sdkApiVersion: 18 } },
  }
  const { DMPContainerBridgesModulePopUp: Modal } = load('Bridges/DMPContainerBridgesModule+Popup.ets', deps)
  const { DMPContainerBridgesModuleActionSheet: Sheet } = load('Bridges/DMPContainerBridgesModule+ActionSheet.ets', deps)
  const { DMPContainerBridgesModuleToast: Toast } = load('Bridges/DMPContainerBridgesModule+Toast.ets', deps, { setTimeout, clearTimeout })
  const { default: Loading } = load('Bridges/DMPContainerBridgesModule+Loading.ets', deps, { clearTimeout })
  return { page, app, blocked, modal: new Modal(app), sheet: new Sheet(app), toast: new Toast(app), loading: new Loading(app) }
}

test('a duplicate action sheet cannot replace the live callback and a stale modal tap cannot close the next one (#475)', () => {
  const { page, modal, sheet, blocked } = embeddedUiFixture()
  const outcomes = []
  const callback = name => (res, type) => { if (type !== 'complete') outcomes.push([name, type]) }
  const options = new map.DMPMap({ itemList: ['1'] })
  sheet.showActionSheet(options, callback('original'), 1)
  sheet.showActionSheet(options, callback('second'), 1)
  page.dismissEmbeddedSheet(0)
  assert.deepEqual(outcomes, [['second', 'fail'], ['original', 'success']])
  outcomes.length = 0
  modal.showModal(new map.DMPMap(), callback('first'), 1)
  const first = page.embeddedModal
  first.confirm()
  modal.showModal(new map.DMPMap(), callback('next'), 1)
  first.confirm()
  assert.ok(page.consumeEmbeddedBack())
  assert.deepEqual(outcomes, [['first', 'success'], ['next', 'success']])
  assert.deepEqual(blocked, [true, false, true, false])
})

test('embedded teardown settles prompts once and clears pending toast timers (#475)', () => {
  const { page, modal, sheet, toast, loading, blocked } = embeddedUiFixture()
  const outcomes = []
  const done = (res, type) => { if (type !== 'complete') outcomes.push(res.get('errMsg')) }
  toast.showToast(new map.DMPMap({ title: 'first', mask: true }), () => {}, 1)
  loading.showLoading(new map.DMPMap({ title: 'wait', mask: true }), () => {}, 1)
  assert.equal(page.embeddedToast, undefined)
  toast.showToast(new map.DMPMap({ title: 'second' }), () => {}, 1)
  assert.equal(page.isShowLoading, false)
  assert.equal(page.showLoadingMask, false)
  modal.showModal(new map.DMPMap(), done, 1)
  const stale = page.embeddedModal
  sheet.showActionSheet(new map.DMPMap({ itemList: ['tap'] }), done, 1)
  page.clearEmbeddedPrompts()
  page.clearEmbeddedPrompts()
  stale.confirm()
  assert.deepEqual(outcomes.sort(), ['showActionSheet:fail cancel', 'showModal:fail'])
  assert.equal(page.embeddedToast, undefined)
  assert.equal(page.embeddedToastTimer, undefined)
  assert.equal(page.consumeEmbeddedBack(), false)
  assert.deepEqual(blocked, [true, false])
})

test('embedded clipboard feedback stays with the initiating page and respects disableToast (#475)', async () => {
  const { app, page, toast } = embeddedUiFixture()
  let globalToasts = 0
  const { DMPContainerBridgesModuleClipBoard: Clipboard } = load('Bridges/DMPContainerBridgesModule+Clipboard.ets', {
    '../Utils/DMPMap': map, './DMPContainerBridgesModule': base, './DMPTSUtil': {},
    '@ohos.pasteboard': { getSystemPasteboard: () => ({ setData: async () => {} }), createData() {} },
    '@ohos.systemDateTime': {}, '../EventTrack/DMPLogger': { DMPLogger: { i() {}, e() {} } },
    '@kit.ArkUI': { promptAction: { showToast: () => { globalToasts++ } } },
    '../Utils/DMPContextUtils': {}, '../Utils/DMPPermissionUtils': {}, '@kit.BasicServicesKit': {},
  })
  const clipboard = new Clipboard(app)
  const copy = (disableToast = false) => new Promise(resolve =>
    clipboard.setClipboardData(new map.DMPMap({ data: 'text', disableToast }), (_, type) => {
      if (type !== 'complete') resolve(type)
    }, 1))
  assert.equal(await copy(), 'success')
  assert.equal(globalToasts, 0)
  assert.equal(page.embeddedToast, '内容已复制')
  toast.hideToast(new map.DMPMap(), () => {}, 1)
  await copy(true)
  assert.equal(page.embeddedToast, undefined)
  await new Clipboard({}).setClipboardData(new map.DMPMap({ data: 'text' }), () => {})
  assert.equal(globalToasts, 1)
})

test('miniapp status bar follows tabs and pages, serializes writes, and restores the host window', async () => {
  const logger = { DMPLogger: { d() {}, e() {} } }
  const utils = load('Utils/DMPWindowUtils.ets', {
    '@ohos.window': { AvoidAreaType: { TYPE_SYSTEM: 0 } },
    '../EventTrack/DMPLogger': logger,
  })
  const { DMPBundleAppConfigNext: Config } = load('Bundle/Model/DMPBundleAppConfigNext.ets', {
    '../../Utils/DMPMap': map,
  })
  const { DMPTSUtil } = load('Bridges/DMPTSUtil.ts', { '../Utils/DMPMap': map, '@kit.ArkTS': {} })
  const { DMPContainerBridgesModuleNavigationBar: Navigation } = load('Bridges/DMPContainerBridgesModule+NavigationBar.ets', {
    '../DPages/DMPPageStyle': {},
    '../EventTrack/DMPLogger': logger,
    '../EventTrack/Tags': {},
    '../Utils/DMPMap': map,
    './DMPContainerBridgesModule': base,
    '../DApp/DMPAppManager': {},
    '../DApp/DMPApp': {},
    '../Utils/DMPWindowUtils': utils,
  })
  const page = (webViewId, app = {}) => ({
    appIndex: 1, webViewId,
    pageStyle: { navStyle: new Config({ app, modules: {} }).getPageConfigNext('index') },
  })
  const home = page(1, { window: { navigationStyle: 'custom' } })
  const tab = page(2)
  const game = page(3, { runtimeType: 'game' })
  const records = [home, tab, game]
  const nav = new Navigation({ navigatorManager: { getPageRecordById: id => records[id - 1] } })
  function invoke(name, id) {
    assert.ok(nav.getExportMethods().includes(name))
    const events = []
    return new Promise(resolve => {
      const result = DMPTSUtil.invokeNativeMethod(nav, name, {}, id, (value, type) => {
        events.push([type, value.get('errMsg')])
        if (type === 'complete') resolve(events)
      })
      assert.equal(result?.then, undefined)
    })
  }
  const bar = utils.DMPWindowUtil.statusBar
  const changes = []
  let failNext = false
  let busy = false
  const mainWindow = {
    getWindowAvoidArea: () => ({ topRect: { height: 0 } }),
    async setSpecificSystemBarEnabled(name, enabled) {
      assert.equal(name, 'status')
      assert.equal(busy, false)
      if (failNext) { failNext = false; throw new Error('unavailable') }
      busy = true
      await Promise.resolve()
      changes.push(enabled)
      busy = false
    },
  }
  const stage = { getMainWindowSync: () => mainWindow }
  const root = {}, detail = {}
  await bar.showPage(root, stage, home)
  const hide = 'miniapp.hideStatusBar', show = 'miniapp.showStatusBar'
  assert.deepEqual(await invoke(hide, 1), [['success', hide + ':ok'], ['complete', hide + ':ok']])
  await bar.selectTab(1, tab)
  await invoke(hide, 1)
  await bar.selectTab(2, home)
  assert.deepEqual(changes, [true, false, true, false])
  await Promise.all([invoke(show, 1), invoke(hide, 1), invoke(show, 1)])
  assert.deepEqual(changes.slice(-3), [true, false, true])
  failNext = true
  assert.deepEqual(await invoke(hide, 1), [['fail', hide + ':fail unavailable'], ['complete', hide + ':fail unavailable']])
  assert.equal(home.statusBarVisible, true)
  assert.deepEqual(await invoke(show, 99), [['fail', show + ':fail page not found'], ['complete', show + ':fail page not found']])
  await bar.showPage(detail, stage, game)
  await bar.hidePage(root)
  await invoke(show, 3)
  await bar.hidePage(detail)
  assert.deepEqual(changes.slice(-3), [false, true, false])
  assert.equal(page(4, { runtimeType: 'game', showStatusBar: true }).pageStyle.navStyle.get('showStatusBar'), true)
})

test('NavigationBar exports and handles showNavigationBarLoading, hideNavigationBarLoading, and alertBeforeUnload', () => {
  class FakePageStyle {
    constructor(navStyle) {
      this.navStyle = navStyle
    }
    isNavigationBarLoading() {
      return this.navStyle.get('navigationBarLoading') === true
    }
    isStatusBarDarkMode() {
      return false
    }
  }
  const { DMPContainerBridgesModuleNavigationBar: NavBar } = load('Bridges/DMPContainerBridgesModule+NavigationBar.ets', {
    '../DPages/DMPPageStyle': { DMPPageStyle: FakePageStyle },
    '../EventTrack/DMPLogger': { DMPLogger: { d() {} } },
    '../EventTrack/Tags': { Tags: { BRIDGE: 'BRIDGE' } },
    '../Utils/DMPMap': map,
    './DMPContainerBridgesModule': base,
    './DMPTSUtil': {},
    '../DApp/DMPAppManager': { DMPAppManager: { sharedInstance: () => ({ getPresentedApp: () => null }) } },
    '../DApp/DMPApp': { DMPApp: {} },
    '../Utils/DMPWindowUtils': { DMPWindowUtil: { setWindowBarDarkMode() {} } },
  })

  const record = { pageStyle: new FakePageStyle(new map.DMPMap()), alertBeforeUnloadMessage: null }
  const nav = new NavBar({
    appIndex: 1,
    navigatorManager: { getPageRecordById: id => (id === 1 ? record : null) },
  })
  const methods = [...nav.getExportMethods()]
  assert.ok(methods.includes('showNavigationBarLoading'))
  assert.ok(methods.includes('hideNavigationBarLoading'))
  assert.ok(methods.includes('enableAlertBeforeUnload'))
  assert.ok(methods.includes('disableAlertBeforeUnload'))

  const showEvents = []
  nav.showNavigationBarLoading(new map.DMPMap(), (res, type) => showEvents.push([type, res?.get?.('errMsg')]), 1)
  assert.equal(record.pageStyle.isNavigationBarLoading(), true)
  assert.equal(showEvents[0][0], 'success')

  nav.hideNavigationBarLoading(new map.DMPMap(), () => {}, 1)
  assert.equal(record.pageStyle.isNavigationBarLoading(), false)

  const invalidEvents = []
  nav.enableAlertBeforeUnload(new map.DMPMap({ message: '' }), (res, type) => invalidEvents.push([type, res?.get?.('errMsg')]), 1)
  assert.equal(invalidEvents[0][0], 'fail')

  const enableEvents = []
  nav.enableAlertBeforeUnload(new map.DMPMap({ message: '确认离开？' }), (res, type) => enableEvents.push([type, res?.get?.('errMsg')]), 1)
  assert.equal(enableEvents[0][0], 'success')
  assert.equal(record.alertBeforeUnloadMessage, '确认离开？')

  nav.disableAlertBeforeUnload(new map.DMPMap(), () => {}, 1)
  assert.equal(record.alertBeforeUnloadMessage, null)
})
