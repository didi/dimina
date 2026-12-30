import { DMPMap } from '../Utils/DMPMap'
import { DMPTabBarConfig } from '../Bundle/Model/DMPBundleAppConfigNext'
import { DMPApp } from '../DApp/DMPApp';
import { DMPLogger } from '../EventTrack/DMPLogger';
import { Tags } from '../EventTrack/Tags';
import { DMPStack } from '../Utils/DMPStack';
import { DMPNavigatorDelegate } from './DMPNavigatorDelegate';
import { DMPPageRecord } from './DMPPageRecord';
import { DMPPageLifecycle, DMPPageLifecycleLike } from '../DPages/DMPPageLifecycle';
import { dispatchesPageUnload, DMPPageStateTeardown } from './DMPPageStateTeardown';
import { DRouter } from './DRouter';

export type PopListener = (destroyRecord?: DMPPageRecord, currentRecord?: DMPPageRecord) => void;

export type DomReadyListener = () => void;

export class DMPRetainedTabState {
  config?: DMPTabBarConfig
  selectedIndex: number = 0
  visible: boolean = true
  badges: string[] = []
  redDots: boolean[] = []
  records: Map<number, DMPPageRecord> = new Map()
}

export class DMPNavigatorManager {
  private get router(): DRouter {
    return this.app?.router ?? DRouter.getInstance()
  }

  isRetainedInBackground: boolean = false
  retainedTabState?: DMPRetainedTabState
  captureTabState?: () => void
  pendingTabBarEvents: DMPMap[] = []

  hidePresentation(beforeDetach?: () => void): void {
    if (this.isRetainedInBackground) return
    this.captureTabState?.()
    const delegates = this._navigatorDelegateStack.data
    let count = 0
    delegates.forEach((delegate: DMPNavigatorDelegate) => {
      count += delegate.getNavigator().routerEntryCount()
    })
    if (count === 0) throw new Error('hideMiniProgram: host-managed pages must be hidden by the host')
    beforeDetach?.()
    this.webViewIdAndPageRecordMaps.forEach((record: DMPPageRecord) => { record.retainsNativeView = true })
    this.isRetainedInBackground = true
    this.router.popEntries(count, false, this.app?.embeddedHost ? this.app.appIndex : undefined)
  }

  resumePresentation(): boolean {
    if (!this.isRetainedInBackground) return false
    this._navigatorDelegateStack.data.forEach((delegate: DMPNavigatorDelegate) => {
      delegate.getNavigator().stacks.data.forEach((record: DMPPageRecord) => {
        if (!record.ownsRouterEntry) return
        this.router.build('onetravel://dimina/page')
          .putExtra('appIndex', record.appIndex)
          .putExtra('webViewId', record.webViewId)
          .putExtra('stackId', delegate.id)
          .setNavMode(0).start()
      })
    })
    this.isRetainedInBackground = false
    return true
  }

  //导航器记录
  private _navigatorDelegateStack: DMPStack<DMPNavigatorDelegate> = new DMPStack()
  //页面记录
  private globalPageRecordStack: DMPStack<DMPPageRecord> = new DMPStack();
  //预加载记录
  private preLoadWebViewIdAndPageRecordMaps: Map<number, DMPPageRecord> = new Map();
  //页面记录
  private webViewIdAndPageRecordMaps: Map<number, DMPPageRecord> = new Map();
  // TabBar 当前选中 tab 的 webViewId；非 tab 模式或未初始化时为 -1。
  // 因为非首个 tab 不进入 globalPageRecordStack，仅靠栈顶无法知道用户实际在看哪个 tab，
  // 这里由 DMPTabBarContainerView 在切换时同步更新。
  private _currentTabWebViewId: number = -1
  // Nullable only so tests can supply a Fake pageLifecycle without constructing a real
  // DMPApp (whose construction spins up a real DMPService/Worker - unsafe in a local unit
  // test). Every production call site still passes a real, non-null app; the two existing
  // reads below were already null-safe (`?.`) before this widened from a required DMPApp.
  app: DMPApp | null
  //页面销毁监控
  private popListeners: Set<PopListener> = new Set();
  // pageShow/pageHide only need the app index and target webViewId - they carry no
  // per-navigator state - so this dispatches independently of whether a navigator
  // delegate currently sits on the stack (unlike routing through getCurNavigator(),
  // which silently drops the page-level event whenever the stack is momentarily empty).
  private pageLifecycle: DMPPageLifecycleLike

