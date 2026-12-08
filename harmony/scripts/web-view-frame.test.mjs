import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { test } from 'node:test'

const require = createRequire(new URL('../../fe/packages/compiler/package.json', import.meta.url))
const { transformSync } = require('esbuild')
function load(name, deps) {
  const source = fs.readFileSync(new URL(`../dimina/src/main/ets/${name}`, import.meta.url), 'utf8')
  const module = { exports: {} }
  vm.runInNewContext(transformSync(source, { loader: 'ts', format: 'cjs' }).code, {
    module, exports: module.exports, require: name => { assert.ok(name in deps, name); return deps[name] },
  })
  return module.exports
}
function fixture() {
  const calls = []
  const forwarded = []
  const app = { appIndex: 1, render: { getController: () => ({ showFocusedKeyboard: () => calls.push('keyboard') }) } }
  const manager = { sharedInstance: () => ({ getApp: () => app }) }
  const logger = { DMPLogger: { w() {}, e() {} } }
  const map = load('Utils/DMPMap.ts', { '@kit.ArkTS': {} })
  const proxy = load('HybridContainer/DMPWebViewProxy.ets', {
    '../Service/DMPChannelProxyNext': { DMPChannelProxyNext: {
      messageHandlerNext(type, body, target) {
        calls.push('invoke')
        forwarded.push({ type, body: JSON.parse(body.toStr()), target })
        return true
      },
      RenderToService(msg) { calls.push('publish'); forwarded.push(msg) },
    } },
    '../Utils/DMPMap': map,
    '../DApp/DMPAppManager': { DMPAppManager: manager },
    '../EventTrack/DMPLogger': logger, '../EventTrack/Tags': { Tags: {} },
  })
  const { DMPWebViewController } = load('HybridContainer/DMPWebViewController.ets', {
    '@ohos.web.webview': { WebviewController: class {} },
    '@kit.ArkTS': { util: { generateRandomUUID: () => 'frame' } },
    '../DApp/config/DMPAppConfig': {}, './DMPWebViewLifeCycle': { WebViewLifeCycle: class {} },
    './DMPWebViewProxy': proxy, '../Utils/DMPContextUtils': {}, './DMPKeyboardFocus': {},
    '@kit.IMEKit': {}, '../DApp/DMPAppManager': { DMPAppManager: manager },
    '../EventTrack/DMPLogger': logger, '../EventTrack/Tags': { Tags: {} },
  })
  const controller = new DMPWebViewController(1, app)
  controller.loadPath = () => 'http://127.0.0.1/pageFrame.html?vconsole=1'
  controller.getLastJavascriptProxyCallingFrameUrl = () => 'http://127.0.0.1/pageFrame.html'
  return {
    calls, forwarded, controller, bridge: controller.getWebViewProxy(),
    embeddedBridge: identity => new proxy.DMPWebViewProxy(2, app.appIndex, undefined, () => identity),
  }
}
const message = { type: 'invokeAPI', target: 'container', body: {} }
test('trusted render frame can invoke, publish and request the keyboard', async () => {
  const f = fixture()
  assert.equal(f.bridge.invoke(message), true)
  await f.bridge.publish('{}'); await f.bridge.requestKeyboard(1)
  assert.deepEqual(f.calls, ['invoke', 'publish', 'keyboard'])
})
for (const url of ['https://h5.example/form', 'http://127.0.0.1/other.html', 'about:blank', '']) {
  test(`an embedded calling frame cannot use the host native proxy: ${url}`, async () => {
    const f = fixture()
    f.controller.getLastJavascriptProxyCallingFrameUrl = () => url
    assert.equal(f.bridge.invoke(message), false)
    await f.bridge.publish('{}'); await f.bridge.requestKeyboard(1)
    assert.deepEqual(f.calls, [])
  })
}
test('failure to identify the calling frame does not open native access', () => {
  const f = fixture()
  f.controller.getLastJavascriptProxyCallingFrameUrl = () => { throw new Error('not attached') }
  assert.equal(f.bridge.invoke(message), false)
  assert.deepEqual(f.calls, [])
})

