import { util } from '@kit.ArkTS'
import web_webview from '@ohos.web.webview'
import { DMPApp } from '../DApp/DMPApp'
import { DMPLaunchType } from '../DApp/config/DMPAppConfig'
import { WebViewLifeCycle } from './DMPWebViewLifeCycle'
import { DMPWebComponent } from './DMPWebComponent'
import { DMPWebViewProxy } from './DMPWebViewProxy'
import { DMPContextUtils } from '../Utils/DMPContextUtils'
import { inputMethod } from '@kit.IMEKit'
import { DMPAppManager } from '../DApp/DMPAppManager'
import { DMPLogger } from '../EventTrack/DMPLogger'
import { Tags } from '../EventTrack/Tags'
import { keyboardFocusCheck } from './DMPKeyboardFocus'

const DMP_DEFAULT_PAGE_FRAME: string = 'pageFrame.html'

// A custom page can paint its theme on a full-screen view inside a transparent
// body. Ignore smaller elements (in particular the button opening the page).
const PAGE_BACKGROUND_SCRIPT: string = `(() => {
  const { innerWidth: w, innerHeight: h } = window;
  if (!w || !h) return -2;
  // Opacity applies to a whole subtree but isn't inherited by its children.
  const opaque = node => {
    for (let layer = node; layer; layer = layer.parentElement) {
      if (Number(getComputedStyle(layer).opacity) < 1) return false;
    }
    return true;
  };
  // Hit testing accounts for ancestor clipping that the child's rect omits.
  // Reuse the four stacks if the first candidate is only partially visible.
  let corners;
  for (const node of document.elementsFromPoint(w / 2, h / 2)) {
    const box = node.getBoundingClientRect();
    if (box.left > 1 || box.top > 1 || box.right < w - 1 || box.bottom < h - 1) continue;
    const style = getComputedStyle(node);
    const match = /^rgb\\((\\d+),\\s*(\\d+),\\s*(\\d+)\\)$/.exec(style.backgroundColor);
    if (!match || !opaque(node)) continue;
    if (!corners) {
      corners = [[1, 1], [w - 1, 1], [1, h - 1], [w - 1, h - 1]]
        .map(([x, y]) => document.elementsFromPoint(x, y));
    }
    if (corners.every(stack => stack.includes(node))) {
      return (match[1] << 16) | (match[2] << 8) | Number(match[3]);
    }
  }
  return -1;
})()`

interface DMPJavaScriptProxy {
  object: object;
  name: string;
  methodList: Array<string>;
  asyncMethodList: Array<string>;
  controller: WebviewController;
}

export class DMPWebViewController extends web_webview.WebviewController {
  readonly nativeWebTag: string
  webViewId: number
  private webViewProxy: DMPWebViewProxy
  webContainer: DMPWebComponent | undefined | null
  app: DMPApp;
  subController?: DMPWebViewController;
  webViewLifeCycle: WebViewLifeCycle = new WebViewLifeCycle()
  isPageEnd: Boolean = false;
  isControllerAttached: boolean = false;
  private keyboardGeneration: number = 0
  private pendingKeyboardRevision: number | undefined
  private paintFallback?: number

  constructor(webViewId: number, app: DMPApp, nativeWebTag: string = 'dimina-' + util.generateRandomUUID()) {
    super(nativeWebTag)
    this.nativeWebTag = nativeWebTag
    this.app = app
    this.webViewId = webViewId
    // Cannot read property appIndex of undefined
    this.webViewProxy = new DMPWebViewProxy(this.webViewId, app.appIndex, () => {
      // Query the actual calling frame; the current top-level URL alone cannot
      // authenticate a native proxy exposed to an embedded document.
      try {
        const frameUrl = this.getLastJavascriptProxyCallingFrameUrl().split('#')[0].split('?')[0]
        const trustedUrl = this.loadPath().split('#')[0].split('?')[0]
        return frameUrl === trustedUrl || (trustedUrl.startsWith('/') && frameUrl === `file://${trustedUrl}`)
      } catch {
        return false
      }
    })
  }

  // 老 api，只能注册一个对象
  genProxy() {
    let jsp: DMPJavaScriptProxy = {
      object: this.webViewProxy,
      name: "DiminaRenderBridge",
      methodList: ["invoke"],
      asyncMethodList: ["publish", "requestKeyboard"],
      controller: this
    }

    return jsp
  }

  getWebViewProxy() {
    return this.webViewProxy
  }

  //公共配置
  initConfig() {
    this.setCustomUserAgent(`${this.getUserAgent()} dimina miniProgram ${this.app.appConfig?.userAgent ?? ''}`);
  }

  loadPath(): string {
    let app: DMPApp = this.app;
    let path: string = '';
    const vConsoleQuery = (DMPContextUtils.debugMode || app.appConfig.isDebugMode) ? '?vconsole=1' : '';

    if (app.appConfig.launchAppType === DMPLaunchType.DebugUrl) {
      const mainPkgPath = app.bundleManager.getCurrentJSSdkDir();
      const pagePath = DMP_DEFAULT_PAGE_FRAME;
      const path = `${mainPkgPath}/${pagePath}${vConsoleQuery}`
      return path;
    } else {
      path = `http://127.0.0.1/pageFrame.html${vConsoleQuery}`;
    }

    return path;
  }

