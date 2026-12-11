import { DMPBridgeCallback, DMPBridgeCallbackType, DMPTSUtil } from './DMPTSUtil';
import { DiagnosticCall, DMPRuntimeDiagnostics } from '../EventTrack/DMPRuntimeDiagnostics';

import { DMPMap } from '../Utils/DMPMap';
import { DMPChannelProxyNext } from '../Service/DMPChannelProxyNext';
import { DMPLogger } from '../EventTrack/DMPLogger';
import { Tags } from '../EventTrack/Tags';
import { DMPApp } from '../DApp/DMPApp';
import { DMPModuleManager } from './DMPModuleManager';
import { DMPContainerBridgesModuleExt } from './DMPContainerBridgesModule+Ext';

export class DMPBridges {
  static callWebViewMethods(methodName: string, webViewId: number,
    params: DMPMap | number | string | boolean | object, app: DMPApp,
    extBridge?: boolean): DMPMap | number | string | boolean | object {
    const callback: DMPBridgeCallback = (args: DMPMap, cbType: DMPBridgeCallbackType) => {
      if (params instanceof DMPMap) {
        let id = ''
        if (cbType == DMPBridgeCallbackType.Success) {
          if (!params.hasKey('success')) {
            return
          }
          id = params.get('success')
        } else if (cbType == DMPBridgeCallbackType.Fail) {
          if (!params.hasKey('fail')) {
            return
          }
          id = params.get('fail')
        } else if (cbType == DMPBridgeCallbackType.Complete) {
          if (!params.hasKey('complete')) {
            return
          }
          id = params.get('complete')
        }

        const msg: DMPMap = new DMPMap({
          type: 'triggerCallback',
          body: {
            id: id,
            args: {
              data: {
                success: cbType == DMPBridgeCallbackType.Success,
                data: args?.toObject() ?? new Object()
              }
            }
          }
        })

        DMPChannelProxyNext.ContainerToWebviewRender(msg, app, webViewId)
      }
    }

    // webview 部分的 bridge 暂时不接入 bridge
    const result = DMPBridges.invokeContainerMethodInfo(methodName, webViewId, params, callback, app.appModuleManager, undefined, extBridge);
    return result;
  }

  static callMethodsNext(methodName: string, webViewId: number,
    params: DMPMap | number | string | boolean | object, appIndex: number,
    moduleManager: DMPModuleManager, call?: DiagnosticCall, extBridge?: boolean): number | string | boolean | object {
    const callback: DMPBridgeCallback = (args: DMPMap, cbType: DMPBridgeCallbackType,
      persistentCallbackId?: string) => {
      if (params instanceof DMPMap) {
        let id = persistentCallbackId ?? ''
        if (persistentCallbackId) {
          id = persistentCallbackId
        } else if (cbType == DMPBridgeCallbackType.Success) {
          if (!params.hasKey('success')) {
            return
          }
          id = params.get('success')
        } else if (cbType == DMPBridgeCallbackType.Fail) {
          if (!params.hasKey('fail')) {
            return
          }
          id = params.get('fail')
        } else if (cbType == DMPBridgeCallbackType.Complete) {
          if (!params.hasKey('complete')) {
            return
          }
          id = params.get('complete')
        }

        const msg: DMPMap = new DMPMap({
          type: 'triggerCallback',
          body: {
            id: id,
            args: args?.toObject() ?? new Object()
          }
        })
        DMPChannelProxyNext.ContainerToService(msg, appIndex)
        if (call && !persistentCallbackId) {
          const outcome = cbType === DMPBridgeCallbackType.Success ? 'success' :
            cbType === DMPBridgeCallbackType.Fail ? 'fail' : 'complete';
          DMPRuntimeDiagnostics.recordCall(call, 'api-callback', outcome);
        }
      }
    }
    return DMPBridges.invokeContainerMethodInfo(methodName, webViewId, params, callback, moduleManager, call, extBridge);
  }

  /*
  * moduleName：module名
  * methodName：方法名
  * params： 传递的参数，可以为null，null表示不传递参数
  * unfold：是否将参数展开调用,默认false  传参方式 true: ...params false: params
  * callback：回调，默认最后一个参数
  * */
  private static toExtensionData(raw: Object | undefined): DMPMap {
    return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
      ? DMPMap.createFromObject(raw) : new DMPMap();
  }