function h5Message(name = 'h5postMessage') {
  return {
    type: 'h5SdkAction', target: 'service',
    body: {
      name, bridgeId: 99, parentWebViewId: 91, nativeWebViewId: 'other-web-view', moduleId: 'other-module',
      nativeWebViewMountToken: 'other-mount',
      attrs: { message: 'otherHandler' }, params: { data: { params: { data: { value: 42 } } }, success: 'callback' },
    },
  }
}

const embeddedIdentity = {
  id: 'editor-web-view', parentWebViewId: 1, moduleId: 'page-module', message: 'onEditorMessage', mountToken: 'editor-mount',
}

function expectedEmbeddedMessage(name = 'h5postMessage') {
  const msg = h5Message(name)
  return { ...msg, body: {
    ...msg.body,
    bridgeId: 2,
    parentWebViewId: embeddedIdentity.parentWebViewId,
    nativeWebViewId: embeddedIdentity.id,
    nativeWebViewMountToken: embeddedIdentity.mountToken,
    moduleId: embeddedIdentity.moduleId,
    attrs: { message: embeddedIdentity.message },
  } }
}

test('attributes an embedded H5 invoke to its own web-view and bound handler', () => {
  const f = fixture()
  const bridge = f.embeddedBridge(embeddedIdentity)
  assert.equal(bridge.invoke(h5Message()), true)
  assert.deepEqual(f.forwarded, [expectedEmbeddedMessage()])
})

test('attributes an embedded H5 publish to the same native owner as invoke', async () => {
  const f = fixture()
  const bridge = f.embeddedBridge(embeddedIdentity)
  await bridge.publish(JSON.stringify(h5Message('H5postMessage')))
  assert.deepEqual(f.forwarded.map(msg => JSON.parse(msg)), [expectedEmbeddedMessage('H5postMessage')])
})

test('serializes the native component id the same way as the WXML element id', () => {
  const f = fixture()
  f.embeddedBridge({ ...embeddedIdentity, id: 12 }).invoke(h5Message())
  assert.equal(f.forwarded[0].body.nativeWebViewId, '12')
})

test('keeps an embedded proxy on its original mount when the host updates its attributes', async () => {
  const f = fixture()
  const identity = { ...embeddedIdentity }
  const original = f.embeddedBridge(identity)
  identity.mountToken = 'next-mount'
  const next = f.embeddedBridge(identity)

  original.invoke(h5Message())
  await original.publish(JSON.stringify(h5Message()))
  next.invoke(h5Message())

  assert.deepEqual([
    f.forwarded[0].body.nativeWebViewMountToken,
    JSON.parse(f.forwarded[1]).body.nativeWebViewMountToken,
    f.forwarded[2].body.nativeWebViewMountToken,
  ], ['editor-mount', 'editor-mount', 'next-mount'])
})

test('clears guest mount tokens when the native WebView came from an older renderer', async () => {
  const f = fixture()
  const bridge = f.embeddedBridge({ ...embeddedIdentity, mountToken: undefined })
  bridge.invoke(h5Message())
  await bridge.publish(JSON.stringify(h5Message()))

  assert.equal('nativeWebViewMountToken' in f.forwarded[0].body, false)
  assert.equal('nativeWebViewMountToken' in JSON.parse(f.forwarded[1]).body, false)
})

test('preserves valid embedded navigation messages and drops malformed publications', async () => {
  const f = fixture()
  const bridge = f.embeddedBridge(embeddedIdentity)
  const navigation = h5Message('H5navigateTo')
  const published = JSON.stringify(navigation)
  assert.equal(bridge.invoke(navigation), true)
  await bridge.publish(published)
  await bridge.publish('not a JSON message')
  assert.deepEqual(f.forwarded, [navigation, published])
})
