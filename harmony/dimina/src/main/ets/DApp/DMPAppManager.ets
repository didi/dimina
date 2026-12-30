import { DMPCapsuleAppearance } from '../Utils/DMPCapsuleAppearance'

import { common } from '@kit.AbilityKit'
import { systemDateTime } from '@kit.BasicServicesKit'
import { DMPAppConfig } from './config/DMPAppConfig'
import { DMPApp } from './DMPApp'
import { DMPEmbeddedHost } from '../Container/DMPEmbeddedHost'
import { DMPLogger } from '../EventTrack/DMPLogger'
import { Tags } from '../EventTrack/Tags'
import { DMPContextUtils } from '../Utils/DMPContextUtils'
import { DMPRawFileUtils } from '../Utils/DMPRawFileUtils'
import { DMPMap } from '../Utils/DMPMap'
import { DMPLaunchConfig, DMPOpenType, DMPScene } from './config/DMPLaunchConfig'
import {
  DMPMiniProgramPathParser,
  DMPMiniProgramPresentationStack
} from './DMPMiniProgramPresentationStack'
import { DMPRemoteUpdateManager, DMPMiniProgramVersionInfo } from '../Bundle/DMPRemoteUpdateManager'
import { DMPMMKVManager } from '../Bundle/Util/DMPMMKVManager'
import { DMPPreference } from '../Utils/DMPPreference'
import { DMPRuntimeDiagnostics } from '../EventTrack/DMPRuntimeDiagnostics'

export type DMPMiniProgramBeforeDestructiveAction = () => Promise<void>

enum DMPEmbeddedBackAction {
  Root,
  Page,
  Preview,
  Prompt,
  Keyboard
}

class DMPResolvedMiniProgramConfig {
  appConfig: DMPAppConfig
  entryPath: string

  constructor(appConfig: DMPAppConfig, entryPath: string) {
    this.appConfig = appConfig
    this.entryPath = entryPath
  }
}

export class DMPRetentionPolicy {
  maxBackgroundApps: number
  backgroundTimeoutMs: number

  constructor(maxBackgroundApps: number = 3, backgroundTimeoutMs: number = 300000) {
    if (!Number.isSafeInteger(maxBackgroundApps) || maxBackgroundApps < 0 ||
      !Number.isSafeInteger(backgroundTimeoutMs) || backgroundTimeoutMs < 0) {
      throw new Error('Retention limits must be non-negative safe integers')
    }
    this.maxBackgroundApps = maxBackgroundApps
    this.backgroundTimeoutMs = backgroundTimeoutMs
  }
}

export class DMPAppManager {
  public setDiagnosticsEnabled(enabled: boolean, host?: string, sdk?: string, jssdk?: string, compiler?: string): void {
    DMPRuntimeDiagnostics.configure(enabled, host, sdk, jssdk, compiler)
    const generation = DMPRuntimeDiagnostics.captureGeneration
    this.appPools.forEach((app: DMPApp): void => app.service.updateDiagnosticsCapture(generation))
  }

  public getDiagnosticsJSON(): string | undefined {
    return DMPRuntimeDiagnostics.json()
  }

  private static instance: DMPAppManager
  appPools = new Map<number, DMPApp>();
  private appIndex = 0;
  private miniProgramPresentations = new DMPMiniProgramPresentationStack()
  // Package operations and global teardown still exclude every stack. Navigation
  // only serializes callers sharing a single presentation.
  private miniProgramOperationInProgress = false
  private busyPresentations = new Set<DMPMiniProgramPresentationStack>()
  private get hasActiveOperation(): boolean {
    return this.miniProgramOperationInProgress || this.busyPresentations.size > 0
  }
  // 宿主自己的前后台状态，由 DMPAppLifecycle 的 windowStage 事件维护。跨小程序恢复 opener
  // 时要看它，而不是看「谁在展示」——后者在宿主后台里同样会变。
  private hostVisible = true
  private destroyingAllMiniPrograms = false

  isDestroyingAllMiniPrograms(): boolean { return this.destroyingAllMiniPrograms }

