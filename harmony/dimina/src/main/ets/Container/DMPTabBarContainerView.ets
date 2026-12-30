import { DMPMap } from '../Utils/DMPMap'
import { DMPWindowUtil } from '../Utils/DMPWindowUtils'
import { DMPRetainedTabState } from '../Navigator/DMPNavigatorManager'
import { DMPTabBar } from '../Components/DMPTabBar'
import { DMPTabBarConfig, DMPTabBarItem } from '../Bundle/Model/DMPBundleAppConfigNext'
import { DMPPageContainer } from '../DPages/DMPPageContainer'
import { DMPApp } from '../DApp/DMPApp'
import { DMPAppManager } from '../DApp/DMPAppManager'
import { DMPLogger } from '../EventTrack/DMPLogger'
import { Tags } from '../EventTrack/Tags'
import { DMPPageRecord } from '../Navigator/DMPPageRecord'
import { DMPChannelProxyNext } from '../Service/DMPChannelProxyNext'

/**
 * TabBar container that manages multiple tab pages simultaneously
 * Similar to iOS DMPTabBarContainerViewController and Android multi-WebView approach
 */
@Component
export struct DMPTabBarContainerView {
  @Prop appIndex: number
  private app: DMPApp | undefined = undefined
  @State tabBarConfig: DMPTabBarConfig | undefined = undefined
  @State selectedIndex: number = 0
  @State tabBarVisible: boolean = true
  @State badges: string[] = []
  @State redDots: boolean[] = []
  // Use Map to track loaded tab pages (index -> DMPPageRecord)
  @State tabPageRecords: Map<number, DMPPageRecord> = new Map()

  private readonly switchListener = (data: ESObject): void => {
    if (data['appIndex'] !== this.appIndex) return

    const targetPath: string = data['pagePath']
    // 由 DMPNavigator.switchTab 计算：旧 tab 是否之前就是可见页面
    // (栈顶若是 navigateTo 推入页面，旧 tab 已被 onHide 过，不应再触发)
    const wasPrevTabVisible: boolean = data['wasPrevTabVisible'] !== false
    DMPLogger.d(Tags.TABBAR, `Received tabbar_switch_webview event for path: ${targetPath}, wasPrevTabVisible=${wasPrevTabVisible}`)

    // Find the index of the target tab
    if (this.tabBarConfig) {
      const index = this.tabBarConfig.list.findIndex(item => item.pagePath === targetPath)
      if (index >= 0) {
        DMPLogger.d(Tags.TABBAR, `Switching to tab index: ${index}`)
        this.handleTabSelected(index, wasPrevTabVisible)
      } else {
        DMPLogger.e(Tags.TABBAR, `Tab path not found in config: ${targetPath}`)
      }
    }
  }
  private readonly apiListener = (data: ESObject): void => {
    if (data.get('appIndex') === this.appIndex) this.handleTabBarApiEvent(data)
  }

  private readonly captureState = (): void => {
    const manager = this.app?.navigatorManager
    if (!manager || manager.isEmpty()) return
    const state = new DMPRetainedTabState()
    state.config = this.tabBarConfig
    state.selectedIndex = this.selectedIndex
    state.visible = this.tabBarVisible
    state.badges = this.badges
    state.redDots = this.redDots
    state.records = this.tabPageRecords
    manager.retainedTabState = state
  }

  aboutToDisappear() {
    getContext(this).eventHub.off('tabbar_switch_webview', this.switchListener)
    getContext(this).eventHub.off('tabbar_api', this.apiListener)
    const manager = this.app?.navigatorManager
    if (manager?.captureTabState === this.captureState) {
      this.captureState()
      manager.captureTabState = undefined
    }
    if (manager?.isEmpty()) manager.clearCurrentTabWebViewId()
  }

