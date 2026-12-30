import { DMPAppConfig, DMPLaunchType } from './config/DMPAppConfig'
import { DMPCustomConfig, DMPLaunchConfig, DMPOpenType, DMPScene } from './config/DMPLaunchConfig'
import { DMPFileManager } from '../Bundle/Util/DMPFileManager'
import { DMPService } from '../Service/DMPService'
import { DMPRender } from '../Render/DMPRender'
import { DMPBridges } from '../Bridges/DMPBridges'
import { DMPBundleManager } from '../Bundle/DMPBundleManager'
import { DMPBundleInstallConfig } from '../Bundle/Model/DMPBundleInstallConfig'
import { DMPContextUtils } from '../Utils/DMPContextUtils'
import { DMPBundleLoadInfo } from '../Bundle/Model/DMPBundleLoadInfo'
import { DMPContainer } from '../Container/DMPContainer'
import { DMPEmbeddedHost } from '../Container/DMPEmbeddedHost'
import { DMPLogger } from '../EventTrack/DMPLogger'
import { DMPRuntimeDiagnostics } from '../EventTrack/DMPRuntimeDiagnostics'
import { Tags } from '../EventTrack/Tags'
import window from '@ohos.window'
import { ImageKnife } from '@ohos/imageknifepro'
import { DMPWebViewController } from '../HybridContainer/DMPWebViewController'
import { DMPAppModuleManager } from '../Bridges/DMPAppModuleManager'
import { DMPExtModuleHandler } from '../Bridges/DMPExtModuleHandler'
import { DMPWindowUtil } from '../Utils/DMPWindowUtils'
import { DMPEntryContext } from './config/DMPEntryContext'
import { DMPChannelProxyNext } from '../Service/DMPChannelProxyNext'
import { DMPMap } from '../Utils/DMPMap'
import { DMPMapManager } from '../Bridges/Map/DMPMapBridgeManager'
import { DMPWebViewCachePool } from '../HybridContainer/DMPWebViewCachePool'
import { EngineStatus, StatusMonitor } from './utils/DMPStatusMonitor'
import { common } from '@kit.AbilityKit'
import { DMPNavigatorDelegate } from '../Navigator/DMPNavigatorDelegate'
import { DMPAppManager } from './DMPAppManager'
import { DMPMiniProgramPathParser } from './DMPMiniProgramPresentationStack'
import { DMPNavigatorManager } from '../Navigator/DMPNavigatorManager'
import { DMPPageStateTeardown } from '../Navigator/DMPPageStateTeardown'
import { DRouter } from '../Navigator/DRouter'
import { DMPAppLifecycle } from './DMPAppLifecycle'
import { DMPDeviceUtil } from '../Utils/DMPDeviceUtils'
import { DMPRemoteUpdateManager } from '../Bundle/DMPRemoteUpdateManager'
import { DMPSocketTransportFactory, DMPWebSocketManager } from '../Bridges/Network/DMPWebSocketManager'
import { DMPNetworkInterceptor } from '../HttpManager/DMPNetworkInterceptor'
import { DMPAppModuleManagerLifecycle } from '../Bridges/DMPAppModuleManagerLifecycle'
import { DMPAppRuntimeLifecycle } from './utils/DMPAppRuntimeLifecycle'
import { DMPAppVisibilityLedger } from './utils/DMPAppVisibilityLedger'
import { CanvasExportJobRegistry } from '../Bridges/CanvasExportJobRegistry'
import { DMPJavaScriptSourceURL } from '../Service/DMPJavaScriptSourceURL'
import { DMPDefaultVirtualFilePrefix, DMPVirtualFileConfig } from '../Bundle/Util/DMPFileUrlConvertor'
export type DMPBundleUpdateCallback = () => void;

export interface DMPAppInitOptions {
  apiNamespaces?: string[];
  virtualFilePrefix?: string;
}

//小程序应用实例
export class DMPApp {
  appIndex: number;
  appConfig: DMPAppConfig
  readonly networkInterceptor?: DMPNetworkInterceptor;
  readonly networkWebSocketTransportFactory?: DMPSocketTransportFactory;
  customConfig: DMPCustomConfig = new DMPCustomConfig();
  private onUpdateResults: DMPBundleUpdateCallback[] = []
  private _container: DMPContainer = new DMPContainer(this)
  private static _context: common.UIAbilityContext
  private static _apiNamespaces: string[] = []
  private _containerBridges: DMPBridges = new DMPBridges()
  private static _entryContext: DMPEntryContext
  private _appModuleManagerLifecycle: DMPAppModuleManagerLifecycle
  private _mapManager: DMPMapManager = new DMPMapManager(this)
  private _runtimeGeneration: number = 0
  private _runtimeLifecycle: DMPAppRuntimeLifecycle = new DMPAppRuntimeLifecycle()
  private _visibilityLedger: DMPAppVisibilityLedger = new DMPAppVisibilityLedger()
  private _keyboardHeight: number = 0
  // 宿主后台期间攒下的那一次恢复要带的 enter options，见 [stashMiniProgramShow]。
  private _pendingShowScene: DMPScene | undefined = undefined
  private _pendingShowReferrer: DMPMap | undefined = undefined
  private _hostEntryOptions: DMPMap | undefined = undefined
  private _hostEntryPending: boolean = false
  private _closeInProgress?: Promise<void>
  private _deferredLaunchConfigs: DMPLaunchConfig[] = []
  private _restarting: boolean = false
  private _pendingLaunchConfigs?: Set<DMPLaunchConfig>
  private _webViewCachePool: DMPWebViewCachePool = new DMPWebViewCachePool(this)
  private _service: DMPService
  private _lastLaunchFailed: boolean = false
  private _engineStatus: StatusMonitor<EngineStatus> = new StatusMonitor()
  private _render: DMPRender = new DMPRender(this)
  router: DRouter = DRouter.getInstance();
  readonly embeddedHost?: DMPEmbeddedHost