  private takePresentation(stack: DMPMiniProgramPresentationStack, ordered: DMPApp[]): void {
    while (stack.top()) {
      const top = stack.top()!
      const app = this.appPools.get(top.appIndex)
      if (app) ordered.push(app)
      stack.pop(top.appIndex)
    }
  }

  // A single host may own an opener, one or more guests and retained apps.
  // Removing its view cannot depend on the lifetime of a different stack.
  closeEmbeddedHost(host: DMPEmbeddedHost, beforeClose?: DMPMiniProgramBeforeDestructiveAction): Promise<void> {
    if (host.closing) return host.closing
    host.disposed = true
    const ordered: DMPApp[] = []
    this.takePresentation(host.presentations, ordered)
    this.appPools.forEach((app: DMPApp): void => {
      if (app.embeddedHost === host && !ordered.includes(app)) ordered.push(app)
    })
    host.closing = this.closeApps(ordered, host.rootIndex, beforeClose).then((): void => {
      const notify = host.onClose
      host.onClose = undefined
      host.onRootBack = undefined
      notify?.()
    })
    return host.closing
  }

  private async closeApps(ordered: DMPApp[], rootIndex?: number,
    beforeClose?: DMPMiniProgramBeforeDestructiveAction): Promise<void> {
    let failure: Error | undefined
    for (const app of ordered) {
      try {
        await app.closeDimina(app.appIndex === rootIndex ? beforeClose : undefined)
      } catch (error) {
        // Still attempt every owner; report incomplete cleanup to the host.
        failure = failure ?? error as Error
      }
    }
    if (failure) throw failure
  }

  /** Destroy all live/retained instances. Packages and persistent user data are retained. */
  async destroyAllMiniPrograms(): Promise<void> {
    if (this.hasActiveOperation) {
      throw new Error('destroyAllMiniPrograms:fail another mini program operation is in progress')
    }
    this.miniProgramOperationInProgress = true
    this.destroyingAllMiniPrograms = true
    const apps = Array.from(this.appPools.values())
    // Follow actual presentation order, which need not match instance creation order.
    const ordered: DMPApp[] = []
    this.takePresentation(this.miniProgramPresentations, ordered)
    apps.forEach((app: DMPApp): void => {
      if (app.embeddedHost) this.takePresentation(app.embeddedHost.presentations, ordered)
    })
    apps.forEach((app: DMPApp): void => { if (!ordered.includes(app)) ordered.push(app) })
    this.retentionRevision++
    if (this.retentionTimer !== -1) clearTimeout(this.retentionTimer)
    this.retentionTimer = -1
    this.retainedSince.clear()
    this.retentionPressure = false
    try {
      await this.closeApps(ordered)
    } finally {
      this.destroyingAllMiniPrograms = false
      this.miniProgramOperationInProgress = false
      this.scheduleRetention()
    }
  }
  private memoryObserver: number = -1

  observeMemoryPressure(context: common.UIAbilityContext): void {
    if (this.memoryObserver !== -1) return
    this.memoryObserver = context.getApplicationContext().on('environment', {
      onConfigurationUpdated: (): void => {},
      onMemoryLevel: (): void => this.notifyMemoryPressure()
    })
  }

  private retentionPolicy = new DMPRetentionPolicy()
  private retainedSince = new Map<number, number>()
  private retentionTimer: number = -1
  private retentionQueued: boolean = false
  private retentionRevision: number = 0
  private retentionPressure: boolean = false

  configureRetention(policy: DMPRetentionPolicy): void {
    this.retentionPolicy = new DMPRetentionPolicy(policy.maxBackgroundApps, policy.backgroundTimeoutMs)
    this.scheduleRetention()
  }

  /** Forward UIAbility.onMemoryLevel here; all evictable background instances are released. */
  notifyMemoryPressure(): void {
    this.retentionPressure = true
    this.scheduleRetention()
  }

  retentionVisibility(app: DMPApp, visible: boolean): void {
    if (visible) {
      if (!this.retainedSince.delete(app.appIndex)) return
    } else {
      if (this.retainedSince.has(app.appIndex)) return
      this.retainedSince.set(app.appIndex, systemDateTime.getUptime(systemDateTime.TimeType.STARTUP, false))
    }
    this.scheduleRetention()
  }

