import { DMPPageStyle } from './DMPPageStyle'
import { DMPPageTitle } from './DMPPageTitle'
import { DMPPageRecord } from '../Navigator/DMPPageRecord'
import { DMPAppManager } from '../DApp/DMPAppManager'
import { DMPApp } from '../DApp/DMPApp'
import { display, window } from '@kit.ArkUI'
import { BottomSheetDialog, ListMenu } from '../Bridges/Widget/DMPBottomSheet'
import { ActionSheetController, ActionSheetParams } from '../Bridges/Widget/DMPActionSheetController'
import { DMPTabBar } from '../Components/DMPTabBar'
import { DMPTabBarConfig } from '../Bundle/Model/DMPBundleAppConfigNext'
import { DMPLogger } from '../EventTrack/DMPLogger'
import { Tags } from '../EventTrack/Tags'
import { DMPMap } from '../Utils/DMPMap'
import { DMPDeviceUtil } from '../Utils/DMPDeviceUtils'
import { DMPCapsuleButton } from '../Components/DMPCapsuleButton'
import { DMPMiniProgramMenuDialog } from '../Components/DMPMiniProgramMenuDialog'
import { DMPLaunchConfig } from '../DApp/config/DMPLaunchConfig'
import { DMPMenuButtonLayout } from '../Utils/DMPMenuButtonLayout'

@Component
export struct DMPPageContainer {
  @Prop appIndex: number
  @Prop @Watch('onWebViewIdChange') webViewId: number
  @Prop hideTabBar: boolean = false  // Set to true when inside TabBar container
  private app: DMPApp = DMPAppManager.sharedInstance().getApp(this.appIndex)!
  @State pageRecord: DMPPageRecord = this.app.navigatorManager.getPageRecordById(this.webViewId)!;
  @State pageStyle: DMPPageStyle | undefined = this.pageRecord.pageStyle
  @State safeViewLeft: number = 10
  @State safeViewBottom: number = 80
  @State offsetX: number = 0
  @State offsetY: number = 0
  @State positionX: number = 0
  @State positionY: number = 0
  @State showSafetyView: boolean = false
  private panOption: PanGestureOptions = new PanGestureOptions()
  @State
  keyboardHeight: number = 0
  @State selectedTabIndex: number = 0
  @State menuButtonLeft: number = this.getInitialMenuButtonRect().getNumber('left') ?? 0
  @State menuButtonTop: number = this.getInitialMenuButtonRect().getNumber('top') ?? 0
  @State statusBarHeight: number = DMPDeviceUtil.getSafeAreaAndDisplayWHSync().getNumber('statusBarHeight') ?? 0
  private readonly deviceMetricsChangeCallback = (metrics: DMPMap): void => {
    this.statusBarHeight = metrics.getNumber('statusBarHeight') ?? 0
    this.updateMenuButtonPosition()
  }

  private pageContainerVisible: boolean = false
  private keyboardWindow?: window.Window
  private readonly keyboardHeightListener = (height: number): void => {
    this.keyboardHeight = px2vp(height)
    if (this.pageContainerVisible) {
      this.app.notifyKeyboardHeight(this.webViewId, this.keyboardHeight)
    }
  }
  private readonly safetyDisplayListener = (data: Map<string, number>): void => {
    const webViewId: number = data['webViewId'] ?? this.app.currentWebViewId
    if (this.isTopView(webViewId)) {
      const display: number = data['display']
      this.showSafetyView = display == 1
    }
  }
  private readonly safetyLayoutListener = (data: Map<string, number>): void => {
    const webViewId: number = data['webViewId'] ?? this.app.currentWebViewId
    if (this.isTopView(webViewId)) {
      this.safeViewLeft = data['left'] ?? 10
      this.safeViewBottom = data['bottom'] ?? 80
      this.offsetX = 0
      this.offsetY = 0
      this.positionX = 0
      this.positionY = 0
    }
  }

  onWebViewIdChange() {
    DMPLogger.d(Tags.TABBAR, `WebViewId changed to: ${this.webViewId}`)
    // Update pageRecord when webViewId changes
    const newPageRecord = this.app.navigatorManager.getPageRecordById(this.webViewId)
    if (newPageRecord) {
      this.pageRecord = newPageRecord
      this.pageStyle = newPageRecord.pageStyle
      this.updateTabBarSelection()
      DMPLogger.d(Tags.TABBAR, `PageRecord updated for path: ${newPageRecord.pagePath}`)
    }
  }

  aboutToAppear(): void {
    this.pageContainerVisible = true
    this.showSafetyView = false
    this.updateTabBarSelection()
    this.updateMenuButtonPosition()
    DMPDeviceUtil.addMetricsChangeListener(this.deviceMetricsChangeCallback)

    window.getLastWindow(getContext(this)).then(currentWindow => {
      if (!this.pageContainerVisible) return
      this.keyboardWindow = currentWindow
      currentWindow.on('keyboardHeightChange', this.keyboardHeightListener)
    }).catch((error: Error): void => {
      DMPLogger.e(Tags.DMP_PAGE, error.message)
    })
    getContext(this).eventHub.on('ps_safety_display', this.safetyDisplayListener)

    getContext(this).eventHub.on('ps_safety_layout', this.safetyLayoutListener)

    this.initActionSheetView()
  }

