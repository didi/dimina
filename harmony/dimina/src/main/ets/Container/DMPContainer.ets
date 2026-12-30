import { DMPBridges } from '../Bridges/DMPBridges';
import { DMPBridgeCallback, DMPBridgeCallbackType } from '../Bridges/DMPTSUtil';
import { DMPViewport } from './DMPEmbeddedHost';
import { DMPRuntimeDiagnostics } from '../EventTrack/DMPRuntimeDiagnostics';
import { DMPApp } from '../DApp/DMPApp';
import { DMPChannelProxyNext } from '../Service/DMPChannelProxyNext';
import { DMPMap } from '../Utils/DMPMap';
import { DMPContextUtils } from '../Utils/DMPContextUtils';
import { DMPHostEnvBuilder } from '../Utils/DMPHostEnvBuilder';

export enum ResourceLoadType {
  Init = 0 << 0,
  ServiceLoaded = 1 << 0,
  RenderLoaded = 1 << 1,
  AllLoaded = 3 << 0
}

// The owner is bound before loading resources, which can reply synchronously.
export interface DMPPendingNavigation {
  webViewId?: number
  transitionBackgroundColor?: string
}

export class DMPContainer {
  app: DMPApp;
  pendingNavigation?: DMPPendingNavigation
  private loadStatusMap: Map<number, ResourceLoadType> = new Map();

  constructor(app: DMPApp) {
    this.app = app
  }

  get isNavigating(): boolean {
    return this.pendingNavigation !== undefined
  }

  finishNavigation(webViewId: number): void {
    if (this.pendingNavigation && this.pendingNavigation.webViewId === webViewId) {
      this.pendingNavigation = undefined
    }
  }

  hasLoadResource(webViewId: number, type: ResourceLoadType) {
    let status: ResourceLoadType = this.loadStatusMap.get(webViewId) ?? ResourceLoadType.Init;
    status = status | type;
    this.loadStatusMap.set(webViewId, status);
  }

  isResourceLoaded(webViewId: number) {
    return this.loadStatusMap.get(webViewId) === ResourceLoadType.AllLoaded;
  }

  windowResizeCallback?: DMPBridgeCallback
  private activeWindowSize?: DMPViewport

  measureEmbeddedPage(webViewId: number, width: number, height: number): void {
    if (!this.app.embeddedHost || this.app.embeddedHost.disposed) return
    const page = this.app.navigatorManager.getPageRecordById(webViewId)
    const size = new DMPViewport(width, height)
    if (!page || !size.valid() || size.equals(page.embeddedSize)) return
    page.embeddedSize = size
    const pending = page.pendingTabResource
    if (pending !== undefined) {
      page.pendingTabResource = undefined
      this.loadResourceService(webViewId, pending)
    }
    if (webViewId === this.app.currentWebViewId) this.refreshEmbeddedPage(webViewId)
  }

  embeddedDomReady(webViewId: number): void {
    if (!this.app.embeddedHost) return
    const page = this.app.navigatorManager.getPageRecordById(webViewId)
    if (!page) return
    page.embeddedReady = true
    this.refreshEmbeddedPage(webViewId)
  }

  refreshEmbeddedPage(webViewId: number): void {
    const page = this.app.navigatorManager.getPageRecordById(webViewId)
    if (!page || webViewId !== this.app.currentWebViewId || !this.app.embeddedHost ||
      this.app.embeddedHost.disposed || !this.app.isVisible) return
    // Harmony's Worker reads synchronous APIs from hostEnv. Refresh it before
    // either resize callback, including a cached page returning to the front.
    this.updateHostEnv()
    const size = page.embeddedSize
    if (!page.embeddedReady || !size) return
    // An initial measurement sets a new baseline even when onLoad already
    // received it (e.g. leaving a tab and opening a taller detail page).
    const windowChanged = !size.equals(this.activeWindowSize)
    this.activeWindowSize = size
    if (size.equals(page.deliveredSize)) return
    page.deliveredSize = size
    const metrics = DMPHostEnvBuilder.windowMetrics(this.app)
    const event = new DMPMap({
      size: { windowWidth: size.width, windowHeight: size.height },
      deviceOrientation: (metrics.getNumber('screenWidth') ?? 0) > (metrics.getNumber('screenHeight') ?? 0) ? 'landscape' : 'portrait'
    })
    // Window subscriptions span all pages. A returning cached page may need
    // its own onResize for a size that the active page already reported.
    if (windowChanged) {
      this.windowResizeCallback?.(event, DMPBridgeCallbackType.Success)
    }
    DMPChannelProxyNext.ContainerToService(new DMPMap({
      type: 'pageResize', body: { bridgeId: webViewId, size: event }
    }), this.app.appIndex)
  }

