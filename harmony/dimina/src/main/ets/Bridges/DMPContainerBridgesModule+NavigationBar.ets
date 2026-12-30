import { DMPPageStyle } from '../DPages/DMPPageStyle';
import { DMPLogger } from '../EventTrack/DMPLogger';
import { Tags } from '../EventTrack/Tags';
import { DMPMap } from '../Utils/DMPMap';
import { DMPContainerBridgesModule } from './DMPContainerBridgesModule';

import { DMPBridgeCallback } from './DMPTSUtil';
import { DMPAppManager } from '../DApp/DMPAppManager';
import { DMPApp } from '../DApp/DMPApp';
import { DMPWindowUtil } from '../Utils/DMPWindowUtils';

export class DMPContainerBridgesModuleNavigationBar extends DMPContainerBridgesModule {
  getExportMethods(): string[] {
    return ['setNavigationBarTitle', 'setNavigationBarColor', 'setNavigationTitleColor', 'showNavigationBar',
      'hideNavigationBar', 'showNavigationBarLoading', 'hideNavigationBarLoading', 'hideHomeButton',
      'miniapp.showStatusBar', 'miniapp.hideStatusBar',
      'enableAlertBeforeUnload', 'disableAlertBeforeUnload'];
  }

  async dispatchStatusBar(method: string, callback: DMPBridgeCallback, webViewId: number): Promise<void> {
    const page = this.app.navigatorManager.getPageRecordById(webViewId)
    if (!page) {
      this.invokeFailureCallback(callback, null, method + ':fail page not found')
      return
    }
    try {
      if (!this.app.embeddedHost) await DMPWindowUtil.statusBar.setVisible(page, method === 'miniapp.showStatusBar')
    } catch (error) {
      this.invokeFailureCallback(callback, null, method + ':fail ' + (error as Error).message)
      return
    }
    this.invokeSuccessCallback(callback, new DMPMap({ errMsg: method + ':ok' }))
  }

  setNavigationBarTitle(data: DMPMap, callback: DMPBridgeCallback, webViewId: number) {
    const title: string = data.get('title');
    const navStyle =
      DMPMap.createFromDMPMap(this.app.navigatorManager.getPageRecordById(webViewId)?.pageStyle?.navStyle)
    navStyle.set('navigationBarTitleText', title)
    this.app.navigatorManager.getPageRecordById(webViewId)!.pageStyle =
      new DMPPageStyle(navStyle ?? new DMPMap(), this.app.appIndex)
    this.invokeSuccessCallback(callback, null)
  }

  setNavigationBarColor(data: DMPMap, callback: DMPBridgeCallback, webViewId: number) {
    const frontColor: string = data.get("frontColor")
    const backgroundColor: string = data.get('backgroundColor');
    const navStyle =
      DMPMap.createFromDMPMap(this.app.navigatorManager.getPageRecordById(webViewId)!.pageStyle?.navStyle)
    navStyle.set("navigationBarTextStyle", (frontColor === "white" || frontColor === "#ffffff") ? "white" : "black")
    navStyle.set('navigationBarBackgroundColor', backgroundColor)
    this.app.navigatorManager.getPageRecordById(webViewId)!.pageStyle =
      new DMPPageStyle(navStyle ?? new DMPMap(), this.app.appIndex)
    if (DMPAppManager.sharedInstance().getPresentedApp() === this.app &&
      !this.app.navigatorManager.isRetainedInBackground && this.app.currentWebViewId === webViewId) {
      DMPWindowUtil.setWindowBarDarkMode(DMPApp.entryContext.getContext(),
        this.app.navigatorManager.getPageRecordById(webViewId)!.pageStyle!.isStatusBarDarkMode())
    }
    DMPLogger.d(Tags.BRIDGE, 'navStyle=' + navStyle.toStr())
    this.invokeSuccessCallback(callback, null)
  }

  setNavigationTitleColor(data: DMPMap, callback: DMPBridgeCallback, webViewId: number) {
    let titleColor: string = data.get('titleColor');
    const navStyle =
      DMPMap.createFromDMPMap(this.app.navigatorManager.getPageRecordById(webViewId)!.pageStyle?.navStyle)
    navStyle.set('navigationBarTextColor', titleColor)
    this.app.navigatorManager.getPageRecordById(webViewId)!.pageStyle =
      new DMPPageStyle(navStyle ?? new DMPMap(), this.app.appIndex)
    this.invokeSuccessCallback(callback, null)
  }

