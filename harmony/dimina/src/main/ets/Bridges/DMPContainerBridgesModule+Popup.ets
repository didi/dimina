import { DMPMap } from '../Utils/DMPMap';
import { DMPContainerBridgesModule } from './DMPContainerBridgesModule';
import { DMPBridgeCallback } from './DMPTSUtil';
import { ModalOption } from './Widget/DMPCommonDialog'
import { DialogManager } from './Widget/DialogManager';

export class DMPContainerBridgesModulePopUp extends DMPContainerBridgesModule {
  getExportMethods(): string[] {
    return ['showModal'];
  }

  showModal(data: DMPMap, callback: DMPBridgeCallback, webViewId: number) {
    const targetWebViewId = webViewId > 0
      ? webViewId
      : this.app.navigatorManager.getActivePageRecord()?.webViewId
    const webContainer = targetWebViewId
      ? this.app.render.getController(targetWebViewId)?.webContainer
      : undefined
    webContainer?.setModalInteractionBlocked(true)

    let released = false
    const unblockPage = () => {
      if (released) {
        return
      }
      released = true
      webContainer?.setModalInteractionBlocked(false)
    }

    const editable: boolean = data.getBoolean('editable') ?? false
    const placeholderText: string = data.getString('placeholderText') ?? ''
    const options: ModalOption = {
      title: data.getString('title'),
      confirmText: data.getString('confirmText'),
      content: data.getString('content'),
      showCancel: data.getBoolean('showCancel') ?? true,
      cancelText: data.getString('cancelText') ?? '取消',
      cancelColor: data.getString('cancelColor') ?? "#000000",
      confirmColor: data.getString('confirmColor') ?? '#576B95',
      editable,
      placeholderText,
      cancel: () => {
        unblockPage()
        this.invokeSuccessCallback(callback, new DMPMap({ "confirm": false, "cancel": true, "errMsg": "showModal:ok" }))
      },
      confirm: (editedContent?: string) => {
        unblockPage()
        const result: Record<string, Object> = { "confirm": true, "cancel": false, "errMsg": "showModal:ok" }
        if (editable) {
          result["content"] = editedContent ?? ''
        }
        this.invokeSuccessCallback(callback, new DMPMap(result))
      },
      fail: () => {
        unblockPage()
        this.invokeFailureCallback(callback, null, 'showModal:fail')
      }
    }
    if (!this.app.embeddedHost) {
      DialogManager.getInstance().showDialog(options)
      return
    }
    const page = this.app.navigatorManager.getPageRecordById(targetWebViewId ?? 0)
    if (!page || page.embeddedModal) {
      options.fail?.()
      return
    }
    const cancel = options.cancel
    const confirm = options.confirm
    options.cancel = (): void => {
      if (released) return
      page.embeddedModal = undefined
      cancel?.()
    }
    options.confirm = (value?: string): void => {
      if (released) return
      page.embeddedModal = undefined
      confirm?.(value)
    }
    page.embeddedModal = options
  }
}