  private static readonly deviceMetricsChangeCallback = (_metrics: DMPMap): void => {
    DMPAppManager.sharedInstance().appPools.forEach((app: DMPApp) => {
      app.container.updateHostEnv()
    })
  }

  public get render(): DMPRender {
    return this._render
  }

  constructor(appConfig: DMPAppConfig, appIndex: number, embeddedHost?: DMPEmbeddedHost) {
    this.embeddedHost = embeddedHost
    if (embeddedHost) this.router = embeddedHost.router
    this.appIndex = appIndex;
    this.appConfig = appConfig
    this.networkInterceptor = appConfig.networkInterceptor;
    this.networkWebSocketTransportFactory = appConfig.networkWebSocketTransportFactory;
    CanvasExportJobRegistry.activate(this.appConfig.appId, this.canvasExportOwner)
    this._appModuleManagerLifecycle = new DMPAppModuleManagerLifecycle(
      new DMPAppModuleManager(this),
      (): DMPAppModuleManager => new DMPAppModuleManager(this)
    )
    this._service = new DMPService(this.appIndex, this.appConfig, this.networkInterceptor)
    this._bundleManager = new DMPBundleManager(this);
  }

  public get container(): DMPContainer {
    return this._container
  }

  public static get context(): common.UIAbilityContext {
    return DMPApp._context
  }

  public get containerBridges(): DMPBridges {
    return this._containerBridges
  }

  public static get entryContext(): DMPEntryContext {
    return DMPApp._entryContext
  }

  public get appModuleManager(): DMPAppModuleManager {
    return this._appModuleManagerLifecycle.manager as DMPAppModuleManager
  }

  private _bundleManager: DMPBundleManager

  public get bundleManager(): DMPBundleManager {
    return this._bundleManager
  }

  public get service(): DMPService {
    return this._service
  }

  public get mapManager(): DMPMapManager {
    return this._mapManager
  }

  private _navigatorManager: DMPNavigatorManager = new DMPNavigatorManager(this);

  public get webViewCachePool(): DMPWebViewCachePool {
    return this._webViewCachePool
  }

  public get navigatorManager(): DMPNavigatorManager {
    return this._navigatorManager
  }

  public get engineStatus(): StatusMonitor<EngineStatus> {
    return this._engineStatus
  }

  public get runtimeGeneration(): number {
    return this._runtimeGeneration
  }

  public get canvasExportOwner(): string {
    return `${this.appIndex}:${this._runtimeGeneration}`
  }

  private _bottomSafeHeight = -1

  public get bottomSafeHeight() {
    return this._bottomSafeHeight
  }

  public get currentWebViewId(): number {
    // 走 getActivePageRecord：tab 模式下返回真实选中 tab，
    // 否则返回栈顶（含 navigateTo 推入的页面 / 非 tab 场景）
    return this.navigatorManager!.getActivePageRecord()?.webViewId ?? -1
  }

  get isVisible(): boolean {
    return this._visibilityLedger.isVisible
  }

  // Opener and guest use one nested Navigation, but keep separate page ledgers.
  get embeddedNavigationBlocked(): boolean {
    const host = this.embeddedHost
    return host !== undefined && (host.disposed || host.presentations.top()?.appIndex !== this.appIndex)
  }

  public notifyKeyboardHeight(webViewId: number, height: number): void {
    if (this._visibilityLedger.isVisible && webViewId === this.currentWebViewId) {
      this.publishKeyboardHeight(Math.max(0, Math.round(height)))
    }
  }

  private publishKeyboardHeight(height: number): void {
    if (height === this._keyboardHeight) return
    this._keyboardHeight = height
    DMPChannelProxyNext.ContainerToService(new DMPMap({
      type: 'keyboardHeightChange',
      body: { height }
    }), this.appIndex)
  }

  public static getWindowStage(): window.WindowStage {
    return DMPApp._entryContext.getWindowStage();
  }

  static init(context: DMPEntryContext, options?: DMPAppInitOptions) {
    DMPApp._entryContext = context;
    DMPApp._context = DMPApp._entryContext.getContext();
    DMPApp._apiNamespaces = options?.apiNamespaces ?? [];
    DMPVirtualFileConfig.configure(options?.virtualFilePrefix ?? DMPDefaultVirtualFilePrefix);
    ImageKnife.getInstance()
      .initFileCache(DMPApp._entryContext.getContext())
      .catch((error: Error) => {
        DMPLogger.e(Tags.LAUNCH, `ImageKnifePro initFileCache failed: ${error.message}`)
      })
    context.getWindowStage().on('windowStageEvent', DMPAppLifecycle.onWindowStageEvent);
    try {
      DMPDeviceUtil.prepareSafeAreaAndDisplayWHForWindow(context.getWindowStage().getMainWindowSync())
    } catch (_) {
      DMPDeviceUtil.prepareSafeAreaAndDisplayWH(DMPApp._entryContext.getContext())
    }
    DMPDeviceUtil.addMetricsChangeListener(DMPApp.deviceMetricsChangeCallback)
  }

  getWebController(webViewId: number): DMPWebViewController {
    return this._render.getController(webViewId)
  }

  reLaunch(config?: DMPLaunchConfig) {
    const naviCount = this.navigatorManager.count();
    if (naviCount > 1) {
      this.reLaunchCurrentStack(config);
    } else {
      this.reLaunchRootStack(config);
    }
  }

