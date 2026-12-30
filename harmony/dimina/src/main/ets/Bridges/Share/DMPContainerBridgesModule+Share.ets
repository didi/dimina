import { DMPMap } from '../../Utils/DMPMap'
import { DMPContainerBridgesModule } from '../DMPContainerBridgesModule'
import { DMPBridgeCallback } from '../DMPTSUtil'
import { DMPShareComponent, DMPShareSDKChannel } from './DMPShareComponent'

export class DMPContainerBridgesModuleShare extends DMPContainerBridgesModule {
  getExportMethods(): string[] {
    return ['customShare',
      'showShareEntrance',
      'hideShareEntrance',
      'shareWeixinAppmsg',
      'shareWeixinTimeline',
      'shareQzone',
      'shareQqAppmsg',
      'shareAlipayFriend',
      'shareAlipayLife',
      'shareMessage',
      'shareSinaWeibo',
      'shareFacebook',
      'shareTwitter',
      'shareWhatsApp',
      'shareEMail',
      'shareSavePicture'
    ];
  }

  customShare(config: DMPMap, callback: DMPBridgeCallback) {

  }

  showShareEntrance(config: DMPMap, callback: DMPBridgeCallback) {
    DMPShareComponent.sharedComponent().shareDatas = config.get('buttons')
    DMPShareComponent.sharedComponent().shareCallback = (result: DMPMap) => {
      this.invokeSuccessCallback(callback, result)
    }
    DMPShareComponent.sharedComponent().popShare(this.app)
  }

  hideShareEntrance(config: DMPMap, callback: DMPBridgeCallback) {
    DMPShareComponent.sharedComponent().hideShare()
    this.invokeSuccessCallback(callback, null)
  }

  shareWeixinAppmsg(data: DMPMap, callback: DMPBridgeCallback) {
    DMPShareComponent.sharedComponent().shareCallback = (result: DMPMap) => {
      this.invokeSuccessCallback(callback, result)
    }
    DMPShareComponent.sharedComponent().shareData(data, DMPShareSDKChannel.WeChat, this.app) //ONEShareSDKChannelWeChat
  }

  shareWeixinTimeline(data: DMPMap, callback: DMPBridgeCallback) {
    DMPShareComponent.sharedComponent().shareCallback = (result: DMPMap) => {
      this.invokeSuccessCallback(callback, result)
    }
    DMPShareComponent.sharedComponent()
      .shareData(data, DMPShareSDKChannel.WeChatFriend, this.app) //ONEShareSDKChannelWeChatFriend
  }

  shareQzone(data: DMPMap, callback: DMPBridgeCallback) {
    DMPShareComponent.sharedComponent().shareCallback = (result: DMPMap) => {
      this.invokeSuccessCallback(callback, result)
    }
    DMPShareComponent.sharedComponent().shareData(data, DMPShareSDKChannel.QQZone, this.app) //ONEShareSDKChannelQQZone
  }

  shareQqAppmsg(data: DMPMap, callback: DMPBridgeCallback) {
    DMPShareComponent.sharedComponent().shareCallback = (result: DMPMap) => {
      this.invokeSuccessCallback(callback, result)
    }
    DMPShareComponent.sharedComponent().shareData(data, DMPShareSDKChannel.QQ, this.app) //ONEShareSDKChannelQQ
  }

  shareAlipayFriend(data: DMPMap, callback: DMPBridgeCallback) {
    DMPShareComponent.sharedComponent().shareCallback = (result: DMPMap) => {
      this.invokeSuccessCallback(callback, result)
    }
    DMPShareComponent.sharedComponent()
      .shareData(data, DMPShareSDKChannel.AliSceneSession, this.app) //ONEShareSDKChannelAliSceneSession
  }

  shareAlipayLife(data: DMPMap, callback: DMPBridgeCallback) {
    DMPShareComponent.sharedComponent().shareCallback = (result: DMPMap) => {
      this.invokeSuccessCallback(callback, result)
    }
    DMPShareComponent.sharedComponent()
      .shareData(data, DMPShareSDKChannel.AliSceneTimeLine, this.app) //ONEShareSDKChannelAliSceneTimeLine
  }

  shareMessage(data: DMPMap, callback: DMPBridgeCallback) {
    DMPShareComponent.sharedComponent().shareCallback = (result: DMPMap) => {
      this.invokeSuccessCallback(callback, result)
    }
    DMPShareComponent.sharedComponent().shareData(data, DMPShareSDKChannel.Message, this.app) //ONEShareSDKChannelMessage
  }

  shareSinaWeibo(data: DMPMap, callback: DMPBridgeCallback) {
    DMPShareComponent.sharedComponent().shareCallback = (result: DMPMap) => {
      this.invokeSuccessCallback(callback, result)
    }
    DMPShareComponent.sharedComponent().shareData(data, DMPShareSDKChannel.WeiBo, this.app) //ONEShareSDKChannelWeiBo
  }

  shareFacebook(data: DMPMap, callback: DMPBridgeCallback) {
    DMPShareComponent.sharedComponent().shareCallback = (result: DMPMap) => {
      this.invokeSuccessCallback(callback, result)
    }
    DMPShareComponent.sharedComponent().shareData(data, DMPShareSDKChannel.Facebook, this.app) //ONEShareSDKChannelFacebook
  }

  shareTwitter(data: DMPMap, callback: DMPBridgeCallback) {
    DMPShareComponent.sharedComponent().shareCallback = (result: DMPMap) => {
      this.invokeSuccessCallback(callback, result)
    }
    DMPShareComponent.sharedComponent().shareData(data, DMPShareSDKChannel.Twitter, this.app) //ONEShareSDKChannelTwitter
  }

  shareWhatsApp(data: DMPMap, callback: DMPBridgeCallback) {
    DMPShareComponent.sharedComponent().shareCallback = (result: DMPMap) => {
      this.invokeSuccessCallback(callback, result)
    }
    DMPShareComponent.sharedComponent().shareData(data, DMPShareSDKChannel.WhatsApp, this.app) //ONEShareSDKChannelWhatsApp
  }

  shareEMail(data: DMPMap, callback: DMPBridgeCallback) {
    DMPShareComponent.sharedComponent().shareCallback = (result: DMPMap) => {
      this.invokeSuccessCallback(callback, result)
    }
    DMPShareComponent.sharedComponent().shareData(data, DMPShareSDKChannel.EMail, this.app) //ONEShareSDKChannelEMail
  }

  shareSavePicture(data: DMPMap, callback: DMPBridgeCallback) {
    DMPShareComponent.sharedComponent().shareCallback = (result: DMPMap) => {
      this.invokeSuccessCallback(callback, result)
    }
    DMPShareComponent.sharedComponent().shareData(data, DMPShareSDKChannel.SavePicture, this.app) //ONEShareSDKChannelSavePicture
  }
}