  private scheduleRetention(): void {
    this.retentionRevision++
    if (this.retentionTimer !== -1) clearTimeout(this.retentionTimer)
    this.retentionTimer = -1
    if (this.retentionQueued) return
    this.retentionQueued = true
    Promise.resolve().then(async (): Promise<void> => {
      this.retentionQueued = false
      await this.collectRetainedApps()
    }).catch((error: Error): void => {
      DMPLogger.e(Tags.LAUNCH, `retention: ${error.message}`)
    })
  }

  async collectRetainedApps(): Promise<void> {
    if (this.retentionTimer !== -1) clearTimeout(this.retentionTimer)
    this.retentionTimer = -1
    if (this.hasActiveOperation) return
    const revision = this.retentionRevision
    const candidates: number[] = []
    this.retainedSince.forEach((_since: number, index: number): void => {
      const app = this.appPools.get(index)
      if (!app) this.retainedSince.delete(index)
      else if (app.navigatorManager.isRetainedInBackground) candidates.push(index)
    })
    candidates.sort((a: number, b: number): number =>
      (this.retainedSince.get(a)! - this.retainedSince.get(b)!) || a - b)
    const now = systemDateTime.getUptime(systemDateTime.TimeType.STARTUP, false)
    const timeout = this.retentionPolicy.backgroundTimeoutMs
    const pressure = this.retentionPressure
    this.retentionPressure = false
    let remaining = candidates.length
    const failed = new Set<number>()
    this.miniProgramOperationInProgress = true
    try {
      for (const index of candidates) {
        const since = this.retainedSince.get(index)
        const app = this.appPools.get(index)
        if (since === undefined || !app?.navigatorManager.isRetainedInBackground) continue
        if (pressure || remaining > this.retentionPolicy.maxBackgroundApps ||
          (timeout > 0 && now - since >= timeout)) {
          try {
            await app.closeDimina()
            this.retainedSince.delete(index)
            remaining--
          } catch (error) {
            // Keep the lease for a later host/config/pressure retry, and keep reclaiming
            // other apps. Do not spin an immediate timer against a failed expired lease.
            failed.add(index)
            DMPLogger.e(Tags.LAUNCH, `retention close failed: ${(error as Error).message}`)
          }
        }
      }
    } finally {
      this.miniProgramOperationInProgress = false
    }
    if (revision !== this.retentionRevision) {
      this.scheduleRetention()
      return
    }
    const next = candidates.find((index: number): boolean => this.retainedSince.has(index) && !failed.has(index))
    if (next !== undefined && timeout > 0) {
      this.retentionTimer = setTimeout((): void => this.scheduleRetention(),
        Math.min(2147483647, Math.max(1, this.retainedSince.get(next)! + timeout - now)))
    }
  }


  public static sharedInstance(): DMPAppManager {
    if (!DMPAppManager.instance) {
      DMPAppManager.instance = new DMPAppManager()
    }
    return DMPAppManager.instance
  }


  getApp(appIndex: number): DMPApp | undefined {
    return this.appPools.get(appIndex);
  }

  private presentations(app: DMPApp): DMPMiniProgramPresentationStack {
    return app.embeddedHost?.presentations ?? this.miniProgramPresentations
  }

  getPresentedApps(): DMPApp[] {
    return Array.from(this.appPools.values()).filter((app: DMPApp): boolean =>
      this.getPresentedApp(app.embeddedHost) === app)
  }

  getPresentedApp(host?: DMPEmbeddedHost): DMPApp | undefined {
    if (host?.disposed) return undefined
    const top = (host?.presentations ?? this.miniProgramPresentations).top()
    return top ? this.appPools.get(top.appIndex) : undefined
  }

