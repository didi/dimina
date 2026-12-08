import { DMPChannelProxyNext } from '../Service/DMPChannelProxyNext';
import { DMPMap } from '../Utils/DMPMap';
import { DMPAppManager } from '../DApp/DMPAppManager';
import { DMPLogger } from '../EventTrack/DMPLogger';
import { Tags } from '../EventTrack/Tags';

interface Message {
  type: string
  body: object
  target: string
}

export interface DMPEmbeddedWebViewIdentity {
  id?: string
  parentWebViewId: number
  moduleId?: string
  message?: string
  mountToken?: string
}

export class DMPWebViewProxy {
  webViewId: number
  appIndex: number
  private allowCallingFrame: (() => boolean) | undefined
  private getEmbeddedIdentity: (() => DMPEmbeddedWebViewIdentity) | undefined
  private readonly nativeWebViewMountToken: string | undefined

  constructor(webViewId: number, appIndex: number, allowCallingFrame?: () => boolean,
    getEmbeddedIdentity?: () => DMPEmbeddedWebViewIdentity) {
    this.webViewId = webViewId
    this.appIndex = appIndex
    this.allowCallingFrame = allowCallingFrame
    this.getEmbeddedIdentity = getEmbeddedIdentity
    // 后续参数更新可能复用同一个组件 id；此桥只代表创建它的那次挂载。
    const mountToken = getEmbeddedIdentity?.().mountToken
    this.nativeWebViewMountToken = typeof mountToken === 'string' && mountToken.length > 0 ? mountToken : undefined
  }

  private attributeEmbeddedPostMessage(type: string, body: DMPMap): boolean {
    if (!this.getEmbeddedIdentity || type !== 'h5SdkAction') return false
    const name = body.getString('name')
    if (typeof name !== 'string' || name.replace(/h5/i, '') !== 'postMessage') return false
    const identity = this.getEmbeddedIdentity()
    // 跨到 Service 的组件和回调归属由原生同层节点提供，网页只提供消息数据。
    body.set('bridgeId', this.webViewId)
    body.set('parentWebViewId', identity.parentWebViewId)
    body.set('nativeWebViewId', String(identity.id ?? ''))
    body.set('nativeWebViewMountToken', this.nativeWebViewMountToken)
    body.set('moduleId', identity.moduleId ?? '')
    body.set('attrs', new DMPMap({ message: identity.message }).toJSON())
    return true
  }

  private prepareEmbeddedPublication(payload: string): string | undefined {
    try {
      const message = DMPMap.createFromString(payload)
      const type = message.getString('type')
      const data = message.getObject('body')
      if (!message.hasOwnKey('type') || typeof type !== 'string' || !message.hasOwnKey('body') ||
        !data || typeof data !== 'object') return undefined
      const body = DMPMap.createFromObject(data)
      if (type === 'h5SdkAction' && (!body.hasOwnKey('name') || typeof body.getString('name') !== 'string')) return undefined
      return this.attributeEmbeddedPostMessage(type, body) ? message.toStr() : payload
    } catch (_) {
      // 嵌网页发布路径只接收 JSON 消息，Service 会把消息交给运行时执行。
      return undefined
    }
  }

  invoke(msg: Message): number | string | boolean | object {
    if (this.allowCallingFrame && !this.allowCallingFrame()) return false
    const app = DMPAppManager.sharedInstance().getApp(this.appIndex);
    if (app) {
      const body = DMPMap.createFromObject(msg.body)
      this.attributeEmbeddedPostMessage(msg.type, body)
      return DMPChannelProxyNext.messageHandlerNext(msg.type, body, msg.target, app);
    } else {
      DMPLogger.e(Tags.BRIDGE, '>>>>>>>app is dead')
      return new DMPMap();
    }
  }

  async publish(msg: string) {
    if (this.allowCallingFrame && !this.allowCallingFrame()) return
    const app = DMPAppManager.sharedInstance().getApp(this.appIndex);
    if (app) {
      const payload = this.getEmbeddedIdentity ? this.prepareEmbeddedPublication(msg) : msg
      if (payload !== undefined) DMPChannelProxyNext.RenderToService(payload, app);
    } else {
      DMPLogger.e(Tags.BRIDGE, '>>>>>>>app is dead')
      return;
    }
  }

  async requestKeyboard(revision: number) {
    if (this.allowCallingFrame && !this.allowCallingFrame()) return
    const app = DMPAppManager.sharedInstance().getApp(this.appIndex)
    await app?.render.getController(this.webViewId)?.showFocusedKeyboard(revision)
  }
}
