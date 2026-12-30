import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { test } from 'node:test'
const require = createRequire(new URL('../../fe/packages/compiler/package.json', import.meta.url))
const { transformSync } = require('esbuild')
function load(name, deps = {}) {
  const source = fs.readFileSync(new URL(`../dimina/src/main/ets/HybridContainer/${name}`, import.meta.url), 'utf8')
  const module = { exports: {} }
  vm.runInNewContext(transformSync(source, { loader: 'ts', format: 'cjs' }).code, {
    module, exports: module.exports, require: name => { assert.ok(name in deps, name); return deps[name] },
  })
  return module.exports
}
const focus = load('DMPKeyboardFocus.ts')
function fixture() {
  let shown = 0, hidden = 0, tags = 0
  const app = { currentWebViewId: 1, navigatorManager: { isRetainedInBackground: false }, render: { invalidateCanvasUi() {} } }
  const manager = { isHostVisible: () => true, getPresentedApp: () => app }
  const { DMPWebViewController } = load('DMPWebViewController.ets', {
    '@ohos.web.webview': { WebviewController: class { constructor(tag) { this.boundTag = tag } } },
    '@kit.ArkTS': { util: { generateRandomUUID: () => String(++tags) } },
    '../DApp/config/DMPAppConfig': {},
    './DMPWebViewLifeCycle': { WebViewLifeCycle: class { notifyPageBegin() {} } },
    './DMPWebViewProxy': { DMPWebViewProxy: class {} },
    '../Utils/DMPContextUtils': {}, './DMPKeyboardFocus': focus,
    '@kit.IMEKit': { inputMethod: { getController: () => ({
      showTextInput: async () => { shown++ }, hideTextInput: async () => { hidden++ },
    }) } },
    '../DApp/DMPAppManager': { DMPAppManager: { sharedInstance: () => manager } },
    '../EventTrack/DMPLogger': { DMPLogger: { w() {} } }, '../EventTrack/Tags': { Tags: {} },
  })
  const controller = new DMPWebViewController(1, app)
  controller.isControllerAttached = true
  controller.webContainer = { hasWebFocus: true, modalInteractionBlocked: false }
  controller.requestFocus = () => {}
  controller.runJavaScript = async () => 'true'
  return { controller, app, manager, shown: () => shown, hidden: () => hidden, nextController: () => new DMPWebViewController(1, app) }
}
test('foreground focused input requests the keyboard', async () => {
  const f = fixture(); await f.controller.showFocusedKeyboard(1); assert.equal(f.shown(), 1)
})
for (const scenario of ['background', 'otherPage', 'otherApp', 'retained', 'modal', 'blur', 'detach', 'navigation']) {
  test(`pending focus cannot show a keyboard after ${scenario}`, async () => {
    const f = fixture(); let finish
    f.controller.runJavaScript = () => new Promise(resolve => { finish = resolve })
    const pending = f.controller.showFocusedKeyboard(1)
    if (scenario === 'background') f.manager.isHostVisible = () => false
    if (scenario === 'otherPage') f.app.currentWebViewId = 2
    if (scenario === 'otherApp') f.manager.getPresentedApp = () => ({})
    if (scenario === 'retained') f.app.navigatorManager.isRetainedInBackground = true
    if (scenario === 'modal') f.controller.webContainer.modalInteractionBlocked = true
    if (scenario === 'blur') f.controller.webContainer.hasWebFocus = false
    if (scenario === 'detach') f.controller.notifyControllerDetached()
    if (scenario === 'navigation') f.controller.notifyPageBegin()
    finish('true'); await pending; assert.equal(f.shown(), 0)
  })
}
test('a newer focus supersedes an older outstanding request', async () => {
  const f = fixture(); const callbacks = []
  f.controller.runJavaScript = () => new Promise(resolve => callbacks.push(resolve))
  const first = f.controller.showFocusedKeyboard(1), second = f.controller.showFocusedKeyboard(2)
  callbacks[1]('true'); await second; callbacks[0]('true'); await first
  assert.equal(f.shown(), 1)
})
test('DOM focus observer rejects blur, disabled, readonly and non-text controls', () => {
  const listeners = {}, window = {}
  const e = { tagName: 'INPUT', type: 'text', isConnected: true, getClientRects: () => [1] }
  const document = { activeElement: e, hasFocus: () => true, addEventListener: (name, fn) => { listeners[name] = fn } }
  const requests = []
  const context = vm.createContext({ window, document, DiminaRenderBridge: { requestKeyboard: n => requests.push(n) } })
  vm.runInContext(focus.DMP_KEYBOARD_FOCUS_SCRIPT, context)
  listeners.focusin(); assert.deepEqual(requests, [1])
  assert.equal(vm.runInContext(focus.keyboardFocusCheck(1), context), true)
  for (const [key, value] of [['disabled', true], ['readOnly', true], ['inputMode', 'none'], ['type', 'checkbox']]) {
    const old = e[key]; e[key] = value
    assert.equal(vm.runInContext(focus.keyboardFocusCheck(1), context), false); e[key] = old
  }
  listeners.focusout(); assert.equal(vm.runInContext(focus.keyboardFocusCheck(1), context), false)
})
test('initial DOM focus waits for native Web focus without a timer', async () => {
  const f = fixture(); f.controller.webContainer.hasWebFocus = false
  await f.controller.showFocusedKeyboard(1); assert.equal(f.shown(), 0)
  f.controller.webContainer.hasWebFocus = true
  await f.controller.flushFocusedKeyboard(); assert.equal(f.shown(), 1)
  await f.controller.flushFocusedKeyboard(); assert.equal(f.shown(), 1)
})
test('native blur cancels a request even if the Web refocuses before its callback', async () => {
  const f = fixture(); let finish
  f.controller.runJavaScript = () => new Promise(resolve => { finish = resolve })
  const pending = f.controller.showFocusedKeyboard(1)
  f.controller.cancelFocusedKeyboard()
  finish('true'); await pending; assert.equal(f.shown(), 0)
})