  private embeddedBackAction(app: DMPApp): DMPEmbeddedBackAction {
    // A native preview sits above its own page and any prompts on that page.
    if (app.router.hasPreview(app.appIndex)) return DMPEmbeddedBackAction.Preview
    const page = app.navigatorManager.getActivePageRecord()
    if (page?.embeddedKeyboardVisible) return DMPEmbeddedBackAction.Keyboard
    if (page?.embeddedSheet || page?.embeddedModal || page?.embeddedLocation) return DMPEmbeddedBackAction.Prompt
    if (app.embeddedHost?.rootIndex !== app.appIndex || (app.navigatorManager.getCurNavigator()?.getPageCount() ?? 0) > 1) {
      return DMPEmbeddedBackAction.Page
    }
    return DMPEmbeddedBackAction.Root
  }

  // ArkUI may send Back to the last nested Navigation on the page. Pick one
  // visible destination before taking any action. Ties stay with the receiver.
  dispatchEmbeddedBack(source?: DMPApp): boolean {
    const host = source?.embeddedHost
    if (!source || !host) return false
    if (!source.isVisible || !host.visibleInHost || this.getPresentedApp(host) !== source) return true
    let target = source
    let action = this.embeddedBackAction(source)
    for (const app of this.getPresentedApps()) {
      const other = app.embeddedHost
      if (!other || other === host || !other.visibleInHost || !app.isVisible || !host.sharesBackScope(other)) continue
      const candidate = this.embeddedBackAction(app)
      if (candidate > action) {
        target = app
        action = candidate
      }
    }
    const owner = target.embeddedHost!
    if (target.container.isNavigating || this.busyPresentations.has(owner.presentations)) return true
    if (action === DMPEmbeddedBackAction.Keyboard) {
      target.render.getController(target.currentWebViewId)?.hideFocusedKeyboard()
    } else if (action === DMPEmbeddedBackAction.Prompt) {
      target.navigatorManager.getActivePageRecord()?.consumeEmbeddedBack()
    } else if (action === DMPEmbeddedBackAction.Preview) {
      target.router.pop()
    } else if (action === DMPEmbeddedBackAction.Root && owner.onRootBack) {
      owner.onRootBack()
    } else {
      const nav = target.navigatorManager.getCurNavigator()
      if (!nav || !nav.getPageCount()) return true
      const back = nav.getPageCount() > 1 ? nav.pop() : target.closeMiniProgram()
      back.catch((error: Error): void => DMPLogger.e(Tags.DMP_PAGE, error.message))
    }
    return true
  }

  newAppWithConfig(appConfig: DMPAppConfig, embeddedHost?: DMPEmbeddedHost): DMPApp {
    if (embeddedHost?.disposed) throw new Error('embedded host is closed')
    const existing = this.existApp(appConfig.appId)
    if (existing && (embeddedHost || existing.embeddedHost)) throw new Error('mini program is already running')
    this.appIndex++;
    const newApp = new DMPApp(appConfig, this.appIndex, embeddedHost)
    this.appPools.set(this.appIndex, newApp)
    this.presentations(newApp).ensureRoot(newApp.appIndex, newApp.appConfig.appId)
    return newApp
  }

  appWithConfig(appConfig: DMPAppConfig): DMPApp {
    DMPLogger.d(Tags.LAUNCH, "appWithConfig appId=" + appConfig.appId)
    let exitApp: DMPApp | null = this.existApp(appConfig.appId)
    if (exitApp != null) {
      DMPLogger.i(Tags.LAUNCH, "appWithConfig return exist DMPApp")
      if (exitApp.embeddedHost) throw new Error('mini program is already embedded')
      this.miniProgramPresentations.ensureRoot(exitApp.appIndex, exitApp.appConfig.appId)
      return exitApp
    }
    DMPLogger.i(Tags.LAUNCH, "appWithConfig create DMPApp")
    return this.newAppWithConfig(appConfig)
  }

  /**
   * Re-register a retained DMPApp shell after closeDimina removed its destroyed runtime.
   * Reusing the original appIndex is safe because indices are monotonic and cold re-entry already
   * rebuilds every app-indexed runtime resource. Never replace a different active instance.
   */
  restoreExitedApp(app: DMPApp): void {
    if (app.embeddedHost?.disposed) throw new Error('embedded host is closed')
    const appAtIndex = this.appPools.get(app.appIndex)
    if (appAtIndex === app) {
      return
    }
    if (appAtIndex) {
      throw new Error(`restoreExitedApp: appIndex ${app.appIndex} is already active`)
    }

    const appWithSameId = this.existApp(app.appConfig.appId)
    if (appWithSameId) {
      throw new Error(`restoreExitedApp: appId ${app.appConfig.appId} is already active`)
    }
    if (!this.presentations(app).ensureRoot(app.appIndex, app.appConfig.appId)) {
      throw new Error('restoreExitedApp: another mini program is currently presented')
    }
    this.appPools.set(app.appIndex, app)
  }