  // pageLifecycle is injectable so tests can substitute a Fake and observe dispatch
  // without constructing a real DMPApp. Production call sites never pass either app as
  // null or a custom pageLifecycle - both only exist for DMPNavigatorManagerPageDispatch.test.ets.
  constructor(app: DMPApp | null, pageLifecycle?: DMPPageLifecycleLike) {
    this.app = app;
    if (pageLifecycle) {
      this.pageLifecycle = pageLifecycle
    } else if (app) {
      this.pageLifecycle = new DMPPageLifecycle(app)
    } else {
      throw new Error('DMPNavigatorManager requires either a real app or an injected pageLifecycle')
    }
  }

  findNavigatorByWebViewId(webViewId?: number): DMPNavigatorDelegate | undefined {
    if (!webViewId) {
      return undefined
    }
    for (let delegate of this._navigatorDelegateStack.data) {
      if (delegate.isContainsWebViewId(webViewId)) {
        return delegate;
      }
    }
    return undefined
  }

  getCurNavigator(): DMPNavigatorDelegate | undefined {
    return this._navigatorDelegateStack.peek()
  }

  navigationPageCount(): number {
    return this.globalPageRecordStack.size()
  }

  getTopPageRecord() {
    return this.globalPageRecordStack.peek()
  }

  setCurrentTabWebViewId(webViewId: number) {
    this._currentTabWebViewId = webViewId
  }

  clearCurrentTabWebViewId() {
    this._currentTabWebViewId = -1
  }

  getCurrentTabWebViewId(): number {
    return this._currentTabWebViewId
  }

  /**
   * 返回当前真实活动的页面记录：
   * - 栈高 > 1：栈顶是 navigateTo 推入的页面（在 tab 之上），返回栈顶
   * - 栈高 ≤ 1（仅初始 tab 或为空）+ TabBar 已选中某 tab：返回选中 tab 的记录
   * - 否则：回退栈顶（兼容非 tab 模式 / 初始化窗口）
   */
  getActivePageRecord(): DMPPageRecord | undefined {
    if (this.globalPageRecordStack.size() > 1) {
      return this.globalPageRecordStack.peek()
    }
    if (this._currentTabWebViewId >= 0) {
      const tabRecord = this.webViewIdAndPageRecordMaps.get(this._currentTabWebViewId)
      if (tabRecord) {
        return tabRecord
      }
    }
    return this.globalPageRecordStack.peek()
  }

  dispatchPageShow(webViewId: number) {
    this.pageLifecycle.onShow(webViewId)
  }

  dispatchPageHide(webViewId: number) {
    this.pageLifecycle.onHide(webViewId)
  }

  getPageRecordById(webViewId: number): DMPPageRecord | undefined {
    const record = this.webViewIdAndPageRecordMaps.get(webViewId);
    if (!record) {
      return this.preLoadWebViewIdAndPageRecordMaps.get(webViewId)
    }
    return record;
  }

  /**
   * 返回 webViewId 所属 navigator 当前的页面栈深度（栈深 1 = 该 navigator 的栈底页面）。
   * TabBar 页面不进入任何 navigator 的 _stacks（见 DMPNavigator.createPageRecordForTab），
   * 它们的箭头/首页按钮由 DMPPageTitle 按 isTabBarPage 单独排除；其余找不到所属 navigator
   * 的 webViewId 保守返回 >1，不误判为栈底。
   */
  getPageCountForWebViewId(webViewId: number): number {
    const navigator = this.findNavigatorByWebViewId(webViewId)
    return navigator ? navigator.getPageCount() : 2
  }

  count() {
    return this._navigatorDelegateStack.size()
  }

  isEmpty() {
    return this._navigatorDelegateStack.isEmpty()
  }