  private static invokeContainerMethodInfo(methodName: string, webViewId: number,
    params: DMPMap | number | string | boolean | object, callback: DMPBridgeCallback,
    moduleManager: DMPModuleManager, call?: DiagnosticCall, extBridge?: boolean): number | string | boolean | object {
    const expectsCallback = call !== undefined && params instanceof DMPMap &&
      (params.hasKey('success') || params.hasKey('fail') || params.hasKey('complete'));
    const extMod = moduleManager?.getExtBridgeModule();

    if (extBridge === true) {
      const requestedModule: string | undefined = params instanceof DMPMap ? params.getString('module') : undefined;
      const moduleName = typeof requestedModule === 'string' ? requestedModule : '';
      const extensionData = params instanceof DMPMap ? DMPBridges.toExtensionData(params.get('data')) : new DMPMap();
      if (extMod && extMod.hasModule(moduleName)) {
        DMPLogger.d(Tags.BRIDGE, `extBridge: moduleName=${moduleName} event=${methodName}`);
        extMod.handleExtBridge(methodName, extensionData, callback, moduleName);
        if (call && !expectsCallback) DMPRuntimeDiagnostics.recordCall(call, 'api-returned', 'no-callback');
        return new Object();
      }
      DMPRuntimeDiagnostics.recordCall(call, 'api-failed', 'unregistered');
      DMPContainerBridgesModuleExt.failUnregisteredModule(moduleName, callback);
      return new Object();
    }

    const rawLegacyModule: string | undefined = extBridge === undefined && params instanceof DMPMap
      ? params.getString('module') : undefined;
    const legacyModule = typeof rawLegacyModule === 'string' && rawLegacyModule.length > 0 ? rawLegacyModule : undefined;
    const isNativeAlias = legacyModule === 'DMServiceBridgeModule' || legacyModule === 'DMWebViewBridgeModule';

    // 1. 优先命中已注册的标准 API（与 Android/iOS/Web 及 Worker 保持一致）
    let moduleName = 'DMPContainerBridgesModule';
    let invokeParams: DMPMap | number | string | boolean | object = params;
    let obj = moduleManager?.getModuleObjectByMethodNameAndModuleName(methodName, moduleName);
    if (obj && isNativeAlias && params instanceof DMPMap && params.hasKey('data')) {
      invokeParams = DMPBridges.toExtensionData(params.get('data'));
    }

    // 2. 标准 API 未命中且为旧版未标记消息时，回退至扩展模块、自定义导出模块或事件订阅
    if (!obj && extBridge === undefined) {
      if (legacyModule && !isNativeAlias) {
        const extensionData = params instanceof DMPMap ? DMPBridges.toExtensionData(params.get('data')) : new DMPMap();
        if (extMod && extMod.hasModule(legacyModule)) {
          DMPLogger.d(Tags.BRIDGE, `extBridge: moduleName=${legacyModule} event=${methodName}`);
          extMod.handleExtBridge(methodName, extensionData, callback, legacyModule);
          if (call && !expectsCallback) DMPRuntimeDiagnostics.recordCall(call, 'api-returned', 'no-callback');
          return new Object();
        }
        moduleName = legacyModule;
        invokeParams = extensionData;
        obj = moduleManager?.getModuleObjectByMethodNameAndModuleName(methodName, moduleName);
      } else if (!legacyModule && extMod) {
        // extOnBridge / extOffBridge：methodName 形如 `${module}_${event}`
        const parsed = DMPBridges.parseExtEventName(methodName, extMod);
        if (parsed) {
          const mod = parsed.mod;
          const evt = parsed.evt;
          const isOff = params instanceof DMPMap && !params.hasKey('success') && !params.hasKey('keep');
          if (isOff) {
            DMPLogger.d(Tags.BRIDGE, `extOffBridge: module=${mod} event=${evt}`);
            extMod.handleExtOffBridge(methodName);
          } else {
            DMPLogger.d(Tags.BRIDGE, `extOnBridge: module=${mod} event=${evt}`);
            extMod.handleExtOnBridge(methodName,
              params instanceof DMPMap ? params : new DMPMap(),
              callback, mod, evt);
          }
          DMPRuntimeDiagnostics.recordCall(call, 'api-returned', 'subscription');
          return new Object();
        }
      }
    }

    DMPLogger.d(Tags.BRIDGE, `moduleName=${moduleName}   methodName=${methodName} `)
    let result: object = new Object();
    if (obj) {
      try {
        const value = DMPTSUtil.invokeNativeMethod(obj, methodName, invokeParams, webViewId, callback);
        if (call && !expectsCallback) DMPRuntimeDiagnostics.recordCall(call, 'api-returned', 'no-callback');
        return value;
      } catch (err) {
        DMPRuntimeDiagnostics.recordCall(call, 'api-failed', 'native-error');
        DMPLogger.e(Tags.BRIDGE, `Bridge invoke error  ${methodName}, ${moduleName}, ${err.toString()}`);
      }
    } else {
      DMPRuntimeDiagnostics.recordCall(call, 'api-failed', 'unregistered');
      DMPLogger.e(Tags.BRIDGE, `Bridge not implemented  ${methodName}, ${moduleName}`);
    }
    return result;
  }

  /**
   * 尝试将 `${module}_${event}` 格式的 apiName 解析为模块名与事件名。
   * 仅当模块名在 extModules 中注册时才返回解析结果，否则返回 null。
   */
  private static parseExtEventName(
    apiName: string,
    extMod: DMPContainerBridgesModuleExt
  ): DMPExtParsedEvent | null {
    const sep = apiName.indexOf('_');
    if (sep <= 0) {
      return null;
    }
    const mod = apiName.substring(0, sep);
    const evt = apiName.substring(sep + 1);
    if (!evt || !extMod.hasModule(mod)) {
      return null;
    }
    const result = new DMPExtParsedEvent();
    result.mod = mod;
    result.evt = evt;
    return result;
  }
}

/** parseExtEventName 解析结果，ArkTS 要求使用 class 而非对象字面量类型 */
class DMPExtParsedEvent {
  mod: string = '';
  evt: string = '';
}