  /**
   * 将沙盒绝对路径包成 file:// URI。
   * ArkUI Image 如果直接拿到 `/data/...` 这种裸绝对路径，会按 HAP rawfile 走，
   * 报 "GetAsset failed"；包成 `file:///data/...` 才会走文件系统。
   */
  private toFileUri(absolutePath: string): string {
    if (absolutePath.startsWith('file://')) {
      return absolutePath
    }
    if (absolutePath.startsWith('/')) {
      return `file://${absolutePath}`
    }
    return `file:///${absolutePath}`
  }

  /**
   * 将一个 tab 图标路径解析为 ArkUI Image 可加载的绝对 file:// URI。
   * 规则：
   *   - 空 / 协议化 URL（http / https / file / data）→ 原样返回
   *   - /<appId>/...（编译器输出，对应 sandbox 中相同子路径）→ ${jsAppDir} 拼接后包成 file://
   *   - /  开头但不属于上面情况 → 包成 file://（视为绝对文件系统路径）
   *   - 其它（相对路径，老配置或手填）→ 拼到 ${jsAppDir}/main/ 下并包成 file://
   */
  private resolveBundleAssetPath(rawPath: string | undefined): string | undefined {
    if (!rawPath || rawPath.length === 0) {
      return rawPath
    }
    if (rawPath.startsWith('http://') || rawPath.startsWith('https://')
      || rawPath.startsWith('file://') || rawPath.startsWith('data:')) {
      return rawPath
    }
    if (!this.app) {
      return rawPath
    }
    const appId = this.app.bundleManager.getBundleInfo().appId
    const jsAppDir = this.app.bundleManager.getCurrentJSAppDir()
    const appIdPrefix = `/${appId}/`
    if (rawPath.startsWith(appIdPrefix)) {
      return this.toFileUri(`${jsAppDir}/${rawPath.substring(appIdPrefix.length)}`)
    }
    if (rawPath.startsWith('/')) {
      return this.toFileUri(rawPath)
    }
    return this.toFileUri(`${jsAppDir}/main/${rawPath}`)
  }

  /**
   * 把 tabBar.list 中每个 item 的 iconPath / selectedIconPath 解析为可加载路径。
   * 解析后直接写回 item（resolveBundleAssetPath 幂等，多次调用不会重复添加前缀）。
   */
  private resolveTabBarIconPaths() {
    if (!this.tabBarConfig || !this.tabBarConfig.list) {
      return
    }
    for (const item of this.tabBarConfig.list) {
      const resolvedIcon = this.resolveBundleAssetPath(item.iconPath)
      if (resolvedIcon !== item.iconPath) {
        item.iconPath = resolvedIcon
      }
      const resolvedSelected = this.resolveBundleAssetPath(item.selectedIconPath)
      if (resolvedSelected !== item.selectedIconPath) {
        item.selectedIconPath = resolvedSelected
      }
    }
    DMPLogger.d(Tags.TABBAR, `Resolved tabBar icon paths under ${this.app?.bundleManager?.getCurrentJSAppDir()}`)
  }

