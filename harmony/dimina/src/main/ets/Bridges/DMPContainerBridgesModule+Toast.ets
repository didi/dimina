import promptAction from '@ohos.promptAction';
import { DMPMap } from '../Utils/DMPMap';
import { DMPContainerBridgesModule } from './DMPContainerBridgesModule';
import { DMPBridgeCallback } from './DMPTSUtil';
import { BusinessError } from '@kit.BasicServicesKit';
import { deviceInfo } from '@kit.BasicServicesKit';

export class DMPContainerBridgesModuleToast extends DMPContainerBridgesModule {
  toastId: number = 0;

  getExportMethods(): string[] {
    return ['showToast', 'hideToast'];
  }

  private dismissActiveLoading(webViewId?: number) {
    const target = webViewId && webViewId > 0 ? this.app?.navigatorManager?.getPageRecordById(webViewId) : undefined
    const record = this.app?.embeddedHost && webViewId && webViewId > 0 ?
      target : target ?? this.app?.navigatorManager?.getActivePageRecord?.()
    if (record) {
      record.isShowLoading = false;
      record.showLoadingMask = false;
      if (this.app?.embeddedHost) record.clearEmbeddedToast()
    }
    return record
  }

  showToast(data: DMPMap, callback: DMPBridgeCallback, webViewId?: number) {
    const rawDuration = data.getNumber('duration');
    const duration: number = typeof rawDuration === 'number' && Number.isFinite(rawDuration) && rawDuration >= 0
      ? rawDuration
      : 1500;
    const title: string = data.getString('title') ?? '';

    const record = this.dismissActiveLoading(webViewId)
    if (this.app?.embeddedHost) {
      if (!record) {
        this.invokeFailureCallback(callback, null, 'showToast:fail page not found')
        return
      }
      record.showEmbeddedToast(title, duration, data.getBoolean('mask') ?? false)
      this.invokeSuccessCallback(callback, new DMPMap({ 'errMsg': 'showToast:ok' }))
      return
    }

    if (deviceInfo.sdkApiVersion >= 18) {
      promptAction.openToast({
        message: title,
        duration: duration,
        alignment: Alignment.Center,
      }).then((toastId: number) => {
        this.toastId = toastId;
        this.invokeSuccessCallback(callback, new DMPMap({ 'errMsg': 'showToast:ok' }))
      }).catch((error: BusinessError) => {
        this.invokeFailureCallback(callback, null, error.message)
      })
    } else {
      promptAction.showToast({
        message: title,
        duration: duration,
        alignment: Alignment.Center,
      })
      this.invokeSuccessCallback(callback, new DMPMap({ 'errMsg': 'showToast:ok' }))
    }
  }

  hideToast(_data: DMPMap, callback: DMPBridgeCallback, webViewId?: number) {
    this.dismissActiveLoading(webViewId);
    if (deviceInfo.sdkApiVersion >= 18) {
      try {
        if (this.toastId) {
          promptAction.closeToast(this.toastId);
          this.toastId = 0;
        }
        this.invokeSuccessCallback(callback, new DMPMap({ 'errMsg': 'hideToast:ok' }))
      } catch (error) {
        this.invokeFailureCallback(callback, null, error.message)
      }
    } else {
      this.invokeSuccessCallback(callback, new DMPMap({ 'errMsg': 'hideToast:ok' }))
    }
  }
}