  reLaunchCurrentStack(config?: DMPLaunchConfig) {
    const curNavigator = this.navigatorManager.getCurNavigator();
    const curLaunchConfig = curNavigator!.getLaunchConfig();
    let pageCount = curNavigator?.getPageCount() ?? 1;
    if (curLaunchConfig.customLaunchPageCallBack || curLaunchConfig.openType == DMPOpenType.Insert) {
      pageCount -= 1;
    }
    curNavigator?.navigateBack(pageCount, false, false, true);
    // navigateBack -> pop() 内部没有真正的 await，上面这一行已经同步跑完：当前 navigator
    // 清完栈后，pop() 里 `_stacks.size() < 1` 的分支会把它自己从 navigatorManager 摘除。
    // 此时账本里如果还剩 navigator，就是本次 reLaunch 从未触碰过的下层 navigator（问题
    // 场景：customLaunchPageCallBack/openType=Insert 让宿主在已有 navigator 上插入了第二
    // 层）——不清掉的话它们会在共享 NavPathStack 里永久残留。复用现有的批量关闭能力，不
    // 单独实现一套清栈逻辑
    if (!this.navigatorManager.isEmpty()) {
      this.navigatorManager.closeAllNavigators(DMPPageStateTeardown.Routing, false)
    }
    //为什么延时，因为鸿蒙pop和push 会相互抵消，导致页面不能正常关闭
    const generation = this._runtimeGeneration
    setTimeout(() => {
      if (this.staleRelaunch(generation)) return
      if (config) {
        curLaunchConfig.appEntryPath = config.appEntryPath
        curLaunchConfig.query = config.query
      }
      this.launch(curLaunchConfig);
    }, 100);
  }

  private staleRelaunch(generation: number): boolean {
    return this.embeddedHost !== undefined &&
      (this.embeddedNavigationBlocked || generation !== this._runtimeGeneration || this._runtimeLifecycle.isClosing)
  }

  reLaunchRootStack(config?: DMPLaunchConfig) {
    DMPLogger.i(Tags.LAUNCH, "resetStatusAndReLaunch");
    const curNavigator = this.navigatorManager.getCurNavigator();
    const curLaunchConfig = curNavigator!.getLaunchConfig();
    let pageCount = curNavigator?.getPageCount() ?? 1;
    if (curLaunchConfig.customLaunchPageCallBack || curLaunchConfig.openType == DMPOpenType.Insert) {
      pageCount -= 1;
    }
    curNavigator?.navigateBack(pageCount, false, false, true);

    const generation = this._runtimeGeneration
    const launchMain = async () => {
      if (this.staleRelaunch(generation)) return
      DMPLogger.i(Tags.LAUNCH, "launchMain");
      await this.startMainService()
      if (this.staleRelaunch(generation)) return
      if (config) {
        curLaunchConfig.appEntryPath = config.appEntryPath
        curLaunchConfig.query = config.query
      }
      this.launch(curLaunchConfig)
    };

    setTimeout(launchMain, 100);
  }

  async reEnter(config?: DMPLaunchConfig) {
    if (this._restarting) {
      if (config) this._deferredLaunchConfigs.push(config)
      return
    }
    const current = this.getLaunchConfig()
    const generation = this._runtimeGeneration
    try {
      this.beginRuntimeReplacement()
      // Drain terminal callbacks before terminating the old Worker.
      await this._service.flush()
      if (generation !== this._runtimeGeneration || this._runtimeLifecycle.isClosing) {
        throw new Error('restart superseded by runtime teardown')
      }
      this.destroyEngine()
      // Keep the host's custom mounting options. Only replace the completion
      // after STOP has settled any in-flight route on the old config.
      if (current && config && current !== config) {
        current.appEntryPath = config.appEntryPath
        current.query = config.query
        current.scene = config.scene
        current.referrerInfo = config.referrerInfo
        current.firstDomReadyListener = config.firstDomReadyListener
        current.completion = config.completion
      }
      this.resetAndStartDimina(current ?? config ?? new DMPLaunchConfig())
    } catch (error) {
      this._restarting = false
      this.settleLaunchCompletion(config, false)
      this.failDeferredLaunches()
      throw error as Error
    }
  }

  private beginRuntimeReplacement(): void {
    // The old engine is still RUN while its Worker drains. Keep host clicks
    // off that engine until the new runtime has claimed its first page.
    this._restarting = true
    this.notifyRuntimeTeardownHide()
    this.navigatorManager.closeAllNavigators(DMPPageStateTeardown.Exit, false)
  }

  resetAndStartDimina(config: DMPLaunchConfig) {
    if (!this._runtimeLifecycle.isDestroyed) {
      this.beginRuntimeReplacement()
      this.destroyEngine()
    }
    this.rebuildRuntime()
    this._restarting = false
    const engine = this._engineStatus
    this.startDimina(DMPContextUtils.getUIAbilityContext(), config).catch((error: Error) => {
      if (engine !== this._engineStatus) return
      DMPLogger.e(Tags.LAUNCH, `restart failed: ${error.message}`)
      this.stopFailedLaunch(config)
    })
    this.resumeDeferredLaunches()
  }

  /**
   * @param afterExit 小程序已经退出过、这次是重新展示。restart 则是容器留在原地只换运行时，
   * 两者对「容器当前是否可见」的判断不同，见 DMPAppVisibilityLedger。
   */
  private rebuildRuntime(afterExit: boolean = false) {
    this.onUpdateResults = []
    this._runtimeGeneration++
    CanvasExportJobRegistry.activate(this.appConfig.appId, this.canvasExportOwner)
    // destroyEngine disposes app-scoped native listeners. A cold restart must use a fresh bridge
    // module graph; the lifecycle also replays host ext modules registered on this DMPApp.
    this._appModuleManagerLifecycle.rebuild()
    this._service = new DMPService(this.appIndex, this.appConfig, this.networkInterceptor);
    this._render = new DMPRender(this);
    this._container = new DMPContainer(this);
    this._navigatorManager = new DMPNavigatorManager(this);
    this._mapManager = new DMPMapManager(this);
    this._webViewCachePool = new DMPWebViewCachePool(this);
    this._engineStatus = new StatusMonitor();
    this._runtimeLifecycle.markReady()
    this._hostEntryOptions = undefined
    this._hostEntryPending = false
    if (afterExit) {
      this._visibilityLedger.markRuntimeRelaunched()
      // 重新启动的小程序带的是自己的启动场景，退出前攒下的那次返回场景已经过期。
      this._pendingShowScene = undefined
      this._pendingShowReferrer = undefined
    } else {
      this._visibilityLedger.markRuntimeReplaced()
    }
    this.setLocationForeground(this._visibilityLedger.isVisible)
  }