  isTopView(webViewId: number) {
    return webViewId == this.webViewId
  }

  aboutToDisappear(): void {
    this.pageContainerVisible = false
    this.keyboardWindow?.off('keyboardHeightChange', this.keyboardHeightListener)
    this.keyboardWindow = undefined
    getContext(this).eventHub.off('ps_safety_display', this.safetyDisplayListener)
    getContext(this).eventHub.off('ps_safety_layout', this.safetyLayoutListener)
    DMPDeviceUtil.removeMetricsChangeListener(this.deviceMetricsChangeCallback)
    if (this.pageRecord.webViewNodeController && !this.pageRecord.retainsNativeView) {
      this.pageRecord.webViewNodeController.dispose()
    }

  }

  build() {
    Stack({ alignContent: Alignment.BottomStart }) {
      Column() {
        Row() {
          Column() {
            if (this.pageRecord && !(this.getPageStyle()?.isHideTitleBar(this.webViewId))) {
              DMPPageTitle({ pageRecord: this.pageRecord, appIndex: this.appIndex,
                webViewId: this.webViewId, statusBarHeight: this.statusBarHeight })
            }
            NodeContainer(this.pageRecord.webViewNodeController)
              .flexShrink(1)
          }
          .width('100%')
          .height('100%')
          .alignItems(HorizontalAlign.Center)
          .justifyContent(FlexAlign.Start)
        }
        .backgroundColor(this.pageRecord.transitionBackgroundColor ?? this.getPageStyle()?.getBackGroundColor() ?? '#ffffff')
        .layoutWeight(1)

        .translate({
          y: (this.pageRecord.adjustPosition > 0 && this.pageRecord.adjustPosition < this.keyboardHeight) ?
            this.pageRecord.adjustPosition - this.keyboardHeight : 0
        })
      }
      .width('100%')
      .height('100%')

      Column() {
        this.getSafetyView()
      }
      .translate({ x: this.offsetX, y: this.offsetY, z: 0 })
      .gesture(PanGesture(this.panOption)// .onActionStart((event: GestureEvent)=>{})
        .onActionUpdate((event: GestureEvent) => {
          this.offsetX = this.positionX + event.offsetX
          this.offsetY = this.positionY + event.offsetY
        })
        .onActionEnd((event: GestureEvent) => {
          this.positionY = this.offsetY
          this.offsetX = this.positionX
        }))
      .visibility(this.showSafetyView ? Visibility.Visible : Visibility.None)
      .margin({
        left: this.safeViewLeft,
        bottom: this.safeViewBottom,
      })

      if (this.pageRecord.isShowLoading) {
        Column() {
          LoadingProgress()
            .color(Color.Black)
            .width(80).height(80)
          Text(this.pageRecord.showLoadingTitle)
            .fontSize(16)
            .fontColor(Color.Black)
        }
        .width('100%')
        .height('100%')
        .backgroundColor('#00000000')
        .justifyContent(FlexAlign.Center)
        .width('100%')
        .height('100%')
      }

      if (this.pageRecord.resourceLoadFailed) {
        Column({ space: 12 }) {
          Text($r('app.string.dmp_page_load_failed')).fontSize(16).fontColor(Color.Black)
          Button($r('app.string.dmp_close_program')).onClick(() => {
            this.app.closeMiniProgram().catch((error: Error) => {
              DMPLogger.e(Tags.DMP_PAGE, error.message)
            })
          })
        }
        .justifyContent(FlexAlign.Center)
        .width('100%')
        .height('100%')
        .backgroundColor(Color.White)
        .zIndex(10)
      } else if (this.pageRecord && DMPAppManager.sharedInstance().showCapsule) {
        DMPCapsuleButton({
          appIndex: this.appIndex,
          webViewId: this.webViewId,
          fillColor: DMPAppManager.sharedInstance().resolveCapsuleBackgroundColor(!(this.pageRecord.pageStyle?.isStatusBarDarkMode() ?? true)),
          iconColor: DMPAppManager.sharedInstance().resolveCapsuleIconColor(!(this.pageRecord.pageStyle?.isStatusBarDarkMode() ?? true)),
          onMoreClick: () => {
            this.showMiniProgramMenu()
          },
          onCloseClick: () => {
            this.closeMiniProgram()
          }
        })
          .position({ x: this.menuButtonLeft, y: this.menuButtonTop })
          .zIndex(10)
      }
    }
  }

