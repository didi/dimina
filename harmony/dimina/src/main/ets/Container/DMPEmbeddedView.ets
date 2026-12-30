import { DMPApp } from '../DApp/DMPApp'
import { DMPAppManager } from '../DApp/DMPAppManager'
import { DMPAppConfig } from '../DApp/config/DMPAppConfig'
import { DMPLaunchConfig, DMPOpenType } from '../DApp/config/DMPLaunchConfig'
import { DMPPage } from '../DPages/DMPPage'
import { DMPPhotoPreview } from '../Bridges/PhotoView/DMPPhotoPreview'
import { DMPLogger } from '../EventTrack/DMPLogger'
import { Tags } from '../EventTrack/Tags'
import { DMPMap } from '../Utils/DMPMap'
import { DMPEmbeddedHost, DMPViewport } from './DMPEmbeddedHost'

/** Host layout owns the size, mask and animation. Removing the component closes its runtimes. */
@Component
export struct DMPEmbeddedView {
  appConfig: DMPAppConfig = new DMPAppConfig('', '')
  entryPath?: string
  query?: DMPMap
  onAppCreated?: (app: DMPApp) => void
  onLaunch?: (success: boolean) => void
  onClose?: () => void
  onRootBack?: () => void
  private stack: NavPathStack = new NavPathStack()
  private host?: DMPEmbeddedHost

  private measure(width: number, height: number): void {
    const size = new DMPViewport(width, height)
    if (!size.valid()) return
    if (this.host) {
      this.host.size = size
      return
    }
    const host = new DMPEmbeddedHost(this.stack, size)
    // Capture the enclosing native page before pushing the first card destination.
    host.windowName = this.getUIContext().getWindowName()
    host.pageId = this.queryRouterPageInfo()?.pageId
    host.destinationId = this.queryNavDestinationInfo()?.navDestinationId
    this.host = host
    this.launch(host).catch((error: Error): void => {
      DMPLogger.e(Tags.LAUNCH, error.message)
      if (host.disposed) return
      this.closeHost(host)
      this.onLaunch?.(false)
    })
  }

  private async launch(host: DMPEmbeddedHost): Promise<void> {
    const manager = DMPAppManager.sharedInstance()
    // A sheet can be dismissed and remounted while the old Worker is still
    // draining. Wait only for an already detached instance, never a live card.
    const pending = manager.existApp(this.appConfig.appId)?.embeddedHost?.closing
    if (pending) await pending
    if (host.disposed) return
    if (!this.appConfig.appId.trim() || manager.existApp(this.appConfig.appId) || manager.isDestroyingAllMiniPrograms()) {
      host.disposed = true
      this.onLaunch?.(false)
      return
    }
    const app = manager.newAppWithConfig(this.appConfig, host)
    host.rootIndex = app.appIndex
    host.onClose = (): void => this.onClose?.()
    host.onRootBack = this.onRootBack
    const launch = new DMPLaunchConfig()
    launch.openType = DMPOpenType.NavigateTo
    launch.appEntryPath = this.entryPath
    launch.query = this.query
    launch.bottomSafeArea = false
    launch.completion = (success: boolean): void => {
      if (host.disposed) return
      if (!success) this.closeHost(host)
      this.onLaunch?.(success)
    }
    this.onAppCreated?.(app)
    if (!host.disposed) await app.startDimina(DMPApp.context, launch)
  }

  private closeHost(host: DMPEmbeddedHost): void {
    host.onClose = undefined
    host.onRootBack = undefined
    DMPAppManager.sharedInstance().closeEmbeddedHost(host)
      .catch((error: Error): void => DMPLogger.e(Tags.LAUNCH, error.message))
  }

  aboutToDisappear(): void {
    if (this.host) this.closeHost(this.host)
  }

  @Builder
  private destination(name: string, params: Map<string, Object>) {
    if (name === DMPPage.ROUTE_NAME) {
      DMPPage({ uri: name, param: params })
    } else if (name === DMPPhotoPreview.ROUTE_NAME) {
      DMPPhotoPreview({ uri: name, param: params })
    }
  }

  build() {
    Navigation(this.stack) {
    }
    .mode(NavigationMode.Stack)
    // Keep the nested navigation in its host when ArkUI pans a native input above the keyboard.
    .expandSafeArea([])
    .hideTitleBar(true)
    .hideToolBar(true)
    .hideBackButton(true)
    .navDestination(this.destination)
    .width('100%')
    .height('100%')
    .clip(true)
    .onVisibleAreaChange([0], (visible: boolean): void => {
      if (this.host) this.host.visibleInHost = visible
    })
    .onSizeChange((_: SizeOptions, size: SizeOptions) => {
      this.measure(Number(size.width), Number(size.height))
    })
  }
}