  private resumeDeferredLaunches(): void {
    this._deferredLaunchConfigs.splice(0).forEach((launchConfig: DMPLaunchConfig): void => {
      this.launchWhenRuntimeReady(launchConfig)
    })
  }

  private failDeferredLaunches(): void {
    this._deferredLaunchConfigs.splice(0).forEach((launchConfig: DMPLaunchConfig): void => {
      this.settleLaunchCompletion(launchConfig, false)
    })
  }

  private restoreRuntimeIfDestroyed(): void {
    if (!this._runtimeLifecycle.isDestroyed) {
      return
    }

    const appManager = DMPAppManager.sharedInstance()
    appManager.restoreExitedApp(this)
    try {
      this.rebuildRuntime(true)
      this.resumeDeferredLaunches()
    } catch (error) {
      appManager.exitApp(this.appConfig.appId, this.appIndex)
      throw error as Error
    }
  }

  async updateApp(): Promise<boolean> {
    DMPLogger.i(Tags.LAUNCH, "updateApp invoke")
    const activated = await DMPRemoteUpdateManager.sharedInstance()
      .activatePendingUpdate(this.appConfig.appId)
    if (!activated) {
      this.notifyUpdateManagerStatus('updatefail')
      return false
    }
    const curLaunchConfig = this.navigatorManager.getCurNavigator()?.getLaunchConfig()
    await this.reEnter(curLaunchConfig)
    return true
  }


  async startDimina(context: common.UIAbilityContext, launchConfig: DMPLaunchConfig) {
    if (this.embeddedHost?.disposed) throw new Error('embedded host is closed')
    DMPRuntimeDiagnostics.launch('launch-start', this.appConfig.appId, launchConfig.appEntryPath)
    DMPContextUtils.init(context)
    if (DMPAppManager.sharedInstance().isDestroyingAllMiniPrograms()) {
      throw new Error('destroyAllMiniPrograms in progress')
    }
    if (DMPRemoteUpdateManager.sharedInstance().isPackageOperationInProgress(this.appConfig.appId)) {
      throw new Error('package operation in progress')
    }
    this.startPackageLoader(context, launchConfig).catch((error: Error) => {
      DMPLogger.e(Tags.LAUNCH, `startDimina failed: ${error.message}`)
      this.stopFailedLaunch(launchConfig)
    })
    this.launch(launchConfig)
  }

  async startPackageLoader(context: common.UIAbilityContext, launchConfig?: DMPLaunchConfig) {
    if (this.embeddedHost?.disposed) throw new Error('embedded host is closed')
    if (this._restarting) return
    this._lastLaunchFailed = false
    let requestGeneration = this._runtimeGeneration
    try {
      DMPContextUtils.init(context)
      const requestedGeneration = this._runtimeGeneration
      await DMPAppManager.sharedInstance().collectRetainedApps()
      if (DMPAppManager.sharedInstance().isDestroyingAllMiniPrograms() || requestedGeneration !== this._runtimeGeneration) {
        this.settleLaunchCompletion(launchConfig, false)
        return
      }
      DMPLogger.i(Tags.LAUNCH, 'startPackageLoader start')
      const closeInProgress = this._closeInProgress
      if (closeInProgress) {
        await closeInProgress
      }
      if (DMPAppManager.sharedInstance().isDestroyingAllMiniPrograms() || requestedGeneration !== this._runtimeGeneration) {
        this.settleLaunchCompletion(launchConfig, false)
        return
      }
      if (DMPRemoteUpdateManager.sharedInstance().isPackageOperationInProgress(this.appConfig.appId)) {
        throw new Error('package operation in progress')
      }
      this.restoreRuntimeIfDestroyed()
      const generation = this._runtimeGeneration
      requestGeneration = generation
      if (this._engineStatus.currentStatus != EngineStatus.RUN &&
        this._engineStatus.currentStatus != EngineStatus.LOADING) { // 已经启动jsEngine
        this._engineStatus.setStatus(EngineStatus.LOADING)
        DMPContextUtils.init(context)
        DMPAppManager.sharedInstance().observeMemoryPressure(context)
        let fileManager: DMPFileManager = DMPFileManager.sharedInstance()
        fileManager.createLocalBundleDirectoryForApp(this.appConfig.appId)
        let installConfig =
          new DMPBundleInstallConfig(DMPContextUtils.getUIAbilityContext(), this.appConfig.appId, this.appIndex);
        installConfig.launchAppType = this.appConfig.launchAppType;

        const failLaunch = (code: number, errMsg: string, phase: string): void => {
          if (generation !== this._runtimeGeneration) {
            return
          }
          DMPLogger.e(Tags.LAUNCH, `startPackageLoader failed code=${code} errMsg=${errMsg}`)
          DMPRuntimeDiagnostics.launch('launch-failed', this.appConfig.appId, launchConfig?.appEntryPath,
            undefined, undefined, phase)
          this.stopFailedLaunch(launchConfig)
        }

        let waitLaunchBundleReady = async (config: DMPBundleLoadInfo) => {
          let phase = 'app-config'
          try {
            if (generation !== this._runtimeGeneration) {
              return
            }
            DMPLogger.i(Tags.LAUNCH,
              "launchBundleReady: launchType: " + DMPLaunchType[installConfig.launchAppType]);
            await this._bundleManager.loadConfigFile()
            if (generation !== this._runtimeGeneration) {
              return
            }
            DMPRuntimeDiagnostics.launch('config-loaded', this.appConfig.appId, launchConfig?.appEntryPath)
            phase = 'service-runtime'
            this._service.updateWorkerAppData();
            await this.startEngineService()
            if (generation !== this._runtimeGeneration) {
              return
            }
            await this.startMainService()
            if (generation !== this._runtimeGeneration) {
              return
            }
            this.startRemoteUpdateCheck()

            this._engineStatus.setStatus(EngineStatus.RUN)
          } catch (error) {
            failLaunch(-1, (error as Error).message, phase)
          }
        };

        const loadComplete = (config: DMPBundleLoadInfo) => {

        }
        const loadError = (code: number, errMsg: string) => failLaunch(code, errMsg, 'app-package')
        //安装小程序包
        await this._bundleManager.install(installConfig, waitLaunchBundleReady, loadComplete, loadError)
      }
    } catch (error) {
      if (requestGeneration !== this._runtimeGeneration) return
      DMPRuntimeDiagnostics.launch('launch-failed', this.appConfig.appId, launchConfig?.appEntryPath,
        undefined, undefined, 'app-package')
      this.stopFailedLaunch(launchConfig)
      DMPLogger.e(Tags.LAUNCH, `startPackageLoader failed: ${(error as Error).message}`)
    }
  }