  existApp(appId: string): DMPApp | null {
    let result: DMPApp | null = null
    this.appPools.forEach((app) => {
      if (app.appConfig.appId === appId) {
        result = app
      }
    })
    return result
  }

  exitApp(appId: string, expectedAppIndex?: number) {
    let index: number | null = null
    if (expectedAppIndex !== undefined) {
      const expectedApp = this.appPools.get(expectedAppIndex)
      if (expectedApp?.appConfig.appId === appId) {
        index = expectedAppIndex
      }
    } else {
      this.appPools.forEach((app, key) => {
        if (app.appConfig.appId === appId) {
          index = key;
        }
      })
    }
    if (index !== null) {
      this.retainedSince.delete(index)
      const app = this.appPools.get(index)
      this.appPools.delete(index)
      if (app) {
        this.presentations(app).removeApp(index)
        app.embeddedHost?.appClosed(index)
      }
    }
  }

  // Required before querying/installing packages without launching a mini program.
  initialize(context: common.UIAbilityContext): void {
    DMPContextUtils.init(context)
  }

  // Configure before launching. A hidden capsule requires a host-provided exit action.
  public showCapsule: boolean = true

  // Capsule fill color, including alpha. Configure before launching mini programs.
  private capsuleAppearance: DMPCapsuleAppearance = new DMPCapsuleAppearance()

  public get capsuleBackgroundColor(): ResourceColor { return this.capsuleAppearance.backgroundColor(false) }
  public set capsuleBackgroundColor(color: ResourceColor) { this.capsuleAppearance.backgroundOverride = color }

  // Color for both capsule icons, including alpha. Configure before launching mini programs.
  public get capsuleIconColor(): ResourceColor { return this.capsuleAppearance.iconColor(false) }
  public set capsuleIconColor(color: ResourceColor) { this.capsuleAppearance.iconOverride = color }

  public resolveCapsuleBackgroundColor(whiteForeground: boolean): ResourceColor {
    return this.capsuleAppearance.backgroundColor(whiteForeground)
  }

  public resolveCapsuleIconColor(whiteForeground: boolean): ResourceColor {
    return this.capsuleAppearance.iconColor(whiteForeground)
  }

  public showLaunchLoading: boolean = true

  isExistsApp(appId: string): boolean {
    return this.getAppVersionInfo(appId) !== undefined
  }

  getAppVersionInfo(appId: string): DMPMiniProgramVersionInfo | undefined {
    return DMPRemoteUpdateManager.sharedInstance().getAppVersionInfo(appId.trim())
  }

  async installMiniProgram(appId: string, packagePath: string): Promise<DMPMiniProgramVersionInfo> {
    const normalizedAppId = appId.trim()
    if (this.hasActiveOperation) {
      throw new Error('another mini program operation is in progress')
    }
    const manager = DMPRemoteUpdateManager.sharedInstance()
    manager.beginUninstall(normalizedAppId)
    this.miniProgramOperationInProgress = true
    try {
      const app = this.existApp(normalizedAppId)
      const openerIndex = app === null ? undefined : this.presentations(app).openerAppIndex(app.appIndex)
      const opener = openerIndex === undefined ? undefined : this.appPools.get(openerIndex)
      if (app !== null) {
        await app.closeDimina()
        if (opener) {
          opener.notifyMiniProgramShow(DMPScene.fromMiniProgramBack, new DMPMap({ appId: normalizedAppId }))
        }
      }
      return await manager.installLocalPackage(normalizedAppId, packagePath)
    } finally {
      this.miniProgramOperationInProgress = false
      manager.endUninstall(normalizedAppId)
    }
  }