  aboutToAppear() {
    // Get app and tabBar config
    this.app = DMPAppManager.sharedInstance().getApp(this.appIndex)
    if (!this.app) {
      DMPLogger.e(Tags.TABBAR, 'App not found in TabBarContainer')
      return
    }

    const retained = this.app.navigatorManager.retainedTabState
    if (retained) {
      this.tabBarConfig = retained.config
      this.selectedIndex = retained.selectedIndex
      this.tabBarVisible = retained.visible
      this.badges = retained.badges
      this.redDots = retained.redDots
      this.tabPageRecords = retained.records
    } else {
      this.tabBarConfig = this.app.bundleManager.getJsAppModuleConfig()?.tabBar
      if (!this.tabBarConfig || !this.tabBarConfig.list) {
        DMPLogger.e(Tags.TABBAR, 'TabBar config not found')
        return
      }

      // Initialize badges and redDots arrays
      const listLength = this.tabBarConfig.list.length
      this.badges = new Array<string>(listLength).fill('')
      this.redDots = new Array<boolean>(listLength).fill(false)

      // 把 list 中的 iconPath / selectedIconPath 解析为沙盒中真实的 static 文件绝对路径
      // 编译器输出形如 /<appId>/main/static/<prefix>_<file>，需要换成 ${jsAppDir}/main/static/...
      // 才能被 ArkUI Image 加载
      this.resolveTabBarIconPaths()

      // Determine initial tab index
      this.determineInitialTabIndex()

      // Load only the initial tab page (lazy load others on demand)
      this.loadTabPageAtIndex(this.selectedIndex)
    }

    const initialPageRecord = this.tabPageRecords.get(this.selectedIndex)
    if (initialPageRecord) {
      this.app.navigatorManager.setCurrentTabWebViewId(initialPageRecord.webViewId)
    }

    // Listen to switchTab events from JS API
    this.app.navigatorManager.captureTabState = this.captureState
    getContext(this).eventHub.on('tabbar_switch_webview', this.switchListener)

    // Listen to tabbar API events (setTabBarStyle, setTabBarItem, showTabBar, hideTabBar, etc.)
    getContext(this).eventHub.on('tabbar_api', this.apiListener)
    this.app.navigatorManager.pendingTabBarEvents.splice(0).forEach((data: DMPMap): void => this.handleTabBarApiEvent(data))

    DMPLogger.d(Tags.TABBAR, `TabBarContainer initialized. Initial tab loaded: ${this.selectedIndex}`)
  }

  /**
   * Handle tabbar API events from bridge module
   */
  private handleTabBarApiEvent(data: ESObject) {
    const type: string = data.get('type')
    DMPLogger.d(Tags.TABBAR, `Received tabbar_api event: ${type}`)

    switch (type) {
      case 'setTabBarStyle':
        this.handleSetTabBarStyle(data)
        break
      case 'setTabBarItem':
        this.handleSetTabBarItem(data)
        break
      case 'showTabBar':
        this.tabBarVisible = true
        break
      case 'hideTabBar':
        this.tabBarVisible = false
        break
      case 'setTabBarBadge':
        this.handleSetTabBarBadge(data)
        break
      case 'removeTabBarBadge':
        this.handleRemoveTabBarBadge(data)
        break
      case 'showTabBarRedDot':
        this.handleShowTabBarRedDot(data)
        break
      case 'hideTabBarRedDot':
        this.handleHideTabBarRedDot(data)
        break
    }
  }

  private handleSetTabBarStyle(data: ESObject) {
    if (!this.tabBarConfig) return

    const color: string | undefined = data.get('color')
    const selectedColor: string | undefined = data.get('selectedColor')
    const backgroundColor: string | undefined = data.get('backgroundColor')

    // Create a new config object to trigger @State change
    const newConfig: DMPTabBarConfig = {
      color: color ?? this.tabBarConfig.color,
      selectedColor: selectedColor ?? this.tabBarConfig.selectedColor,
      backgroundColor: backgroundColor ?? this.tabBarConfig.backgroundColor,
      borderStyle: this.tabBarConfig.borderStyle,
      list: this.tabBarConfig.list
    }
    this.tabBarConfig = newConfig
    DMPLogger.d(Tags.TABBAR, `TabBar style updated`)
  }

  private handleSetTabBarItem(data: ESObject) {
    if (!this.tabBarConfig) return

    const index: number = data.get('index')
    if (index < 0 || index >= this.tabBarConfig.list.length) return

    const oldItem = this.tabBarConfig.list[index]
    const text: string | undefined = data.get('text')
    const iconPath: string | undefined = data.get('iconPath')
    const selectedIconPath: string | undefined = data.get('selectedIconPath')

    const newItem: DMPTabBarItem = {
      pagePath: oldItem.pagePath,
      text: text ?? oldItem.text,
      iconPath: iconPath !== undefined ? this.resolveBundleAssetPath(iconPath) : oldItem.iconPath,
      selectedIconPath: selectedIconPath !== undefined ? this.resolveBundleAssetPath(selectedIconPath) : oldItem.selectedIconPath,
    }

    const newList = [...this.tabBarConfig.list]
    newList[index] = newItem

    // Create a new config object to trigger @State change
    const updatedConfig: DMPTabBarConfig = {
      color: this.tabBarConfig.color,
      selectedColor: this.tabBarConfig.selectedColor,
      backgroundColor: this.tabBarConfig.backgroundColor,
      borderStyle: this.tabBarConfig.borderStyle,
      list: newList
    }
    this.tabBarConfig = updatedConfig
    DMPLogger.d(Tags.TABBAR, `TabBar item ${index} updated`)
  }