  private stopFailedLaunch(config?: DMPLaunchConfig): void {
    this._lastLaunchFailed = true
    // STOP settles registered callers synchronously. A callback may already
    // have reused the same config for a retry by the time setStatus returns.
    const waiting = config && this._pendingLaunchConfigs?.has(config)
    this._engineStatus.setStatus(EngineStatus.STOP)
    if (!waiting) this.settleLaunchCompletion(config, false)
  }

  //启动页面
  launch(launchConfig: DMPLaunchConfig) {
    if (this.embeddedHost?.disposed || DMPAppManager.sharedInstance().isDestroyingAllMiniPrograms()) {
      this.settleLaunchCompletion(launchConfig, false)
      return
    }
    if (this._restarting || this._runtimeLifecycle.shouldDeferLaunch()) {
      this._deferredLaunchConfigs.push(launchConfig)
      return
    }
    try {
      this.restoreRuntimeIfDestroyed()
    } catch (error) {
      DMPLogger.e(Tags.LAUNCH, `launch failed: ${(error as Error).message}`)
      this.settleLaunchCompletion(launchConfig, false)
      return
    }
    this.launchWhenRuntimeReady(launchConfig)
  }

  private launchWhenRuntimeReady(launchConfig: DMPLaunchConfig) {
    if (this._lastLaunchFailed) {
      this.settleLaunchCompletion(launchConfig, false)
      return
    }
    if (this._pendingLaunchConfigs) {
      this._pendingLaunchConfigs.add(launchConfig)
      return
    }
    const engine = this._engineStatus
    if (engine.currentStatus === EngineStatus.RUN &&
      (this.navigatorManager.isRetainedInBackground || !this.navigatorManager.isEmpty())) {
      DMPAppManager.sharedInstance().resumeRetainedApp(this, launchConfig)
      return
    }

    // RUN only means the engine is ready. Subpackage loading and the first
    // native push can still fail, so keep later entries waiting for the route.
    const pending = new Set<DMPLaunchConfig>([launchConfig])
    this._pendingLaunchConfigs = pending
    const listener = (status: EngineStatus): void => {
      if (status === EngineStatus.STOP || this._restarting || this._runtimeLifecycle.isClosing) {
        this.settleLaunchCompletion(launchConfig, false)
      } else if (status === EngineStatus.RUN) {
        try {
          this.launchInner(launchConfig)
        } catch (error) {
          DMPLogger.e(Tags.LAUNCH, `launch failed: ${(error as Error).message}`)
          this.settleLaunchCompletion(launchConfig, false)
        }
      }
    }
    const completion = launchConfig.completion
    launchConfig.completion = (success: boolean): void => {
      engine.removeStatusListener(listener)
      this._pendingLaunchConfigs = undefined
      pending.delete(launchConfig)
      // A rejected push may already have preloaded a page. It cannot be
      // resumed by a retry as if it were a retained, visible page.
      if (!success && engine.currentStatus === EngineStatus.RUN && this.getLaunchConfig() === launchConfig) {
        this.navigatorManager.closeAllNavigators(DMPPageStateTeardown.Exit, false)
      }
      this.invokeLaunchCompletion(completion, success)
      this.finishWaitingLaunches(pending, launchConfig, engine, success)
    }
    engine.addStatusListener(listener)
    if (engine.currentStatus === EngineStatus.RUN) listener(EngineStatus.RUN)
  }

  private finishWaitingLaunches(pending: Set<DMPLaunchConfig>, first: DMPLaunchConfig,
    engine: StatusMonitor<EngineStatus>, success: boolean): void {
    let previous = first
    for (const config of pending) {
      if (!success || engine !== this._engineStatus || this._restarting || this._runtimeLifecycle.isClosing) {
        this.settleLaunchCompletion(config, false)
        continue
      }
      // Identical clicks share one outcome. Different host links still have
      // to update App.onShow and getEnterOptionsSync on the accepted page.
      try {
        if (this.sameLaunchEntry(previous, config)) {
          this.settleLaunchCompletion(config, true)
        } else {
          DMPAppManager.sharedInstance().resumeRetainedApp(this, config)
          previous = config
        }
      } catch (error) {
        DMPLogger.e(Tags.LAUNCH, `resume launch failed: ${(error as Error).message}`)
        this.settleLaunchCompletion(config, false)
      }
    }
  }