test('each WebView uses its own native tag when constructing the SDK controller', () => {
  const f = fixture(), next = f.nextController()
  assert.match(f.controller.nativeWebTag, /^dimina-/)
  assert.equal(f.controller.boundTag, f.controller.nativeWebTag)
  assert.equal(next.boundTag, next.nativeWebTag)
  assert.notEqual(f.controller.nativeWebTag, next.nativeWebTag)
})

test('embedded keyboard movement uses the intersection with the unshifted Web area (#475)', () => {
  const { embeddedKeyboardOverlap: overlap, embeddedKeyboardShift: shift } = focus
  // The keyboard occupies [544, 844]. A whole card above it must not move.
  assert.equal(overlap(100, 320, 844, 300), 0)
  assert.equal(overlap(430, 300, 844, 300), 186)
  assert.equal(overlap(430, 260, 844, 300), 146)
  assert.equal(overlap(480, 260, 844, 300), 196)
  assert.equal(overlap(480, 260, 900, 300), 140)
  assert.equal(overlap(600, 180, 844, 300), 180)
  assert.equal(overlap(740, 180, 844, 300), 104)
  assert.equal(overlap(880, 180, 844, 300), 0)
  assert.equal(overlap(430, 300, 844, 0), 0)
  assert.equal(overlap(NaN, 300, 844, 300), 0)
  assert.equal(shift(undefined, 186), 0)
  assert.equal(shift(0, 186), -186)
  assert.equal(shift(-38, 186), -186)
  assert.equal(shift(40, 186), -146)
  assert.equal(shift(215, 186), 0)
  assert.equal(shift(0, 0), 0)
})