  /**
   * Stop a running mini program and remove its installed package. Persistent
   * Storage/FileSystem data is retained unless clearUserData is true.
   */
  async uninstallMiniProgram(appId: string, clearUserData: boolean = false): Promise<void> {
    const normalizedAppId = appId.trim()
    if (this.hasActiveOperation) {
      throw new Error('uninstallMiniProgram:fail another mini program operation is in progress')
    }

    const updateManager = DMPRemoteUpdateManager.sharedInstance()
    updateManager.beginUninstall(normalizedAppId)
    this.miniProgramOperationInProgress = true
    try {
      const app = this.existApp(normalizedAppId)
      const openerIndex = app === null
        ? undefined
        : this.presentations(app).openerAppIndex(app.appIndex)
      const opener = openerIndex === undefined ? undefined : this.appPools.get(openerIndex)
      if (app !== null) {
        await app.closeDimina()
        if (opener) {
          opener.notifyMiniProgramShow(DMPScene.fromMiniProgramBack, new DMPMap({
            appId: normalizedAppId
          }))
        }
      }

      if (clearUserData) {
        DMPMMKVManager.clearStorage(normalizedAppId)
      }
      await DMPPreference.getInstance().remove(`${normalizedAppId}_versionName`)
      await DMPPreference.getInstance().remove(`${normalizedAppId}_versionCode`)
      await updateManager.uninstallPackage(normalizedAppId, clearUserData)
    } finally {
      this.miniProgramOperationInProgress = false
      updateManager.endUninstall(normalizedAppId)
    }
  }

  async navigateToMiniProgram(sourceApp: DMPApp, targetAppId: string, path: string | undefined,
    extraData: DMPMap): Promise<void> {
    const apiName = 'navigateToMiniProgram'
    this.beginMiniProgramOperation(sourceApp, apiName)
    let targetApp: DMPApp | undefined
    let sourceHidden = false
    const sourceLaunchConfig = sourceApp.getLaunchConfig()
    try {
      if (targetAppId === sourceApp.appConfig.appId) {
        throw new Error(`${apiName}:fail can not navigate to the current mini program`)
      }
      if (this.existApp(targetAppId) !== null) {
        throw new Error(`${apiName}:fail target mini program is already running`)
      }
      const resolvedConfig = this.resolveRawMiniProgramConfig(targetAppId)
      const targetPath = DMPMiniProgramPathParser.parse(path && path.length > 0 ? path : resolvedConfig.entryPath)
      if (targetPath.pagePath.length === 0) {
        throw new Error(`${apiName}:fail invalid path`)
      }

      // A presentation frame owns one DMPApp instance. Reusing or duplicating an app would both
      // interleave page records and collide in native managers that are keyed by appId.
      targetApp = this.newAppWithConfig(resolvedConfig.appConfig, sourceApp.embeddedHost)
      if (!this.presentations(sourceApp).push(sourceApp.appIndex, targetApp.appIndex, targetAppId)) {
        throw new Error(`${apiName}:fail caller is not the presented mini program`)
      }

      sourceApp.notifyMiniProgramHide()
      sourceHidden = true

      const launchConfig = new DMPLaunchConfig()
      launchConfig.openType = DMPOpenType.NavigateTo
      launchConfig.appEntryPath = targetPath.pagePath
      launchConfig.query = targetPath.query
      launchConfig.scene = DMPScene.fromMiniProgram
      launchConfig.referrerInfo = new DMPMap({
        appId: sourceApp.appConfig.appId,
        extraData
      })

      const routeAccepted = new Promise<void>((resolve, reject) => {
        launchConfig.completion = (success: boolean) => {
          if (success) {
            resolve()
          } else {
            reject(new Error(`${apiName}:fail target mini program launch failed`))
          }
        }
      })
      await targetApp.startDimina(DMPContextUtils.getUIAbilityContext(), launchConfig)
      await routeAccepted
    } catch (error) {
      if (targetApp) {
        await targetApp.closeDimina()
      }
      if (sourceHidden) {
        this.resumeOpener(sourceApp, sourceLaunchConfig?.scene ?? DMPScene.fromMainEntry,
          sourceLaunchConfig?.referrerInfo)
      }
      throw error as Error
    } finally {
      this.endMiniProgramOperation(sourceApp)
    }
  }

