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