test('embedded bottom zero, negative spacing, opt-out and DOM focus transfer are distinct (#475)', async () => {
  const { DMPContainerBridgesModuleWeb: Web } = load('../Bridges/DMPContainerBridgesModule+Web.ets', {
    '../Map/DMPMapProvider': {}, '../EventTrack/Tags': {}, '../EventTrack/DMPLogger': {},
    './DMPContainerBridgesModule': { DMPContainerBridgesModule: class { invokeSuccessCallback() {} } },
    '../Utils/DMPMap': {}, '../Service/DMPChannelProxyNext': {}, '../Utils/DataTransformer': {},
    '../Render/SameLayer/DMPVideoComponent': {},
  })
  const f = fixture(), changes = []
  const page = { onEmbeddedKeyboardChange: focused => changes.push(focused) }
  const web = new Web()
  f.app.embeddedHost = { visibleInHost: true }
  f.app.isVisible = true
  f.app.navigatorManager.getPageRecordById = id => id === 1 ? page : undefined
  f.app.render.getController = id => id === 1 ? f.controller : undefined
  web.app = f.app
  const adjust = bottom => web.adjustPosition({ getNumber: () => bottom }, () => {}, 1)
  assert.equal(page.embeddedInputBottom, undefined)
  adjust(0)
  assert.equal(page.embeddedInputBottom, 0)
  adjust(-48)
  assert.equal(page.embeddedInputBottom, 0)
  adjust(16)
  assert.equal(page.embeddedInputBottom, 16)
  const listeners = {}, window = {}
  window.top = window
  const document = { addEventListener: (name, callback) => { listeners[name] = callback } }
  const bridge = {
    requestKeyboard() {},
    invoke({ target, type, body }) {
      assert.equal(target, 'container')
      assert.equal(type, 'invokeAPI')
      assert.equal(body.name, 'adjustPosition')
      assert.equal(body.bridgeId, 1)
      adjust(body.params.bottom)
    },
  }
  vm.runInNewContext(focus.embeddedKeyboardFocusScript(1), { window, document, DiminaRenderBridge: bridge })
  // A positive focus reply from before the DOM blur can arrive after it.
  let finish
  f.controller.runJavaScript = () => new Promise(resolve => { finish = resolve })
  const pending = f.controller.showFocusedKeyboard(1)
  listeners.focusout()
  finish('true')
  await pending
  assert.equal(f.shown(), 0)
  listeners.focusin() // another input with adjust-position=false sends no adjustment
  assert.equal(page.embeddedInputBottom, undefined)
  assert.deepEqual(changes, [true, true, true, false])
  web.app.embeddedHost = undefined
  adjust(-48)
  assert.equal(page.adjustPosition, -48, 'keep the legacy fullscreen value')
  assert.equal(page.embeddedInputBottom, undefined)
})