  private handleSetTabBarBadge(data: ESObject) {
    const index: number = data.get('index')
    const text: string = data.get('text')
    if (index >= 0 && index < this.badges.length) {
      this.badges[index] = text
      // Setting badge clears red dot
      this.redDots[index] = false
    }
  }

  private handleRemoveTabBarBadge(data: ESObject) {
    const index: number = data.get('index')
    if (index >= 0 && index < this.badges.length) {
      this.badges[index] = ''
    }
  }

  private handleShowTabBarRedDot(data: ESObject) {
    const index: number = data.get('index')
    if (index >= 0 && index < this.redDots.length) {
      this.redDots[index] = true
      // Setting red dot clears badge
      this.badges[index] = ''
    }
  }

  private handleHideTabBarRedDot(data: ESObject) {
    const index: number = data.get('index')
    if (index >= 0 && index < this.redDots.length) {
      this.redDots[index] = false
    }
  }

  /**
   * Determine which tab should be initially selected
   */
  private determineInitialTabIndex() {
    if (!this.tabBarConfig || !this.app) return

    const currentPath = this.app.navigatorManager.getCurNavigator()?.getNavigator().getCurrentPagePath()
    if (currentPath) {
      const index = this.tabBarConfig.list.findIndex(item => item.pagePath === currentPath)
      if (index >= 0) {
        this.selectedIndex = index
        DMPLogger.d(Tags.TABBAR, `Initial tab index set to: ${index}`)
        return
      }
    }

    // Default to first tab
    this.selectedIndex = 0
    DMPLogger.d(Tags.TABBAR, `Initial tab index defaulting to: 0`)
  }

  /**
   * Load a tab page at the specified index (lazy loading)
   * Only creates the page record if it hasn't been loaded yet
   * Note: Tab pages are NOT added to navigator stack - they're managed here
   */
  private loadTabPageAtIndex(index: number) {
    if (!this.tabBarConfig || !this.app || index >= this.tabBarConfig.list.length) {
      DMPLogger.e(Tags.TABBAR, `Invalid tab index: ${index}`)
      return
    }

    // Check if already loaded in our local map
    if (this.tabPageRecords.has(index)) {
      DMPLogger.d(Tags.TABBAR, `Tab ${index} already loaded, skipping`)
      return
    }

    const navigator = this.app.navigatorManager.getCurNavigator()
    if (!navigator) {
      DMPLogger.e(Tags.TABBAR, 'Navigator not found')
      return
    }

    const pagePath = this.tabBarConfig.list[index].pagePath

    // Reuse existing page record from navigator stack (initial tab already created by preLoadPage)
    const existingRecord = navigator.getNavigator().findPageRecordByPath(pagePath)
    if (existingRecord) {
      this.tabPageRecords.set(index, existingRecord)
      DMPLogger.d(Tags.TABBAR, `Reused existing page record for tab ${index}: ${pagePath}, webViewId: ${existingRecord.webViewId}`)
      return
    }

    // Create new page record for this tab (not added to stack)
    DMPLogger.d(Tags.TABBAR, `Creating new page record for tab ${index}: ${pagePath}`)
    const pageRecord = navigator.getNavigator().createPageRecordForTab(pagePath)

    // Store in map (tab pages are managed here, not in navigator stack)
    this.tabPageRecords.set(index, pageRecord)
    DMPLogger.d(Tags.TABBAR, `Tab ${index} loaded. Total loaded tabs: ${this.tabPageRecords.size}`)
  }

