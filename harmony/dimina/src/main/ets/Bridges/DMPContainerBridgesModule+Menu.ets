import { DMPContainerBridgesModule } from './DMPContainerBridgesModule'

import { DMPBridgeCallback } from './DMPTSUtil'
import { DMPMap } from '../Utils/DMPMap'
import { DMPHostEnvBuilder } from '../Utils/DMPHostEnvBuilder'


export class DMPContainerBridgesModuleMenu extends DMPContainerBridgesModule {
  getExportMethods(): string[] {
    return ['getMenuButtonBoundingClientRect'];
  }

  // 界面 / 菜单 / wx.getMenuButtonBoundingClientRect
  // https://developers.weixin.qq.com/miniprogram/dev/api/ui/menu/wx.getMenuButtonBoundingClientRect.html
  getMenuButtonBoundingClientRect(data: DMPMap, callback: DMPBridgeCallback) {
    return DMPHostEnvBuilder.menuRect(this.app)
  }
}
