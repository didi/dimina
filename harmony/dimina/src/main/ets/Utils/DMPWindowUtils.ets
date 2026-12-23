import window from '@ohos.window';
import { BusinessError } from '@kit.BasicServicesKit';
import { DMPLogger } from '../EventTrack/DMPLogger';
import { DMPPageRecord } from '../Navigator/DMPPageRecord';

// NavDestination 共用宿主主窗口。串行执行窗口操作，防止迟到的隐藏请求覆盖后续页面。
class DMPStatusBar {
  private owner?: Object
  private page?: DMPPageRecord
  private mainWindow?: window.Window
  private hostVisible: boolean = true
  private pending: Promise<void> = Promise.resolve()

  private enqueue(action: () => Promise<void>): Promise<void> {
    const result = this.pending.then(action)
    this.pending = result.catch((error: Error): void => {
      DMPLogger.e('DMPStatusBar', error.message)
    })
    return result
  }

  showPage(owner: Object, stage: window.WindowStage, page: DMPPageRecord): Promise<void> {
    return this.enqueue(async (): Promise<void> => {
      const mainWindow = stage.getMainWindowSync()
      if (this.mainWindow !== mainWindow) {
        this.hostVisible = mainWindow.getWindowAvoidArea(window.AvoidAreaType.TYPE_SYSTEM).topRect.height > 0
        this.mainWindow = mainWindow
      }
      this.owner = owner
      this.page = page
      await mainWindow.setSpecificSystemBarEnabled('status', this.isVisible(page))
    })
  }

  selectTab(previousId: number, page: DMPPageRecord): Promise<void> {
    return this.enqueue(async (): Promise<void> => {
      if (!this.mainWindow || this.page?.appIndex !== page.appIndex || this.page?.webViewId !== previousId) return
      this.page = page
      await this.mainWindow.setSpecificSystemBarEnabled('status', this.isVisible(page))
    })
  }

  setVisible(page: DMPPageRecord, visible: boolean): Promise<void> {
    return this.enqueue(async (): Promise<void> => {
      if (this.mainWindow && this.page === page) {
        await this.mainWindow.setSpecificSystemBarEnabled('status', visible)
      }
      page.statusBarVisible = visible
    })
  }

  hidePage(owner: Object): Promise<void> {
    return this.enqueue(async (): Promise<void> => {
      if (this.owner !== owner || !this.mainWindow) return
      const mainWindow = this.mainWindow
      this.owner = undefined
      this.page = undefined
      this.mainWindow = undefined
      await mainWindow.setSpecificSystemBarEnabled('status', this.hostVisible)
    })
  }

  private isVisible(page: DMPPageRecord): boolean {
    return page.statusBarVisible ?? (page.pageStyle?.navStyle.get('showStatusBar') !== false)
  }
}

/**
 * 修改状态栏颜色
 */
export class DMPWindowUtil {
  static readonly statusBar: DMPStatusBar = new DMPStatusBar()

  public static getWindowBottomSafeArea(windowStage: window.WindowStage, bottomSafeArea: boolean): number {
    let bottomSafeHeight = -1;
    if (!bottomSafeArea) {
      bottomSafeHeight = 0
      return bottomSafeHeight
    }
    bottomSafeHeight = DMPWindowUtil.getBottomSafeArea(windowStage)
    return bottomSafeHeight
  }

  public static setWindowBarDarkMode(context: Context, isDark: boolean) {
    let windowClass: window.Window | undefined = undefined;
    try {
      window.getLastWindow(context, (err: BusinessError, data) => {
        const errCode: number = err.code
        if (errCode) {
          DMPLogger.e('', 'Failed to obtain the top window. Cause: ' + JSON.stringify(err));
          return
        }
        windowClass = data

        if (windowClass) {

          let properties: window.SystemBarProperties = {
            statusBarColor: '#00ffffff',
            navigationBarColor: '#00ffffff',
            //以下两个属性从API Version8开始支持
            statusBarContentColor: isDark ? '#000000' : '#ffffff',
            navigationBarContentColor: '#ffffff'
          }
          windowClass.setWindowSystemBarProperties(properties, (err: BusinessError) => {
            const errCode: number = err.code;
            if (errCode) {
              DMPLogger.e('', 'Failed to set the system bar properties. Cause: ' + JSON.stringify(err));
              return;
            }
            DMPLogger.i('', 'Succeeded in setting the system bar properties.');
          })
        }

      })
    } catch (e) {
    }
  }

  /**
   * 系统返回的单位应该是px
   *
   * @param _windowStage
   * @returns
   */
  public static getBottomSafeArea(_windowStage: window.WindowStage): number {
    let windowClass: window.Window = _windowStage.getMainWindowSync(); // 获取应用主窗口
    // 2. 获取布局避让遮挡的区域
    let type = window.AvoidAreaType.TYPE_NAVIGATION_INDICATOR; // 以导航条避让为例
    let avoidArea = windowClass.getWindowAvoidArea(type);
    return avoidArea.bottomRect.height; // 获取到导航条区域的高度
  }

  /**
   * 系统返回的单位应该是px
   *
   * @param _windowStage
   * @returns
   */
  public static getTopSafeArea(_windowStage: window.WindowStage): number {
    let windowClass: window.Window = _windowStage.getMainWindowSync(); // 获取应用主窗口
    // 2. 获取布局避让遮挡的区域
    let type = window.AvoidAreaType.TYPE_SYSTEM; // 以导航条避让为例

    let avoidAreaTop = windowClass.getWindowAvoidArea(type);
    const heightTop = avoidAreaTop.topRect.height; // 获取到导航条区域的高度
    DMPLogger.d("DMPPage", "system height top ->" + heightTop)

    return heightTop
  }
}
