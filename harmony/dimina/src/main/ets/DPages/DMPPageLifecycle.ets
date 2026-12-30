import { DMPApp } from '../DApp/DMPApp';
import { DMPLogger } from '../EventTrack/DMPLogger';
import { Tags } from '../EventTrack/Tags';
import { DMPChannelProxyNext } from '../Service/DMPChannelProxyNext';
import { DMPMap } from '../Utils/DMPMap';

// Narrow surface DMPNavigatorManager depends on, so tests can substitute a Fake
// without constructing a real DMPApp (whose construction spins up a real
// DMPService/Worker - unsafe to build inside a local unit test).
export interface DMPPageLifecycleLike {
  onShow(webviewId: number): void

  onHide(webviewId: number): void

  onUnload(webviewId: number): void
}

export class DMPPageLifecycle implements DMPPageLifecycleLike {
  app: DMPApp

  constructor(app: DMPApp) {
    this.app = app;
  }

  onShow(webviewId: number) {
    if (this.app.embeddedHost) this.app.container.refreshEmbeddedPage(webviewId)
    DMPLogger.i(Tags.ON_PAGE_SHOW, `webviewId:${webviewId}`)
    const msg: DMPMap = new DMPMap({
      type: 'pageShow',
      body: {
        bridgeId: webviewId
      }
    })
    DMPChannelProxyNext.ContainerToService(msg, this.app.appIndex)
  }

  onHide(webviewId: number) {
    DMPLogger.i(Tags.ON_PAGE_HIDE, `webviewId:${webviewId}`)
    if (webviewId <= 0) {
      return;
    }
    if (this.app.embeddedHost) {
      this.app.render.getController(webviewId)?.cancelFocusedKeyboard()
    }

    const msg: DMPMap = new DMPMap({
      type: 'pageHide',
      body: {
        bridgeId: webviewId
      }
    })
    DMPChannelProxyNext.ContainerToService(msg, this.app.appIndex)
  }

  onUnload(webviewId: number) {
    const body = new DMPMap({ bridgeId: webviewId })
    const eventChannelId = this.app.navigatorManager.getPageRecordById(webviewId)?.params?.getString('eventChannelId')
    if (eventChannelId) body.set('eventChannelId', eventChannelId)
    const msg: DMPMap = new DMPMap({
      type: 'pageUnload',
      body
    })
    DMPChannelProxyNext.ContainerToService(msg, this.app.appIndex)
  }


}