  /**
   * Handle tab selection
   *
   * @param index 目标 tab 索引
   * @param wasPrevTabVisible 旧 tab 是否之前就是可见页面：
   *   - true（默认）：用户在 tab 页面上点击切换 / 初始化场景
   *   - false：JS switchTab 来自 navigateTo 推入页面的上方，旧 tab 已 onHide 过
   */
  private handleTabSelected(index: number, wasPrevTabVisible: boolean = true) {
    if (!this.tabBarConfig || index >= this.tabBarConfig.list.length) {
      return
    }

    const targetPath = this.tabBarConfig.list[index].pagePath
    DMPLogger.d(Tags.TABBAR, `Tab selected: ${index}, path: ${targetPath}, wasPrevTabVisible=${wasPrevTabVisible}`)

    // Get previous tab's webViewId (if exists)
    const previousWebViewId = this.tabPageRecords.has(this.selectedIndex)
      ? this.tabPageRecords.get(this.selectedIndex)!.webViewId
      : -1

    // Lazy load the tab page if not already loaded
    this.loadTabPageAtIndex(index)

    // Get current tab's webViewId (must exist after loading)
    const currentPageRecord = this.tabPageRecords.get(index)
    if (!currentPageRecord) {
      DMPLogger.e(Tags.TABBAR, `Failed to get page record for tab ${index}`)
      return
    }

    // Update lifecycle: hide previous tab (if it was visible), show current tab
    if (this.app) {
      // 在触发 onHide/onShow 之前先更新 currentTabWebViewId，
      // 避免 lifecycle 内部再次访问 currentWebViewId 时拿到旧值
      this.app.navigatorManager.setCurrentTabWebViewId(currentPageRecord.webViewId)
      if (!this.app?.embeddedHost) DMPWindowUtil.statusBar.selectTab(previousWebViewId, currentPageRecord)
      const navigator = this.app.navigatorManager.getCurNavigator()
      if (navigator) {
        navigator.getNavigator().updateTabBarSelection(previousWebViewId, currentPageRecord.webViewId, wasPrevTabVisible)
      }
    }

    // Update selected index (this will trigger UI update via @State)
    this.selectedIndex = index
  }

  build() {
    Column() {
      // Stack of loaded tab pages (only selected one is visible)
      Stack() {
        // Iterate through the loaded tab pages in the Map
        ForEach(Array.from(this.tabPageRecords.entries()), (entry: [number, DMPPageRecord]) => {
          DMPPageContainer({
            appIndex: this.appIndex,
            webViewId: entry[1].webViewId,
            hideTabBar: true  // Hide TabBar in individual pages (container shows it)
          })
            .visibility(entry[0] === this.selectedIndex ? Visibility.Visible : Visibility.None)
            .zIndex(entry[0] === this.selectedIndex ? 1 : 0)
        }, (entry: [number, DMPPageRecord]) => `tab_${entry[0]}_${entry[1].webViewId}`)
      }
      .layoutWeight(1)
      .width('100%')

      // TabBar at container level
      if (this.tabBarConfig && this.tabBarVisible) {
        DMPTabBar({
          selectedIndex: this.selectedIndex,
          tabBarConfig: this.tabBarConfig,
          badges: this.badges,
          redDots: this.redDots,
          onTabSelected: (index: number) => {
            this.handleTabSelected(index)
            const tabItem = this.tabBarConfig?.list?.[index]
            const currentRecord = this.tabPageRecords.get(index)
            if (this.app && tabItem && currentRecord) {
              const msg = new DMPMap({
                type: 'onTabItemTap',
                body: {
                  bridgeId: currentRecord.webViewId,
                  index,
                  pagePath: tabItem.pagePath,
                  text: tabItem.text ?? ''
                }
              })
              DMPChannelProxyNext.ContainerToService(msg, this.app.appIndex)
            }
          }
        })
      }
    }
    .width('100%')
    .height('100%')
  }
}