  public loadResourceService(webViewId: number, pagePath: string) {
    if (this.app.embeddedHost?.disposed) return
    const appConfig = this.app?.bundleManager.getJsAppModuleConfig()
    const root = appConfig?.getRootPackage(pagePath)
    const navigator = this.app.navigatorManager.findNavigatorByWebViewId(webViewId)
    const launchConfig = navigator?.getLaunchConfig()
    const pageRecord = this.app.navigatorManager.getPageRecordById(webViewId)
    if (pageRecord && this.app.embeddedHost) {
      // A warm tab WebView can finish loading before the tab bar has been
      // laid out. Use the actual content area for onLoad's synchronous APIs.
      if (!pageRecord.embeddedSize && appConfig?.isTabBarPage(pagePath)) {
        pageRecord.pendingTabResource = pagePath
        return
      }
      pageRecord.deliveredSize = pageRecord.embeddedSize ?? this.app.embeddedHost.size
    }

    const msg: DMPMap = new DMPMap({
      type: 'loadResource',
      body: {
        bridgeId: webViewId,
        appId: this.app.appConfig.appId,
        pagePath: pagePath,
        runtimeType: appConfig?.runtimeType ?? 'miniProgram',
        debugEnabled: (DMPContextUtils.debugMode || this.app.appConfig.isDebugMode) ? 'true' : 'false',
        query: pageRecord?.params?.get('query') ?? new DMPMap(),
        scene: launchConfig?.scene,
        referrerInfo: launchConfig?.referrerInfo,
        root: root,
        hostEnv: DMPHostEnvBuilder.buildSnapshot(this.app, webViewId),
      }
    })

    DMPChannelProxyNext.ContainerToService(msg, this.app.appIndex)
  }

  public loadResourceRender(webViewId: number, pagePath: string) {
    const appConfig = this.app?.bundleManager.getJsAppModuleConfig()
    const root = appConfig?.getRootPackage(pagePath)
    const msg: DMPMap = new DMPMap({
      type: 'loadResource',
      body: {
        bridgeId: webViewId,
        appId: this.app.appConfig.appId,
        pagePath: pagePath,
        runtimeType: appConfig?.runtimeType ?? 'miniProgram',
        debugEnabled: (DMPContextUtils.debugMode || this.app.appConfig.isDebugMode) ? 'true' : 'false',
        root: root
      }
    })

    DMPChannelProxyNext.ContainerToRender(msg, this.app, webViewId)
  }

  public updateHostEnv(): void {
    let hasLoadedService: boolean = false
    this.loadStatusMap.forEach((status: ResourceLoadType) => {
      if ((status & ResourceLoadType.ServiceLoaded) !== 0) {
        hasLoadedService = true
      }
    })
    if (!hasLoadedService) {
      return
    }

    const msg: DMPMap = new DMPMap({
      type: 'hostEnvUpdate',
      body: DMPHostEnvBuilder.buildSnapshot(this.app)
    })
    DMPChannelProxyNext.ContainerToService(msg, this.app.appIndex)
  }

  public callBridgeMethods(methodName: string, webViewId: number,
    params: DMPMap | number | string | boolean | object, app: DMPApp,
    extBridge?: boolean): number | string | boolean | object {
    const call = DMPRuntimeDiagnostics.beginCall(methodName, app.appConfig.appId,
      app.navigatorManager?.getPageRecordById(webViewId)?.pagePath, String(webViewId))
    return DMPBridges.callMethodsNext(methodName, webViewId, params, app.appIndex, app.appModuleManager, call, extBridge)
  }

  public callWebviewBridgeMethods(methodName: string, webViewId: number,
    params: DMPMap | number | string | boolean | object, app: DMPApp,
    extBridge?: boolean): DMPMap | number | string | boolean | object {
    return DMPBridges.callWebViewMethods(methodName, webViewId, params, app, extBridge)
  }
}