test('embedded page measures its window in vp and refreshes overlap on focus, visibility and layout (#475)', async () => {
  const source = fs.readFileSync(new URL('../dimina/src/main/ets/DPages/DMPPageContainer.ets', import.meta.url), 'utf8')
  // Compile the page's actual keyboard handlers without the declarative ArkUI build() block.
  const body = source.slice(source.indexOf('  private pageContainerVisible:'), source.indexOf('  private readonly safetyDisplayListener'))
  const { code } = transformSync(`globalThis.Page = class {${body}}`, { loader: 'ts', target: 'es2022' })
  let resize, pixels = 1688
  const currentWindow = {
    getWindowProperties: () => ({ windowRect: { height: pixels } }),
    getWindowAvoidArea: type => { assert.equal(type, 3); return { bottomRect: { height: 600 } } },
    on(event, callback) { assert.equal(event, 'keyboardHeightChange'); resize = callback },
  }
  const window = {
    findWindow: name => { assert.equal(name, 'card'); return currentWindow },
    AvoidAreaType: { TYPE_KEYBOARD: 3 },
  }
  const px2vp = px => px / 2
  const context = vm.createContext({ ...focus, window, px2vp })
  vm.runInContext(code, context)
  const page = new context.Page(), events = []
  const web = { hasWebFocus: true, modalInteractionBlocked: false }
  const app = {
    embeddedHost: { windowName: 'card', visibleInHost: true }, isVisible: true, currentWebViewId: 1,
    embeddedNavigationBlocked: false, navigatorManager: { isRetainedInBackground: false },
    render: { getController: () => ({ webContainer: web }) },
    notifyKeyboardHeight(id, height) { assert.equal(id, 1); events.push(height) },
  }
  let visualTop
  const ui = {
    px2vp,
    getFrameNodeByUniqueId(id) {
      assert.equal(id, 9)
      return visualTop === undefined ? null : { getPositionToWindowWithTransform: () => ({ y: visualTop }) }
    },
  }
  Object.assign(page, { app, pageContainerVisible: true, webViewId: 1, getUniqueId: () => 9, getUIContext: () => ui,
    webTop: 430, webHeight: 300, pageRecord: { embeddedInputBottom: 0 } })
  await page.observeKeyboard()
  assert.equal(page.keyboardHeight, 0, 'an unfocused card ignores the IME already on screen')
  assert.equal(page.pageRecord.embeddedKeyboardVisible, false)
  page.embeddedFocusListener(true)
  assert.equal(page.keyboardHeight, 186)
  // Native TextInput shifted the host above the IME. ArkUI's layout area
  // can still report 430 when the keyboard is handed to the card.
  visualTop = 100
  page.refreshEmbeddedKeyboard()
  assert.equal(page.keyboardHeight, 0)
  assert.equal(page.pageRecord.embeddedKeyboardVisible, true, 'Back still belongs to this input')
  visualTop = 330
  page.refreshEmbeddedKeyboard()
  assert.equal(page.keyboardHeight, 86)
  resize(0)
  assert.equal(page.pageRecord.embeddedKeyboardVisible, false)
  visualTop = undefined
  resize(600)
  assert.equal(page.keyboardHeight, 186)
  for (const [target, key, value] of [
    [page, 'webTop', 100], [page, 'webVisible', false], [web, 'hasWebFocus', false],
    [web, 'modalInteractionBlocked', true], [app, 'isVisible', false], [app, 'currentWebViewId', 2],
    [app, 'embeddedNavigationBlocked', true], [app.navigatorManager, 'isRetainedInBackground', true],
  ]) {
    const old = target[key]
    target[key] = value
    page.refreshEmbeddedKeyboard()
    assert.equal(events.at(-1), 0, key)
    target[key] = old
    page.refreshEmbeddedKeyboard()
    assert.equal(events.at(-1), 186, key)
  }
  page.webHeight = 260
  page.refreshEmbeddedKeyboard()
  assert.equal(page.keyboardHeight, 146)
  pixels = 1800
  page.refreshEmbeddedKeyboard()
  assert.equal(page.keyboardHeight, 90)
  resize(640)
  assert.equal(page.keyboardHeight, 110)
  page.embeddedFocusListener(false)
  assert.equal(page.pageRecord.embeddedKeyboardVisible, false)
  assert.equal(page.pageRecord.embeddedInputBottom, undefined)
  assert.equal(page.keyboardHeight, 0)
  app.embeddedHost = undefined
  resize(600)
  assert.equal(page.keyboardHeight, 300, 'fullscreen retains the full IME height')
})

test('an embedded focus transfer refreshes the current keyboard inset and clears it on blur (#475)', async () => {
  const f = fixture(), changes = []
  f.app.embeddedHost = { visibleInHost: true }
  f.app.isVisible = true
  f.app.navigatorManager.getPageRecordById = () => ({ onEmbeddedKeyboardChange: focused => changes.push(focused) })
  await f.controller.showFocusedKeyboard(1)
  f.controller.cancelFocusedKeyboard()
  assert.deepEqual(changes, [true, false])
  f.app.embeddedHost.visibleInHost = false
  await f.controller.showFocusedKeyboard(2)
  assert.equal(f.shown(), 1)
  f.app.embeddedHost.visibleInHost = true
  f.app.isVisible = false
  await f.controller.showFocusedKeyboard(3)
  assert.equal(f.shown(), 1)
})

test('keyboard Back does not hide a host input or let an old focus request reopen the IME (#475)', async () => {
  const f = fixture()
  f.app.embeddedHost = { visibleInHost: true }
  f.app.isVisible = true
  f.controller.webContainer.hasWebFocus = false
  await f.controller.hideFocusedKeyboard()
  assert.equal(f.hidden(), 0)
  f.controller.webContainer.hasWebFocus = true
  let finish
  f.controller.runJavaScript = () => new Promise(resolve => { finish = resolve })
  const pending = f.controller.showFocusedKeyboard(1)
  await f.controller.hideFocusedKeyboard()
  finish('true')
  await pending
  assert.deepEqual([f.hidden(), f.shown()], [1, 0])
})