  async navigateBackMiniProgram(currentApp: DMPApp, extraData: DMPMap,
    beforeClose: DMPMiniProgramBeforeDestructiveAction): Promise<void> {
    const apiName = 'navigateBackMiniProgram'
    this.beginMiniProgramOperation(currentApp, apiName)
    try {
      const opener = this.resolveOpener(currentApp, apiName)
      const referrerInfo = new DMPMap({
        appId: currentApp.appConfig.appId,
        extraData
      })
      await currentApp.closeDimina(beforeClose)
      this.resumeOpener(opener, DMPScene.fromMiniProgramBack, referrerInfo)
    } finally {
      this.endMiniProgramOperation(currentApp)
    }
  }

  async hideMiniProgram(app: DMPApp): Promise<void> {
    if (app.navigatorManager.isRetainedInBackground) return
    this.beginMiniProgramOperation(app, 'hideMiniProgram')
    try {
      if (app.container.isNavigating) throw new Error('hideMiniProgram: navigation in progress')
      const openerIndex = this.presentations(app).openerAppIndex(app.appIndex)
      const opener = openerIndex === undefined ? undefined : this.appPools.get(openerIndex)
      app.navigatorManager.hidePresentation((): void => app.notifyMiniProgramHide())
      this.presentations(app).removeApp(app.appIndex)
      if (opener) this.resumeOpener(opener, DMPScene.fromMiniProgramBack,
        new DMPMap({ appId: app.appConfig.appId }))
    } finally {
      this.endMiniProgramOperation(app)
    }
  }

  resumeRetainedApp(app: DMPApp, config: DMPLaunchConfig): void {
    if (!this.presentations(app).ensureRoot(app.appIndex, app.appConfig.appId)) {
      throw new Error('resumeMiniProgram: another mini program is presented')
    }
    // The next windowStage SHOWN also reads this config; do not restore an old opener/scene.
    app.prepareHostEntry(config)
    const retainedConfig = app.getLaunchConfig()
    if (retainedConfig) {
      retainedConfig.scene = config.scene ?? DMPScene.fromMainEntry
      retainedConfig.referrerInfo = config.referrerInfo
    }
    app.navigatorManager.resumePresentation()
    this.resumeOpener(app, config.scene ?? DMPScene.fromMainEntry, config.referrerInfo, true)
    const completion = config.completion
    config.completion = undefined
    completion?.(true)
  }

  async exitMiniProgram(currentApp: DMPApp,
    beforeClose: DMPMiniProgramBeforeDestructiveAction): Promise<void> {
    const apiName = 'exitMiniProgram'
    if (currentApp.navigatorManager.isRetainedInBackground) {
      await currentApp.closeDimina(beforeClose)
      return
    }
    this.beginMiniProgramOperation(currentApp, apiName)
    try {
      const openerIndex = this.presentations(currentApp).openerAppIndex(currentApp.appIndex)
      const opener = openerIndex === undefined ? undefined : this.appPools.get(openerIndex)
      await currentApp.closeDimina(beforeClose)
      if (opener) {
        this.resumeOpener(opener, DMPScene.fromMiniProgramBack, new DMPMap({
          appId: currentApp.appConfig.appId
        }))
      }
    } finally {
      this.endMiniProgramOperation(currentApp)
    }
  }

  async restartMiniProgram(currentApp: DMPApp, path: string,
    beforeRestart: DMPMiniProgramBeforeDestructiveAction): Promise<void> {
    const apiName = 'restartMiniProgram'
    this.beginMiniProgramOperation(currentApp, apiName)
    try {
      const targetPath = DMPMiniProgramPathParser.parse(path)
      if (targetPath.pagePath.length === 0) {
        throw new Error(`${apiName}:fail invalid path`)
      }
      await beforeRestart()

      const currentLaunchConfig = currentApp.getLaunchConfig()
      const launchConfig = new DMPLaunchConfig()
      launchConfig.appEntryPath = targetPath.pagePath
      launchConfig.query = targetPath.query
      launchConfig.scene = currentLaunchConfig?.scene ?? DMPScene.fromMainEntry
      launchConfig.referrerInfo = currentLaunchConfig?.referrerInfo
      // reEnter itself can fail while flushing the old Worker. In that case
      // there is no caller left to catch a second rejection from completion.
      const routeAccepted = new Promise<boolean>((resolve) => {
        launchConfig.completion = (success: boolean) => resolve(success)
      })
      await currentApp.reEnter(launchConfig)
      if (!await routeAccepted) {
        throw new Error(`${apiName}:fail restart launch failed`)
      }
    } finally {
      this.endMiniProgramOperation(currentApp)
    }
  }