  showNavigationBar(data: DMPMap, callback: DMPBridgeCallback, webViewId: number) {
    const navStyle =
      DMPMap.createFromDMPMap(this.app.navigatorManager.getPageRecordById(webViewId)!.pageStyle?.navStyle)
    navStyle.set('isHide', false)
    this.app.navigatorManager.getPageRecordById(webViewId)!.pageStyle =
      new DMPPageStyle(navStyle ?? new DMPMap(), this.app.appIndex)
    this.invokeSuccessCallback(callback, null)
  }

  hideNavigationBar(data: DMPMap, callback: DMPBridgeCallback, webViewId: number) {
    const navStyle =
      DMPMap.createFromDMPMap(this.app.navigatorManager.getPageRecordById(webViewId)!.pageStyle?.navStyle)
    navStyle.set('isHide', true)
    this.app.navigatorManager.getPageRecordById(webViewId)!.pageStyle =
      new DMPPageStyle(navStyle ?? new DMPMap(), this.app.appIndex)
    this.invokeSuccessCallback(callback, null)
  }

  // 微信语义：仅支持隐藏，无对应的显示 API；隐藏后该页面实例生命周期内不再恢复
  hideHomeButton(data: DMPMap, callback: DMPBridgeCallback, webViewId: number) {
    // 页面销毁 / reLaunch 清栈后的迟到调用按 fail 返回，不崩容器
    const record = this.app.navigatorManager.getPageRecordById(webViewId)
    if (!record) {
      this.invokeFailureCallback(callback, null, 'hideHomeButton:fail page not found')
      return
    }
    const navStyle = DMPMap.createFromDMPMap(record.pageStyle?.navStyle)
    navStyle.set('hideHomeButton', true)
    record.pageStyle = new DMPPageStyle(navStyle ?? new DMPMap(), this.app.appIndex)
    this.invokeSuccessCallback(callback, null)
  }

  showNavigationBarLoading(data: DMPMap, callback: DMPBridgeCallback, webViewId: number) {
    const record = this.app.navigatorManager.getPageRecordById(webViewId)
    if (!record) {
      this.invokeFailureCallback(callback, null, 'showNavigationBarLoading:fail page not found')
      return
    }
    const navStyle = DMPMap.createFromDMPMap(record.pageStyle?.navStyle)
    navStyle.set('navigationBarLoading', true)
    record.pageStyle = new DMPPageStyle(navStyle ?? new DMPMap(), this.app.appIndex)
    this.invokeSuccessCallback(callback, new DMPMap({ errMsg: 'showNavigationBarLoading:ok' }))
  }

  hideNavigationBarLoading(data: DMPMap, callback: DMPBridgeCallback, webViewId: number) {
    const record = this.app.navigatorManager.getPageRecordById(webViewId)
    if (!record) {
      this.invokeFailureCallback(callback, null, 'hideNavigationBarLoading:fail page not found')
      return
    }
    const navStyle = DMPMap.createFromDMPMap(record.pageStyle?.navStyle)
    navStyle.set('navigationBarLoading', false)
    record.pageStyle = new DMPPageStyle(navStyle ?? new DMPMap(), this.app.appIndex)
    this.invokeSuccessCallback(callback, new DMPMap({ errMsg: 'hideNavigationBarLoading:ok' }))
  }

  enableAlertBeforeUnload(data: DMPMap, callback: DMPBridgeCallback, webViewId: number) {
    const rawMessage: Object | undefined = data.get('message')
    if (typeof rawMessage !== 'string' || rawMessage.length === 0) {
      this.invokeFailureCallback(callback, new DMPMap({ errMsg: 'enableAlertBeforeUnload:fail parameter.message should be String' }), 'parameter.message should be String')
      return
    }
    const record = this.app.navigatorManager.getPageRecordById(webViewId)
    if (!record) {
      this.invokeFailureCallback(callback, null, 'enableAlertBeforeUnload:fail page not found')
      return
    }
    record.alertBeforeUnloadMessage = rawMessage
    this.invokeSuccessCallback(callback, new DMPMap({ errMsg: 'enableAlertBeforeUnload:ok' }))
  }

  disableAlertBeforeUnload(data: DMPMap, callback: DMPBridgeCallback, webViewId: number) {
    const record = this.app.navigatorManager.getPageRecordById(webViewId)
    if (!record) {
      this.invokeFailureCallback(callback, null, 'disableAlertBeforeUnload:fail page not found')
      return
    }
    record.alertBeforeUnloadMessage = null
    this.invokeSuccessCallback(callback, new DMPMap({ errMsg: 'disableAlertBeforeUnload:ok' }))
  }
}