  @Builder
  getSafetyView() {
    DMPAppManager.sharedInstance().getApp(this.appIndex)?.customConfig.safetyConfig?.getSafetyShieldView()?.builder()
  }

  private getPageStyle(): DMPPageStyle | undefined {
    const pageRecord =
      DMPAppManager.sharedInstance().getApp(this.appIndex)?.navigatorManager.getPageRecordById(this.webViewId)
    if (pageRecord) {
      return pageRecord.pageStyle
    }
    return undefined
  }

  private getInitialMenuButtonRect(): DMPMap {
    return DMPMenuButtonLayout.buildFromWindowMetrics(DMPDeviceUtil.getSafeAreaAndDisplayWHSync())
  }

  private updateMenuButtonPosition(): void {
    const rect: DMPMap = this.getInitialMenuButtonRect()
    this.menuButtonLeft = rect.getNumber('left') ?? 0
    this.menuButtonTop = rect.getNumber('top') ?? 0
  }

  private showMiniProgramMenu() {
    let dialogController: CustomDialogController | undefined = undefined
    dialogController = new CustomDialogController({
      builder: DMPMiniProgramMenuDialog({
        appName: this.app.appConfig.appName,
        buildController: () => {
          return dialogController!
        },
        onReenter: () => {
          this.reenterMiniProgram()
        },
        onClose: () => {
          this.closeMiniProgram()
        }
      }),
      alignment: DialogAlignment.Bottom,
      autoCancel: true
    })
    dialogController.open()
  }

  private reenterMiniProgram() {
    const launchConfig = new DMPLaunchConfig()
    launchConfig.appEntryPath = this.app.bundleManager.getJsAppModuleConfig().entryPagePath
    launchConfig.query = new DMPMap()
    this.app.reEnter(launchConfig)
  }

  private closeMiniProgram() {
    this.app.hideMiniProgram().catch((error: Error) => {
      DMPLogger.e(Tags.DMP_PAGE, `closeMiniProgram failed: ${error.message}`)
    })
  }

  private shouldShowTabBar(): boolean {
    // Don't show TabBar if explicitly hidden (e.g., inside TabBar container)
    if (this.hideTabBar) {
      return false
    }
    const appConfig = this.app.bundleManager.getJsAppModuleConfig()
    if (!appConfig || !appConfig.tabBar) {
      return false
    }
    return appConfig.isTabBarPage(this.pageRecord.pagePath)
  }

  private getTabBarConfig(): DMPTabBarConfig | undefined {
    return this.app.bundleManager.getJsAppModuleConfig()?.tabBar
  }

  private handleTabSelected(index: number) {
    const tabBarConfig = this.getTabBarConfig()
    if (!tabBarConfig || index >= tabBarConfig.list.length) {
      return
    }

    const targetPath = tabBarConfig.list[index].pagePath
    DMPLogger.d(Tags.TABBAR, `Tab selected: ${index}, path: ${targetPath}`)

    // Update selected index
    this.selectedTabIndex = index

    // Build switchTab params
    const params = new DMPMap()
    params.set('pagePath', targetPath)
    params.set('query', new DMPMap())

    // Call navigator switchTab
    const navigator = this.app.navigatorManager.getCurNavigator()
    if (navigator) {
      navigator.getNavigator().switchTab(params)
    }
  }

  private updateTabBarSelection() {
    const tabBarConfig = this.getTabBarConfig()
    if (!tabBarConfig) {
      return
    }

    // Find the index of current page in tabBar list
    const currentPath = this.pageRecord.pagePath
    const index = tabBarConfig.list.findIndex(item => item.pagePath === currentPath)
    if (index >= 0) {
      this.selectedTabIndex = index
      DMPLogger.d(Tags.TABBAR, `Updated tab selection to index: ${index} for path: ${currentPath}`)
    }
  }

  initActionSheetView() {
    const actionSheetController = new ActionSheetController()
    this.pageRecord.actionSheetController = actionSheetController
    this.pageRecord.actionSheetController.setOnShowCallback((data) => {
      let menuList: ListMenu[] =
        data.items?.map((value, index) => new ListMenu(index, value, data.color)) ?? [];
      let settled = false;
      let dialogController: CustomDialogController | undefined = undefined;
      dialogController = new CustomDialogController({
        builder: BottomSheetDialog({
          title: data.title ?? '',
          menuArray: menuList,
          buildController: () => {
            return dialogController!;
          },
          onItemClick: (index) => {
            if (settled) return;
            settled = true;
            const onSelectListener = actionSheetController.onSelectListener;
            onSelectListener?.(index)
          },
          onCancel: () => {
            if (settled) return;
            settled = true;
            actionSheetController.onCancelListener?.()
          }
        }),
        cancel: () => {
          if (settled) return;
          settled = true;
          actionSheetController.onCancelListener?.()
        },
        alignment: DialogAlignment.Bottom,
        autoCancel: true
      });
      dialogController.open()
    })
  }
}