  private sameLaunchEntry(current: DMPLaunchConfig, next: DMPLaunchConfig): boolean {
    return (!next.appEntryPath || next.appEntryPath.replace(/^\/+/, '') === current.appEntryPath?.replace(/^\/+/, ''))
      && (next.scene ?? DMPScene.fromMainEntry) === (current.scene ?? DMPScene.fromMainEntry)
      && next.query?.toStr() === current.query?.toStr()
      && next.referrerInfo?.toStr() === current.referrerInfo?.toStr()
  }

  private settleLaunchCompletion(launchConfig: DMPLaunchConfig | undefined, success: boolean): void {
    if (!launchConfig) return
    const completion = launchConfig.completion
    launchConfig.completion = undefined
    this.invokeLaunchCompletion(completion, success)
  }

  private invokeLaunchCompletion(completion: ((success: boolean) => void) | undefined, success: boolean): void {
    try {
      completion?.(success)
    } catch (error) {
      DMPLogger.e(Tags.LAUNCH, `launch completion failed: ${(error as Error).message}`)
    }
  }

  public closeDimina(afterPagesClosed?: () => Promise<void>): Promise<void> {
    const host = this.embeddedHost
    if (host && !host.disposed && host.rootIndex === this.appIndex && host.presentations.size() > 1) {
      return DMPAppManager.sharedInstance().closeEmbeddedHost(host, afterPagesClosed)
    }
    if (this._runtimeLifecycle.isDestroyed) {
      this.destroyApp()
      return Promise.resolve()
    }
    if (!this._runtimeLifecycle.beginClose()) {
      return this._closeInProgress ?? Promise.resolve()
    }

    const closeOperation = this.performClose(afterPagesClosed)
    this._closeInProgress = closeOperation.then((): void => {
      this._closeInProgress = undefined
    }, (error: Error): void => {
      this._runtimeLifecycle.cancelClose()
      this._closeInProgress = undefined
      this.failDeferredLaunches()
      throw error
    })
    return this._closeInProgress
  }

  /** 隐藏界面，保留当前页面和运行时，再次打开时恢复。 */
  public hideMiniProgram(): Promise<void> {
    return DMPAppManager.sharedInstance().hideMiniProgram(this)
  }

  /** 销毁当前实例，通过 AppManager 恢复仍在运行的来源小程序。 */
  public closeMiniProgram(): Promise<void> {
    return DMPAppManager.sharedInstance().exitMiniProgram(this, async (): Promise<void> => {})
  }

  private async performClose(afterPagesClosed?: () => Promise<void>) {
    this.notifyMiniProgramHide()
    // 退出对齐微信的「小程序切入后台」：只派发 App.onHide，页面不收 onUnload。
    this.navigatorManager.closeAllNavigators(DMPPageStateTeardown.Exit, true)
    if (afterPagesClosed) {
      // The callback uses the old service runtime, so it must run after page unload is queued
      // but before destroyEngine terminates that Worker.
      await afterPagesClosed()
    }
    await this._service.flush()
    this.destroyEngine()
    this.destroyApp()
    DMPLogger.i(Tags.LAUNCH, 'Doing something in closeApp')
  }

  public hiApp() {
    DMPLogger.i(Tags.LAUNCH, 'Doing something in closeApp')
  }

  private setLocationForeground(foreground: boolean): void {
    const manager = this._appModuleManagerLifecycle?.manager as DMPAppModuleManager | undefined
    manager?.setLocationForeground(foreground)
  }

  /** Hide only this mini program; unlike DMPAppLifecycle this never broadcasts to every pooled app. */
  public notifyMiniProgramHide() {
    DMPAppManager.sharedInstance().retentionVisibility(this, false)
    this.setLocationForeground(false)
    if (!this._visibilityLedger.request(false)) {
      return
    }
    this.dispatchAppHide()
  }

  /**
   * 运行时整体销毁前把终态 App.onHide 交给旧 Worker。容器留在原地，所以这不是一次容器
   * 隐藏：销毁窗口期内到达的真实前后台变化仍记在账本上，由新运行时就绪时结算。
   */
  private notifyRuntimeTeardownHide() {
    this.setLocationForeground(false)
    if (!this._visibilityLedger.requestRuntimeTeardownHide()) {
      return
    }
    this.dispatchAppHide()
  }

  private dispatchAppHide() {
    this.publishKeyboardHeight(0)
    const bridgeId = this.currentWebViewId
    if (bridgeId > 0) {
      this.navigatorManager.dispatchPageHide(bridgeId)
    }
    DMPChannelProxyNext.ContainerToService(new DMPMap({
      type: 'appHide',
      body: { bridgeId }
    }), this.appIndex)
  }

  /** Reveal only this mini program and update App.onShow/GetEnterOptionsSync data. */
  public notifyMiniProgramShow(scene: DMPScene, referrerInfo?: DMPMap) {
    DMPAppManager.sharedInstance().retentionVisibility(this, true)
    this.setLocationForeground(true)
    const wasVisible = this._visibilityLedger.isVisible
    if (!this._visibilityLedger.request(true, this._hostEntryPending)) {
      return
    }
    if (this._pendingShowScene !== undefined) {
      const pendingScene = this._pendingShowScene
      const pendingReferrer = this._pendingShowReferrer
      this._pendingShowScene = undefined
      this._pendingShowReferrer = undefined
      this.dispatchAppShow(pendingScene, pendingReferrer, !wasVisible)
      return
    }
    this.dispatchAppShow(scene, referrerInfo, !wasVisible)
  }

