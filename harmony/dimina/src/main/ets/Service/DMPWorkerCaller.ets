import { DMPChannelProxyNext } from './DMPChannelProxyNext';
import { DMPMap } from '../Utils/DMPMap';

// 这个类会被 Worker 强引用，越简单越好，依赖越少越好
export class DMPWorkerCaller {
  public toContainer(type: string, body: object,
    target: string, appIndex: number): DMPMap | number | string | boolean | object {
    // DMPLogger.d(Tags.JS_ENGINE, `fromService 2 ${type} ${JSON.stringify(body)} ${target}`);
    const result = DMPChannelProxyNext.messageHandlerWithAppIndex(type, DMPMap.createFromObject(body), target, appIndex);

    // Worker RPC is synchronous. Async native APIs deliver their result via
    // triggerCallback. A Promise cannot be cloned for the immediate reply.
    if (result instanceof Promise) return new Object();
    return result instanceof DMPMap ? result.toJSON() : result;
  }

  public toRender(webViewId: number, msg: string, appIndex: number) {
    const result = DMPChannelProxyNext.ServiceToRenderWithAppIndex(msg, webViewId, appIndex);
    return result;
  }
}