  notifyPageEnd() {
    this.isPageEnd = true;
    this.webViewLifeCycle.notifyPageEnd()
  }

  notifyPageBegin() {
    this.app.render.invalidateCanvasUi(this.webViewId, this)
    this.cancelFocusedKeyboard()
    this.isPageEnd = false;
    this.webViewLifeCycle.notifyPageBegin()
  }

  notifyControllerAttached() {
    this.isControllerAttached = true;
    this.initConfig()
    this.app.render.flushPendingScripts(this.webViewId)
  }

  notifyControllerDetached() {
    this.finishPageTransition()
    this.app.render.invalidateCanvasUi(this.webViewId, this)
    this.cancelFocusedKeyboard()
    this.isControllerAttached = false;
  }

  // null means no solid viewport background. An unavailable renderer returns
  // undefined, which must not be mistaken for a transparent destination.
  async readPageBackgroundColor(): Promise<string | null | undefined> {
    if (!this.isControllerAttached) return undefined
    // Never let an unresponsive source renderer hold up the native route.
    let timer: number | undefined
    try {
      const deadline = new Promise<string>((resolve) => {
        timer = setTimeout(() => resolve(''), 80)
      })
      const result = await Promise.race([this.runJavaScript(PAGE_BACKGROUND_SCRIPT), deadline])
      if (result === '-1') return null
      const rgb = Number(result)
      if (/^\d+$/.test(result) && rgb <= 0xffffff) {
        return '#' + rgb.toString(16).padStart(6, '0')
      }
    } catch (_) {
      // A detached page may no longer accept scripts.
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
    return undefined
  }

  notifyPageDomReady(): void {
    if (this.paintFallback !== undefined) return
    // domReady can precede both native mounting and ArkWeb's first paint.
    // Only the backing color is temporary. A CSS-only page may never report FCP.
    this.paintFallback = setTimeout(() => this.finishPageTransition(), 500)
    this.readPageBackgroundColor().then((color) => {
      // A transparent destination needs its own default behind its first text.
      if (color === null) this.finishPageTransition()
    })
  }

  finishPageTransition(): void {
    // Ignore paints from the preloaded pageFrame before the mini program mounts.
    if (this.paintFallback === undefined) return
    clearTimeout(this.paintFallback)
    this.paintFallback = undefined
    const page = this.app.navigatorManager.getPageRecordById(this.webViewId)
    if (page) page.transitionBackgroundColor = undefined
  }

  private canShowKeyboard(): boolean {
    const manager = DMPAppManager.sharedInstance()
    const host = this.app.embeddedHost
    if (host && (host.disposed || !host.visibleInHost || !this.app.isVisible)) return false
    return this.isControllerAttached && manager.isHostVisible()
      && manager.getPresentedApp(this.app.embeddedHost) === this.app
      && this.app.currentWebViewId === this.webViewId
      && !this.app.navigatorManager.isRetainedInBackground
      && this.webContainer !== undefined && this.webContainer !== null
      && !this.webContainer.modalInteractionBlocked
  }

  async showFocusedKeyboard(revision: number): Promise<void> {
    if (!Number.isSafeInteger(revision) || !this.canShowKeyboard()) return
    this.keyboardGeneration++
    this.pendingKeyboardRevision = revision
    try {
      this.requestFocus()
      await this.flushFocusedKeyboard()
    } catch (error) {
      this.cancelFocusedKeyboard()
      DMPLogger.w(Tags.DMP_WEB_COMPONENT, 'Unable to focus input container: ' + String(error))
    }
  }

  private invalidateKeyboardRequest(): void {
    this.keyboardGeneration++
    this.pendingKeyboardRevision = undefined
  }

  async hideFocusedKeyboard(): Promise<void> {
    if (!this.app.embeddedHost || !this.canShowKeyboard() || !this.webContainer?.hasWebFocus) return
    this.invalidateKeyboardRequest()
    try {
      await inputMethod.getController().hideTextInput()
    } catch (error) {
      DMPLogger.w(Tags.DMP_WEB_COMPONENT, 'Unable to hide focused input keyboard: ' + String(error))
    }
  }

  cancelFocusedKeyboard(): void {
    this.invalidateKeyboardRequest()
    if (this.app.embeddedHost) {
      this.app.navigatorManager.getPageRecordById(this.webViewId)?.onEmbeddedKeyboardChange?.(false)
    }
  }

  async flushFocusedKeyboard(): Promise<void> {
    if (this.pendingKeyboardRevision === undefined || !this.canShowKeyboard()
      || !this.webContainer?.hasWebFocus) return
    const revision = this.pendingKeyboardRevision
    const generation = this.keyboardGeneration
    this.pendingKeyboardRevision = undefined
    try {
      // The evaluation acknowledges the DOM focus and rejects stale focus/blur requests.
      const focused = await this.runJavaScript(keyboardFocusCheck(revision))
      if (focused !== 'true' || generation !== this.keyboardGeneration || !this.canShowKeyboard()
        || !this.webContainer?.hasWebFocus) return
      if (this.app.embeddedHost) {
        this.app.navigatorManager.getPageRecordById(this.webViewId)?.onEmbeddedKeyboardChange?.(true)
      }
      await inputMethod.getController().showTextInput()
    } catch (error) {
      DMPLogger.w(Tags.DMP_WEB_COMPONENT, 'Unable to show focused input keyboard: ' + String(error))
    }
  }
}