  clear(reason: DMPPageStateTeardown = DMPPageStateTeardown.Exit) {
    const unloadPages = dispatchesPageUnload(reason)
    this.webViewIdAndPageRecordMaps.forEach((record: DMPPageRecord) => {
      // 已弹栈的页面已从映射中移除，此处处理剩余的懒加载 Tab。
      if (unloadPages) this.pageLifecycle.onUnload(record.webViewId)
      record.retainsNativeView = false
      if (this.app?.embeddedHost) record.clearEmbeddedPrompts()
      record.webViewNodeController.dispose()
    })
    this.retainedTabState = undefined
    this.captureTabState = undefined
    this.pendingTabBarEvents = []
    this.isRetainedInBackground = false
    this._navigatorDelegateStack.clear();
    this.globalPageRecordStack.clear();
    this.webViewIdAndPageRecordMaps.clear()
    this.preLoadWebViewIdAndPageRecordMaps.clear()
    this._currentTabWebViewId = -1
  }

  closeAllNavigators(reason: DMPPageStateTeardown, animated: boolean = false) {
    const navigators = this._navigatorDelegateStack.data.slice().reverse()
    let routerEntryCount = 0
    navigators.forEach((navigatorDelegate) => {
      routerEntryCount += navigatorDelegate.getNavigator().routerEntryCount()
    })
    // All Dimina destinations are contiguous at the top of the shared NavPathStack.
    // Pop them in one operation so an actual close has exactly one transition and
    // leaves host/opener destinations below them untouched.
    if (!this.isRetainedInBackground) {
      this.router.popEntries(routerEntryCount, animated, this.app?.embeddedHost ? this.app.appIndex : undefined)
    }
    navigators.forEach((navigatorDelegate) => {
      navigatorDelegate.getNavigator().closeAllPages(reason)
    })
    while (!this._navigatorDelegateStack.isEmpty()) {
      this.popNavigator()
    }
    this.clear(reason)
    this.notifyPopListener()
  }

  pushNavigator(navigatorDelegate: DMPNavigatorDelegate): DMPNavigatorDelegate {
    DMPLogger.i(Tags.DMP_PAGE,
      `showStack  stackId->${navigatorDelegate.id}`)
    this.app?.showStack(navigatorDelegate.id)
    this._navigatorDelegateStack.push(navigatorDelegate)
    return navigatorDelegate;
  }

  //仅仅回退过程中当前navigator stack 为空被调用
  popNavigator(): DMPNavigatorDelegate | undefined {
    let navigatorDelegate = this._navigatorDelegateStack.pop()
    if (navigatorDelegate) {
      DMPLogger.i(Tags.DMP_PAGE,
        `hideStack  stackId->${navigatorDelegate?.id}`)
      this.app?.hideStack(navigatorDelegate?.id)
    }
    return navigatorDelegate;
  }

  //存储打开页面记录
  pushGlobalPageRecord(record: DMPPageRecord) {
    this.registerPageRecord(record)
    this.globalPageRecordStack.push(record)
  }

  private registerPageRecord(record: DMPPageRecord): void {
    const preloaded = this.preLoadWebViewIdAndPageRecordMaps.get(record.webViewId)
    if (preloaded) {
      record.pendingTabResource = preloaded.pendingTabResource
      this.preLoadWebViewIdAndPageRecordMaps.delete(record.webViewId)
    }
    this.webViewIdAndPageRecordMaps.set(record.webViewId, record)
  }

  //存储预加载记录
  pushGlobalPreLoadPageRecord(record: DMPPageRecord) {
    this.preLoadWebViewIdAndPageRecordMaps.set(record.webViewId, record)
  }

  // Register tab page record (only to Map, not to stack)
  // Tab pages are managed by TabBarContainerView, not in navigator stack
  registerTabPageRecord(record: DMPPageRecord) {
    this.registerPageRecord(record)
  }

  // Unregister tab page record from Map
  unregisterTabPageRecord(webViewId: number) {
    this.webViewIdAndPageRecordMaps.delete(webViewId)
  }

  popGlobalPageRecord() {
    const record = this.globalPageRecordStack.pop()
    if (record) {
      record.retainsNativeView = false
      if (this.app?.embeddedHost) record.clearEmbeddedPrompts()
      record.webViewNodeController.dispose()
      this.webViewIdAndPageRecordMaps.delete(record.webViewId)
    }
  }

  registerPopListener(listener: PopListener): void {
    if (!this.popListeners.has(listener)) {
      this.popListeners.add(listener);
    }
  }

  unregisterPopListener(listener: PopListener): void {
    this.popListeners.delete(listener)
  }

  //页面返回监控
  notifyPopListener() {
    for (let listener of this.popListeners) {
      const currentRecord = this.globalPageRecordStack.peek()
      listener(currentRecord)
    }
  }
}
