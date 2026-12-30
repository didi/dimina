import { DMPMap } from '../Utils/DMPMap'
import { DMPContainerBridgesModule } from './DMPContainerBridgesModule'
import { DMPBridgeCallback } from './DMPTSUtil'

export class DMPContainerBridgesModuleActionSheet extends DMPContainerBridgesModule {
  getExportMethods(): string[] {
    return ['showActionSheet']
  }

  showActionSheet(data: DMPMap, callback: DMPBridgeCallback, webViewId: number) {
    const items = data.getArray<string>('itemList')
    if (!Array.isArray(items) || items.length === 0) {
      this.invokeFailureCallback(callback, new DMPMap({ errMsg: 'showActionSheet:fail itemList is empty' }), 'showActionSheet:fail itemList is empty')
      return
    }
    if (items.length > 6) {
      const errMsg = 'showActionSheet:fail parameter error: itemList should not be large than 6'
      this.invokeFailureCallback(callback, new DMPMap({ errMsg }), errMsg)
      return
    }
    const record = this.app.navigatorManager.getPageRecordById(webViewId)
    if (!record || !webViewId || record.actionSheetController == null) {
      this.invokeFailureCallback(callback, new DMPMap({ errMsg: 'showActionSheet:fail page not found' }), 'showActionSheet:fail page not found')
      return
    }
    if (this.app.embeddedHost && record.embeddedSheet) {
      this.invokeFailureCallback(callback, null, 'showActionSheet:fail action sheet is already open')
      return
    }
    const title = data.getString('alertText')
    const color = data.getString('itemColor') ?? '#000000'
    record.actionSheetController.params = { title: title, color: color, items: items }
    record.actionSheetController.setOnSelectListener((index) => {
      const result = new DMPMap()
      result.set('tapIndex', index)
      result.set('errMsg', 'showActionSheet:ok')
      this.invokeSuccessCallback(callback, result)
    })
    record.actionSheetController.setOnCancelListener(() => {
      this.invokeFailureCallback(callback, new DMPMap({ errMsg: 'showActionSheet:fail cancel' }), 'showActionSheet:fail cancel')
    })
    record.actionSheetController.open()
  }
}


