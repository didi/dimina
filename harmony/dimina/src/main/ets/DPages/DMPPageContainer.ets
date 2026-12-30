import { DMPPageStyle } from './DMPPageStyle'
import { DMPPageTitle } from './DMPPageTitle'
import { DMPPageRecord } from '../Navigator/DMPPageRecord'
import { DMPAppManager } from '../DApp/DMPAppManager'
import { DMPApp } from '../DApp/DMPApp'
import { display, window } from '@kit.ArkUI'
import { DMPModalContent } from '../Bridges/Widget/DMPCommonDialog'
import { DMPChooseLocationContent } from '../Map/DMPChooseLocation'
import { BottomSheetDialog, DMPSheetContent, ListMenu } from '../Bridges/Widget/DMPBottomSheet'
import { ActionSheetController } from '../Bridges/Widget/DMPActionSheetController'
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
import { embeddedKeyboardOverlap, embeddedKeyboardShift } from '../HybridContainer/DMPKeyboardFocus'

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
    if (this.app.embeddedHost) this.refreshEmbeddedKeyboard()
  }

  private pageContainerVisible: boolean = false
  private keyboardWindow?: window.Window
  private keyboardInsetPx: number = 0
  private webTop: number = 0
  private webHeight: number = 0
  private webVisible: boolean = true
  private inputFocused: boolean = false
  private readonly embeddedFocusListener = (focused: boolean): void => {
    this.inputFocused = focused
    if (!focused) this.pageRecord.embeddedInputBottom = undefined
    this.refreshEmbeddedKeyboard()
  }

  private refreshEmbeddedKeyboard(): void {
    if (!this.pageContainerVisible) return
    const web = this.app.render.getController(this.webViewId)?.webContainer
    const active = this.webVisible && this.inputFocused && web?.hasWebFocus && !web.modalInteractionBlocked &&
      this.app.isVisible && !this.app.embeddedNavigationBlocked && this.app.currentWebViewId === this.webViewId &&
      !this.app.navigatorManager.isRetainedInBackground
    // A focused field above the IME still owns Back, even with zero overlap.
    this.pageRecord.embeddedKeyboardVisible = !!active && this.keyboardInsetPx > 0
    let overlap = 0
    if (this.pageRecord.embeddedKeyboardVisible && this.keyboardWindow) {
      try {
        const ui = this.getUIContext()
        const viewport = this.keyboardWindow.getWindowProperties().windowRect
        // Native input can pan the host without changing area.globalPosition.
        // Measure the page root, outside the row translated for this input.
        const root = ui.getFrameNodeByUniqueId(this.getUniqueId())
        const top = root?.getPositionToWindowWithTransform().y ?? this.webTop
        overlap = embeddedKeyboardOverlap(top, this.webHeight,
          ui.px2vp(viewport.height), ui.px2vp(this.keyboardInsetPx))
      } catch (error) {
        DMPLogger.e(Tags.DMP_PAGE, (error as Error).message)
      }
    }
    this.keyboardHeight = overlap
    this.app.notifyKeyboardHeight(this.webViewId, overlap)
  }

  private readonly keyboardHeightListener = (height: number): void => {
    if (this.app.embeddedHost) {
      this.keyboardInsetPx = height
      this.refreshEmbeddedKeyboard()
      return
    }
    this.keyboardHeight = px2vp(height)
    if (this.pageContainerVisible) {
      this.app.notifyKeyboardHeight(this.webViewId, this.keyboardHeight)
    }
  }

  private async observeKeyboard(): Promise<void> {
    const name = this.app.embeddedHost?.windowName
    const currentWindow = name ? window.findWindow(name) : await window.getLastWindow(getContext(this))
    if (!this.pageContainerVisible) return
    this.keyboardWindow = currentWindow
    currentWindow.on('keyboardHeightChange', this.keyboardHeightListener)
    if (this.app.embeddedHost) {
      // A new card may mount while another text field already owns the IME.
      this.keyboardHeightListener(currentWindow.getWindowAvoidArea(window.AvoidAreaType.TYPE_KEYBOARD).bottomRect.height)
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
      if (this.app.embeddedHost && this.pageRecord.onEmbeddedKeyboardChange === this.embeddedFocusListener) {
        this.pageRecord.onEmbeddedKeyboardChange = undefined
        this.pageRecord.embeddedInputBottom = undefined
        this.pageRecord.embeddedKeyboardVisible = false
      }
      this.pageRecord = newPageRecord
      if (this.app.embeddedHost) {
        this.pageRecord.onEmbeddedKeyboardChange = this.embeddedFocusListener
        this.embeddedFocusListener(false)
      }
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

    if (this.app.embeddedHost) this.pageRecord.onEmbeddedKeyboardChange = this.embeddedFocusListener
    this.observeKeyboard().catch((error: Error): void => {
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
    if (this.app.embeddedHost && this.pageRecord.onEmbeddedKeyboardChange === this.embeddedFocusListener) {
      this.embeddedFocusListener(false)
      this.pageRecord.onEmbeddedKeyboardChange = undefined
    }
    this.pageContainerVisible = false
    if (this.app.embeddedHost && !this.pageRecord.retainsNativeView) {
      this.pageRecord.clearEmbeddedPrompts()
    }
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
            if (!this.app.embeddedHost && this.pageRecord && !(this.getPageStyle()?.isHideTitleBar(this.webViewId))) {
              DMPPageTitle({ pageRecord: this.pageRecord, appIndex: this.appIndex,
                webViewId: this.webViewId, statusBarHeight: this.statusBarHeight })
            }
            NodeContainer(this.pageRecord.webViewNodeController)
              .flexShrink(1)
              .onSizeChange((_: SizeOptions, size: SizeOptions) => {
                if (this.app.embeddedHost) {
                  this.webHeight = Number(size.height)
                  this.refreshEmbeddedKeyboard()
                  this.app.container.measureEmbeddedPage(this.webViewId, Number(size.width), Number(size.height))
                }
              })
          }
          .width('100%')
          .height('100%')
          .alignItems(HorizontalAlign.Center)
          .justifyContent(FlexAlign.Start)
        }
        .backgroundColor(this.pageRecord.transitionBackgroundColor ?? this.getPageStyle()?.getBackGroundColor() ?? '#ffffff')
        .layoutWeight(1)

        .translate({
          y: this.app.embeddedHost ? embeddedKeyboardShift(this.pageRecord.embeddedInputBottom, this.keyboardHeight) :
            (this.pageRecord.adjustPosition > 0 && this.pageRecord.adjustPosition < this.keyboardHeight) ?
              this.pageRecord.adjustPosition - this.keyboardHeight : 0
        })
      }
      .width('100%')
      .height('100%')
      // The translated row must not feed its own movement back into the measurement.
      .onAreaChange((_: Area, area: Area): void => {
        if (!this.app.embeddedHost) return
        this.webTop = Number(area.globalPosition.y)
        this.refreshEmbeddedKeyboard()
      })
      .onVisibleAreaChange([0], (visible: boolean): void => {
        if (!this.app.embeddedHost) return
        this.webVisible = visible
        this.refreshEmbeddedKeyboard()
      })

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

      if (this.app.embeddedHost && this.pageRecord.embeddedLocation) {
        Stack() {
          Column().width('100%').height('100%').hitTestBehavior(HitTestMode.Block)
          DMPChooseLocationContent({ picker: this.pageRecord.embeddedLocation, embedded: true })
        }.width('100%').height('100%').clip(true)
      }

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
        .hitTestBehavior(this.app.embeddedHost ?
          (this.pageRecord.showLoadingMask ? HitTestMode.Block : HitTestMode.None) : HitTestMode.Default)
      }

      if (this.app.embeddedHost && this.pageRecord.embeddedToast !== undefined) {
        Column() {
          Text(this.pageRecord.embeddedToast).fontColor(Color.White).padding(16)
            .backgroundColor('#CC333333').borderRadius(8).constraintSize({ maxWidth: '90%' })
        }
        .width('100%').height('100%').justifyContent(FlexAlign.Center)
        .hitTestBehavior(this.pageRecord.showLoadingMask ? HitTestMode.Block : HitTestMode.None)
      }

      if (this.app.embeddedHost && this.pageRecord.embeddedModal) {
        Stack() {
          Column().width('100%').height('100%').backgroundColor('#66000000').hitTestBehavior(HitTestMode.Block)
          DMPModalContent({ option: this.pageRecord.embeddedModal })
        }
        .width('100%').height('100%')
      }

      if (this.app.embeddedHost && this.pageRecord.embeddedSheet) {
        Stack({ alignContent: Alignment.Bottom }) {
          Column().width('100%').height('100%').backgroundColor('#66000000')
            .onClick(() => this.pageRecord.dismissEmbeddedSheet())
          Scroll() {
            DMPSheetContent({
              title: this.pageRecord.embeddedSheet.title ?? '',
              menuArray: this.pageRecord.embeddedSheet.items?.map((item: string, index: number) =>
                new ListMenu(index, item, this.pageRecord.embeddedSheet?.color)) ?? [],
              onItemClick: (index: number) => this.pageRecord.dismissEmbeddedSheet(index),
              onCancel: () => this.pageRecord.dismissEmbeddedSheet()
            })
          }.width('100%').constraintSize({ maxHeight: '100%' })
        }.width('100%').height('100%')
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
      } else if (!this.app.embeddedHost && this.pageRecord && DMPAppManager.sharedInstance().showCapsule) {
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
    const actionSheetController = this.pageRecord.actionSheetController ?? new ActionSheetController()
    this.pageRecord.actionSheetController = actionSheetController
    this.pageRecord.actionSheetController.setOnShowCallback((data) => {
      if (this.app.embeddedHost) {
        this.pageRecord.embeddedSheet = data
        return
      }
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
