import { DMPLogger } from '../EventTrack/DMPLogger'
import { DMPWindowUtil } from '../Utils/DMPWindowUtils'
import { Tags } from '../EventTrack/Tags'
import { DMPPageRecord } from '../Navigator/DMPPageRecord'
import { DMPPageContainer } from './DMPPageContainer'
import { DMPTabBarContainerView } from '../Container/DMPTabBarContainerView'
import { DMPAppManager } from '../DApp/DMPAppManager'
import { DMPNavigatorDelegate } from '../Navigator/DMPNavigatorDelegate'
import { LaunchLoading } from './DMPLaunchLoading'
import { DMPApp } from '../DApp/DMPApp'
import { DMPColorUtils } from '../Utils/DMPColorUtils'

@Component
export struct DMPPage {
  @Prop uri: string
  @Prop param: Map<string, Object>
  appIndex = this.param.get('appIndex') as number
  webViewId = this.param.get('webViewId') as number
  stackId = this.param.get('stackId') as number
  private app?: DMPApp = DMPAppManager.sharedInstance().getApp(this.appIndex);
  @State pageRecord: DMPPageRecord =
    this.app?.navigatorManager?.getPageRecordById(this.webViewId)!;
  static ROUTE_NAME = "onetravel://dimina/page"
  @State
  private isLaunching: boolean = false
  private isTabBarContainer: boolean = false
  private readonly statusBarOwner: Object = new Object()

  aboutToAppear(): void {
    DMPLogger.d(Tags.DMP_PAGE, `DMPPage aboutToAppear`)
    const navigator = this.app?.navigatorManager?.getCurNavigator();
    this.isLaunching = !this.pageRecord.retainsNativeView && navigator?.getPageCount() == 1;

    // Check if this should be a TabBar container
    // Use container when: 1) it's the launch page, 2) app has tabBar config, 3) current page is a tabBar page
    if (this.app) {
      const appConfig = this.app.bundleManager.getJsAppModuleConfig()
      if (appConfig?.tabBar && appConfig.isTabBarPage(this.pageRecord.pagePath)) {
        this.isTabBarContainer = true
        DMPLogger.d(Tags.TABBAR, 'Using TabBar container for launch')
      }
    }

    if (this.isLaunching) {
      this.pageRecord.domReadyListeners.push(() => {
        this.isLaunching = false;
      })
    }
  }

  aboutToDisappear(): void {
    DMPWindowUtil.statusBar.hidePage(this.statusBarOwner)
    DMPLogger.d(Tags.DMP_PAGE, "DMPPage aboutToDisappear")
  }

  build() {
    NavDestination() {
      Stack() {
        if (this.isTabBarContainer) {
          // Use TabBar container for TabBar apps
          DMPTabBarContainerView({ appIndex: this.appIndex })
        } else {
          // Use normal page container for non-TabBar pages
          DMPPageContainer({ appIndex: this.appIndex, webViewId: this.webViewId })
        }
        if (this.isLaunching && !this.pageRecord.resourceLoadFailed && DMPAppManager.sharedInstance().showLaunchLoading) {
          LaunchLoading({
            color: DMPColorUtils.generateColorFromName(this.app!.appConfig.appName),
            name: this.app!.appConfig.appName
          }).width('100%').height('100%')
        }
      }
    }
    .hideTitleBar(true)
    .expandSafeArea(this.app?.embeddedHost ? [] : [SafeAreaType.KEYBOARD])
    .onShown(() => {
      const active = this.isTabBarContainer ? this.app?.navigatorManager.getActivePageRecord() : this.pageRecord
      if (!active || this.app?.embeddedHost) return
      DMPWindowUtil.statusBar.showPage(this.statusBarOwner, DMPApp.getWindowStage(), active)
      DMPWindowUtil.setWindowBarDarkMode(getContext(this), active.pageStyle?.isStatusBarDarkMode() ?? false)
    })
    .onHidden(() => {
      DMPWindowUtil.statusBar.hidePage(this.statusBarOwner)
    })
    .onBackPressed(() => {
      if (DMPAppManager.sharedInstance().dispatchEmbeddedBack(this.app)) return true
      // 如果页面还没有 onready 添加事件拦截
      if (DMPAppManager.sharedInstance().getApp(this.appIndex)?.container.isNavigating) {
        return true
      }

      const navigator: DMPNavigatorDelegate | undefined = this.app?.navigatorManager.getCurNavigator()
      if (navigator?.getPageCount() === 1) {
        const exit = this.pageRecord.resourceLoadFailed ? this.app?.closeMiniProgram() : this.app?.hideMiniProgram()
        exit?.catch((error: Error) => {
          DMPLogger.e(Tags.DMP_PAGE, error.message)
        })
      } else {
        navigator?.pop()
      }

      return true;
    })
    .backgroundColor(Color.Black)
  }
}