  private beginMiniProgramOperation(caller: DMPApp, apiName: string): void {
    if (caller.embeddedHost?.disposed) throw new Error(`${apiName}:fail embedded host is closed`)
    const presentation = this.presentations(caller)
    if (this.miniProgramOperationInProgress || this.busyPresentations.has(presentation)) {
      throw new Error(`${apiName}:fail another mini program operation is in progress`)
    }
    if (!presentation.ensureRoot(caller.appIndex, caller.appConfig.appId)) {
      throw new Error(`${apiName}:fail caller is not the presented mini program`)
    }
    this.busyPresentations.add(presentation)
  }

  private endMiniProgramOperation(caller: DMPApp): void {
    this.busyPresentations.delete(this.presentations(caller))
    this.scheduleRetention()
  }

  /** 宿主前后台状态的唯一入口，由 DMPAppLifecycle 在 windowStage SHOWN/HIDDEN 时更新。 */
  setHostVisible(visible: boolean): void {
    this.hostVisible = visible
  }

  isHostVisible(): boolean {
    return this.hostVisible
  }

  /**
   * 把展示关系交还给 opener。
   *
   * 宿主在前台时这就是一次真实的 App.onShow；宿主已经进后台时（目标启动失败，或返回/退出
   * 在后台完成）只暂存 enter options：此刻派发会让账本以为 opener 已经显示，宿主真正回到
   * 前台时那条 show 就被去重掉，小程序再也收不到本次返回的 onShow。
   */
  private resumeOpener(opener: DMPApp, scene: DMPScene, referrerInfo?: DMPMap, hostEntry: boolean = false): void {
    if (opener.embeddedHost?.disposed) return
    if (!hostEntry && scene === DMPScene.fromMiniProgramBack) opener.clearHostEntryOptions()
    if (this.hostVisible) {
      opener.notifyMiniProgramShow(scene, referrerInfo)
    } else {
      opener.stashMiniProgramShow(scene, referrerInfo)
    }
  }

  private resolveOpener(currentApp: DMPApp, apiName: string): DMPApp {
    const openerIndex = this.presentations(currentApp).openerAppIndex(currentApp.appIndex)
    if (openerIndex === undefined) {
      throw new Error(`${apiName}:fail no opener mini program`)
    }
    const opener = this.appPools.get(openerIndex)
    if (!opener) {
      throw new Error(`${apiName}:fail opener mini program is unavailable`)
    }
    return opener
  }

  private resolveRawMiniProgramConfig(appId: string): DMPResolvedMiniProgramConfig {
    const rawConfig = DMPRawFileUtils.loadFile(DMPContextUtils.getUIAbilityContext(),
      `jsapp/${appId}/config.json`)
    if (rawConfig.length === 0) {
      throw new Error(`navigateToMiniProgram:fail target mini program ${appId} is not bundled`)
    }

    let configMap: DMPMap
    try {
      configMap = DMPMap.createFromString(rawConfig)
    } catch (_) {
      throw new Error(`navigateToMiniProgram:fail invalid target config for ${appId}`)
    }
    const configuredAppId: string = configMap.getString('appId') ?? ''
    const appName: string = configMap.getString('name') ?? ''
    const entryPath: string = configMap.getString('path') ?? ''
    if (configuredAppId !== appId || appName.length === 0) {
      throw new Error(`navigateToMiniProgram:fail invalid target config for ${appId}`)
    }
    return new DMPResolvedMiniProgramConfig(new DMPAppConfig(appName, appId), entryPath)
  }
}