  /**
   * 宿主在后台时把这个小程序恢复成展示中的那一个。
   *
   * 这不是一次可见性变化——容器整体不可见，opener 也就没有显示——所以账本不动，只记下这次
   * 恢复该带的 scene/referrerInfo。真正的 App.onShow 由宿主回到前台时派发，届时这份
   * enter options 会覆盖调用方的默认值，把 1038 和 referrerInfo 带到正确的那条 show 上。
   */
  public stashMiniProgramShow(scene: DMPScene, referrerInfo?: DMPMap) {
    this._pendingShowScene = scene
    this._pendingShowReferrer = referrerInfo
  }

  public prepareHostEntry(config: DMPLaunchConfig): void {
    const record = this.navigatorManager.getActivePageRecord()
    const path = config.appEntryPath?.trim()
    const parsed = path ? DMPMiniProgramPathParser.parse(path) : undefined
    this._hostEntryOptions = new DMPMap({
      path: parsed?.pagePath ?? record?.pagePath ?? '',
      pagePath: parsed?.pagePath ?? record?.pagePath ?? '',
      query: config.query ?? (parsed ? parsed.query : record?.params?.get('query')) ?? new DMPMap(),
      scene: config.scene ?? DMPScene.fromMainEntry,
      referrerInfo: config.referrerInfo ?? new DMPMap()
    })
    this._hostEntryPending = true
    this._pendingShowScene = undefined
    this._pendingShowReferrer = undefined
  }

  public clearHostEntryOptions(): void {
    this._hostEntryOptions = undefined
    this._hostEntryPending = false
  }

  private dispatchAppShow(scene: DMPScene, referrerInfo?: DMPMap, showPage: boolean = true) {
    const record = this.navigatorManager.getActivePageRecord()
    const bridgeId = record?.webViewId ?? -1
    const body = new DMPMap({
      bridgeId,
      scene,
      path: record?.pagePath ?? '',
      pagePath: record?.pagePath ?? '',
      query: record?.params?.get('query') ?? new DMPMap()
    })
    if (referrerInfo) {
      body.set('referrerInfo', referrerInfo)
    }
    const entry = this._hostEntryOptions
    if (entry) {
      for (const key of ['path', 'pagePath', 'query', 'scene', 'referrerInfo']) {
        body.set(key, entry.get(key))
      }
    }
    this.clearHostEntryOptions()
    DMPChannelProxyNext.ContainerToService(new DMPMap({
      type: 'appShow',
      body
    }), this.appIndex)
    if (showPage && bridgeId > 0) {
      this.navigatorManager.dispatchPageShow(bridgeId)
    }
  }

  public showStack(stackId: number) {
    const msg: DMPMap = new DMPMap({
      type: 'stackShow',
      body: {
        stackId
      }
    })
    DMPChannelProxyNext.ContainerToService(msg, this.appIndex)
  }

  public hideStack(stackId: number) {
    const msg: DMPMap = new DMPMap({
      type: 'stackHide',
      body: {
        stackId
      }
    })
    DMPChannelProxyNext.ContainerToService(msg, this.appIndex)
  }

  /**
   * 注册宿主第三方扩展模块，使小程序可通过 wx.extBridge / wx.extOnBridge / wx.extOffBridge 调用。
   *
   * @param moduleName  宿主模块名，须与 JS 侧传入的 module 参数一致
   * @param handler     模块处理函数，参见 DMPExtModuleHandler
   */
  registerExtModule(moduleName: string, handler: DMPExtModuleHandler): void {
    this._appModuleManagerLifecycle.registerExtModule(moduleName, handler);
  }

  destroyEngine() {
    if (this._runtimeLifecycle.isDestroyed) {
      return
    }
    // Invalidate bundle/bootstrap callbacks and delayed cache work before disposing their owners.
    this._runtimeGeneration++
    CanvasExportJobRegistry.activate(this.appConfig.appId, this.canvasExportOwner)
    this._runtimeLifecycle.markDestroyed()
    if (this.embeddedHost) this._webViewCachePool.dispose()
    // 销毁前取消所有 extOnBridge 订阅，防止内存泄漏
    this._appModuleManagerLifecycle.disposeCurrent();
    // 先于 service 销毁：静默清理该 appId 全部 WebSocket 连接/监听/定时器，杜绝事件竞入将死引擎
    DMPWebSocketManager.sharedInstance().disposeOwner(this.appConfig.appId);
    this._service.destroy()
    this.engineStatus.setStatus(EngineStatus.STOP)
  }

  destroyApp() {
    CanvasExportJobRegistry.deactivate(this.appConfig.appId, this.canvasExportOwner)
    DMPAppManager.sharedInstance().exitApp(this.appConfig.appId, this.appIndex)
  }

  invokeUpdateResult() {
    const callbacks = this.onUpdateResults.splice(0)
    callbacks.forEach((callback) => callback())
  }

  onUpdateManagerCall(method: string, arg: DMPMap) {
    arg.set('bridgeId', this.currentWebViewId)
    const msg: DMPMap = new DMPMap({
      type: method,
      body: arg
    })

    if (this._container.isResourceLoaded(this.currentWebViewId)) {
      DMPChannelProxyNext.ContainerToService(msg, this.appIndex)
    } else {
      this.onUpdateResults.push(() => {
        DMPChannelProxyNext.ContainerToService(msg, this.appIndex)
      })
    }
  }

  private startRemoteUpdateCheck() {
    const updateManager = DMPRemoteUpdateManager.sharedInstance()
    const operationToken = updateManager.operationToken(this.appConfig.appId)
    updateManager.checkForUpdate(this, operationToken)
      .catch((error: Error) => {
        DMPLogger.e(Tags.LOAD_REMOTE_BUNDLE, `远程更新检查失败: ${error.message}`)
        this.notifyUpdateManagerStatus('noupdate')
      })
  }

  public notifyUpdateManagerStatus(event: string) {
    const msg: DMPMap = new DMPMap({
      type: 'onUpdateStatusChange',
      body: {
        event,
      }
    })
    this._service.postMessage(msg)
  }

  public getWindowBottomSafeArea(): number {
    if (this.embeddedHost) return 0
    if (this._bottomSafeHeight >= 0) {
      return this._bottomSafeHeight
    }
    if (!this.getLaunchConfig()?.bottomSafeArea) {
      this._bottomSafeHeight = 0
      return this._bottomSafeHeight
    }
    this._bottomSafeHeight = DMPWindowUtil.getBottomSafeArea(DMPApp.getWindowStage())
    return this._bottomSafeHeight
  }

  getLaunchConfig(): DMPLaunchConfig | undefined {
    return this.navigatorManager.getCurNavigator()?.getLaunchConfig()
  }

  notifyDomReady(webViewId?: number) {
    let navigatorDelegate = this._navigatorManager.findNavigatorByWebViewId(webViewId)
    if (navigatorDelegate) {
      const launchConfig = navigatorDelegate.getLaunchConfig()
      if (launchConfig?.firstDomReadyListener != null) {
        launchConfig?.firstDomReadyListener()
        launchConfig.firstDomReadyListener = undefined
      }
    }
    if (webViewId) {
      if (this.embeddedHost) this.container.embeddedDomReady(webViewId)
      this._navigatorManager.getPageRecordById(webViewId)?.domReadyListeners.forEach((func, i, arr) => {
        func()
      });
    }
  }

  private async startEngineService() {
    const generation = this._runtimeGeneration
    DMPLogger.d(Tags.LAUNCH, "startEngineService start");
    // Inject custom API namespaces before loading service.js
    const namespaces = DMPApp._apiNamespaces
    if (namespaces.length > 0) {
      const json = JSON.stringify(namespaces)
      this._service.executeScript(`globalThis.__diminaApiNamespaces = ${json}`)
    }
    // 注入已注册的 API 名字，使 service 层的 wx 对象能枚举到它们
    const registeredApis = this.appModuleManager.getAllRegisteredApiNames()
    if (registeredApis.length > 0) {
      const apisJson = JSON.stringify(registeredApis)
      this._service.executeScript(`globalThis.__diminaRegisteredApis = ${apisJson}`)
    }
    const serviceJsPath = await this._bundleManager.requestServiceJsUri();
    if (generation !== this._runtimeGeneration) return
    await this._service.loadFileUri(serviceJsPath, DMPJavaScriptSourceURL.SDK_SERVICE);
    if (generation !== this._runtimeGeneration) return
    DMPLogger.i(Tags.LAUNCH, "startEngineService end");
    DMPLogger.d(Tags.LAUNCH, "webViewCachePool init start");
    this._webViewCachePool.init();
    DMPLogger.i(Tags.LAUNCH, "webViewCachePool init end");
  }

  private async startMainService() {
    DMPLogger.d(Tags.LAUNCH, "startMainService start");
    const logicJsPath = await this._bundleManager.requestLogicJsUri();
    await this._service.loadFileUri(
      logicJsPath,
      DMPJavaScriptSourceURL.appLogic(this.appConfig.appId, 'main')
    );
    DMPLogger.i(Tags.LAUNCH, "startMainService end");
  }

  /**
   * service 侧已经把 logic.js 求值完：loader.loadResource 里先 modRequire('app')（同步跑完
   * App() → runtime.createApp() → App.onLaunch/onShow），再回报 serviceResourceLoaded。
   * 这是唯一能保证 App 实例已存在的信号，窗口期欠下的那次 appHide 在这里补发。
   *
   * startMainService 返回得更早：loadFileUri 只是把 logic.js 投给 Worker，不等求值，
   * 在那里补发会把 appHide 排在 App 实例创建之前，被 runtime.appHide() 的 this.app 判空丢掉。
   */
  public notifyServiceReady() {
    if (this._visibilityLedger.markServiceReady()) {
      this.dispatchAppHide()
    } else if (this._hostEntryPending && this._visibilityLedger.isVisible) {
      this.notifyMiniProgramShow(DMPScene.fromMainEntry)
    }
  }

  private launchInner(launchConfig: DMPLaunchConfig) {
    DMPLogger.i(Tags.LAUNCH, "launchInner start");
    const appModuleConfig = this.bundleManager.getJsAppModuleConfig()
    if (appModuleConfig.runtimeType === 'game') {
      launchConfig.appEntryPath = appModuleConfig.entryPagePath || 'game'
    }
    if (!launchConfig.appEntryPath) {
      launchConfig.appEntryPath = this.bundleManager.getBundleInfo().currentJsAppBundleConfig?.path;
    }
    if (!launchConfig.appEntryPath) {
      launchConfig.appEntryPath = appModuleConfig.entryPagePath
    }
    // 启动页路径统一去除前导斜杠：宿主 launchConfig / bundle config 的写法不受控，
    // 而 app-config 的 modules / tabBar key 均无前导斜杠。页面内路由都经
    // DataTransformer.parse 归一化，启动链路绕过它，故在此单点补闸，
    // 否则页面配置查找与首页/tabBar 判定会因写法发散
    launchConfig.appEntryPath = launchConfig.appEntryPath?.replace(/^\/+/, '') ?? ''
    if (launchConfig.popListener) {
      this.navigatorManager.registerPopListener(launchConfig.popListener)
    }
    this.navigatorManager.pushNavigator(new DMPNavigatorDelegate(this, launchConfig)).launch()
    DMPLogger.i(Tags.LAUNCH, "launchInner end");
  }
}
