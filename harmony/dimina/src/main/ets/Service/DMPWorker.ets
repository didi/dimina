import { ErrorEvent, MessageEvents, ThreadWorkerGlobalScope, worker } from '@kit.ArkTS';
import { systemDateTime } from '@kit.BasicServicesKit';
import { DMPBridgeCallback, DMPBridgeCallbackType, DMPTSUtil } from '../Bridges/DMPTSUtil';
import { DMPWorkerModuleManager } from '../Bridges/DMPWorkerModuleManager';
import { DMPLogger } from '../EventTrack/DMPLogger';
import { Tags } from '../EventTrack/Tags';
import { DMPNetworkRequest } from '../HttpManager/DMPNetworkInterceptor';
import { DMPJSEngine } from './DMPJSEngine';
import { DMPMap } from '../Utils/DMPMap';
import {
  AbPayload,
  canvasError,
  CallerReturnType,
  DiagnosticCaptureRequest,
  DiagnosticWorkerEvent,
  DMP_NETWORK_INTERCEPT_TIMEOUT_MS,
  EvalPayload,
  initPayload,
  WorkerAppData,
  WorkerDestroyedResponse,
  WorkerCanvasRequest,
  WorkerCanvasResult,
  WorkerFlushRequest,
  WorkerFlushResponse,
  WorkerNetworkInterceptRequest,
  WorkerNetworkInterceptResult,
  WorkerRequest,
  WorkerResponse
} from './DMPSendableObjects';
import { DMPContextUtils, DMPWorkerContext } from '../Utils/DMPContextUtils';
import { DMPRawFileUtils } from '../Utils/DMPRawFileUtils';
import { DMPVirtualFileConfig } from '../Bundle/Util/DMPFileUrlConvertor';


const workerPort: ThreadWorkerGlobalScope = worker.workerPort;
type DMPBridgeParams = DMPMap | number | string | boolean | object;

let appIndex = -1;
let runtimeSourceURL = '/__dimina__/unknown/runtime/eval.js';
let diagnosticsGeneration: number | undefined;
let diagnosticsWorkerId = 0;
let diagnosticCallNumber = 0;
let jsEngine: DMPJSEngine = new DMPJSEngine()
let workerModuleManager: DMPWorkerModuleManager;
let canvasRequestId = 0;
const canvasReplies = new Map<number, (value: string) => void>();
let networkInterceptionEnabled = false;
let networkInterceptRequestId = 0;
const networkInterceptReplies = new Map<number, (result: DMPNetworkRequest | null) => void>();

function settleNetworkIntercept(requestId: number, result: DMPNetworkRequest | null): void {
  const reply = networkInterceptReplies.get(requestId);
  networkInterceptReplies.delete(requestId);
  reply?.(result);
}

function interceptWorkerNetworkRequest(request: DMPNetworkRequest): Promise<DMPNetworkRequest | null> {
  const requestId = ++networkInterceptRequestId;
  return new Promise<DMPNetworkRequest | null>((resolve) => {
    const message = new WorkerNetworkInterceptRequest(requestId, JSON.stringify(request));
    const timer = setTimeout(() => settleNetworkIntercept(requestId, null), DMP_NETWORK_INTERCEPT_TIMEOUT_MS);
    networkInterceptReplies.set(requestId, (result: DMPNetworkRequest | null) => {
      clearTimeout(timer);
      resolve(Date.now() < message.deadline ? result : null);
    });
    try {
      workerPort.postMessage(message);
    } catch (_) {
      settleNetworkIntercept(requestId, null);
    }
  });
}

// t: type invoke / publish
// wid: webviewId
const serviceToContainer = (t: number, wid: number, msg: string | object, ab: ArrayBuffer): CallerReturnType => {
  // 如果可以在 worker 解决的，就不传递到 main thread
  let result: CallerReturnType;

  if (t === 1 || t === 4 || t === 6) {
    const data: object = typeof msg === 'string' ? JSON.parse(msg) : msg;
    const type: string = data['type'];
    const target: string = data['target'];
    const body: object = data['body'];

    if (target === 'container' && type === 'canvasNodeSync') {
      // QuickJS waits on its native thread. Return a Promise so the ArkTS Worker
      // remains able to process the render reply and ordinary API callbacks.
      const requestId = ++canvasRequestId;
      return new Promise<string>((resolve) => {
        const timer = setTimeout(() => {
          canvasReplies.delete(requestId);
          resolve(canvasError('canvas query timed out'));
        }, 5000);
        canvasReplies.set(requestId, (value: string) => { clearTimeout(timer); resolve(value); });
        try {
          workerPort.postMessage(t === 6 ? new WorkerCanvasRequest(requestId, '', body) :
            new WorkerCanvasRequest(requestId, JSON.stringify(body)));
        }
        catch (error) {
          canvasReplies.get(requestId)?.(canvasError((error as Error).message));
          canvasReplies.delete(requestId);
        }
      });
    }

    if (target === 'container' && type === 'invokeAPI') {
      const methodName: string = body['name'];
      const moduleName = 'DMPContainerBridgesModule';
      const rawParams: DMPBridgeParams | null | undefined = body['params'];
      const mapParams = typeof rawParams === 'object' && rawParams !== null
        ? DMPMap.createFromObject(rawParams as Object) : undefined;
      const requestedModule = mapParams?.getString('module');
      // Custom modules are registered on the main thread, even if their event matches a Worker API.
      const isCustomModule = typeof requestedModule === 'string' && requestedModule.length > 0 &&
        requestedModule !== moduleName && requestedModule !== 'DMServiceBridgeModule' && requestedModule !== 'DMWebViewBridgeModule';
      // Worker-owned APIs must participate in capability checks as well as dispatch.
      if (methodName === 'canIUse' && typeof rawParams === 'string' &&
        workerModuleManager?.getModuleObjectByMethodNameAndModuleName(rawParams, moduleName)) {
        return true;
      }
      const obj = isCustomModule ? null : workerModuleManager?.getModuleObjectByMethodNameAndModuleName(methodName, moduleName);

      if (obj) {
        const params: DMPBridgeParams = mapParams ?? rawParams ?? new Object();
        const generation = diagnosticsGeneration;
        const callId = generation !== undefined ? `worker-${diagnosticsWorkerId}-${++diagnosticCallNumber}` : '';
        const bridgeId = generation !== undefined && body['bridgeId'] !== undefined ? String(body['bridgeId']) : undefined;
        const trace = (phase: string, outcome?: string): void => {
          if (generation === undefined || generation !== diagnosticsGeneration) return;
          try {
            workerPort.postMessage(new DiagnosticWorkerEvent(generation, callId, methodName, bridgeId, phase,
              systemDateTime.getUptime(systemDateTime.TimeType.STARTUP, false), outcome));
          } catch (_) {
            // The diagnostics channel may already be closed during teardown.
          }
        };
        trace('api-received');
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
            // worker 内部闭环 js 调用
            // DMPLogger.d(Tags.JS_ENGINE, `worker before evalJS: ${methodName} ${msg.toStr()}`)
            if (methodName.startsWith('FileSystemManager.')) jsEngine.postMessage(msg.toObject<object>());
            else jsEngine.evalJS(`DiminaServiceBridge.onMessage(${msg.toStr()})`, runtimeSourceURL)
            if (generation !== undefined && !persistentCallbackId) {
              trace('api-callback', cbType === DMPBridgeCallbackType.Success ? 'success' :
                cbType === DMPBridgeCallbackType.Fail ? 'fail' : 'complete');
            }
          }
        }

        // DMPLogger.d(Tags.JS_ENGINE, `worker before invokeNativeMethod: ${methodName}`)
        try {
          const value = DMPTSUtil.invokeNativeMethod(obj, methodName, params, 0, callback);
          if (generation !== undefined && !(params instanceof DMPMap &&
            (params.hasKey('success') || params.hasKey('fail') || params.hasKey('complete')))) {
            trace('api-returned', 'no-callback');
          }
          return value;
        } catch (error) {
          trace('api-failed', 'native-error');
          throw error as Error;
        }
      }
    }

    // 如果 worker 线程不执行，侧交给主线程执行
    // DMPLogger.d(Tags.JS_ENGINE, `QuickJS before callGlobalCallObjectMethod: ${msg}`)
    result = workerPort.callGlobalCallObjectMethod("caller", "toContainer", 0, type, body, target, appIndex);
    // DMPLogger.d(Tags.JS_ENGINE, `QuickJS after callGlobalCallObjectMethod, ${result}`)
    return result;

  } else if (t === 2) {
    workerPort.postMessage(new WorkerResponse(wid, ab), [ab]);
    return 0;
  } else if (t === 3) {
    workerPort.postMessage(new WorkerResponse(wid, ab, 'sendLogToContainer'), [ab]);
    return 0;
  }

  return 0;
}


/**
 * Defines the event handler to be called when the worker thread receives a message sent by the host thread.
 * The event handler is executed in the worker thread.
 *
 * @param e message data
 */
workerPort.onmessage = async (e: MessageEvents) => {
  let request: WorkerRequest = e.data;
  // DMPLogger.e(Tags.JS_ENGINE, `worker onmessage ${request.command}`);
  try {
    switch (request.command) {
      case 'diagnosticsCapture':
        diagnosticsGeneration = (e.data as DiagnosticCaptureRequest).generation;
        break;
      case 'canvasSyncResult': {
        const reply = e.data as WorkerCanvasResult;
        canvasReplies.get(reply.requestId)?.(reply.result);
        canvasReplies.delete(reply.requestId);
        break;
      }
      case 'networkInterceptResult': {
        const reply = e.data as WorkerNetworkInterceptResult;
        if (!networkInterceptReplies.has(reply.requestId)) break;
        let result: DMPNetworkRequest | null = null;
        try {
          result = JSON.parse(reply.result) as DMPNetworkRequest | null;
        } catch (_) {
          // A malformed reply cannot grant access.
        }
        settleNetworkIntercept(reply.requestId, result);
        break;
      }
      case 'init': {
        DMPLogger.d(Tags.LAUNCH, `Worker线程启动 appIndex 初始值: ${appIndex}`);
        // 记录当前是哪个 app 下
        let request: initPayload = e.data as initPayload;
        appIndex = request.appIndex;
        diagnosticsGeneration = request.diagnosticsGeneration;
        diagnosticsWorkerId = request.diagnosticsWorkerId;
        networkInterceptionEnabled = request.networkInterceptionEnabled;
        runtimeSourceURL = request.runtimeSourceURL;
        const isDebugMode: boolean = request.isDebugMode
        DMPVirtualFileConfig.configure(request.virtualFilePrefix);
        jsEngine.initWithWorker(
          appIndex,
          serviceToContainer,
          isDebugMode,
          request.debuggerAddress,
          request.virtualFilePrefix
        );
        // 提前存储 context，在子线程使用
        const c = DMPWorkerContext.sharedInstance();
        c.context = request.context;

        // DMPLogger.e(Tags.JS_ENGINE, `worker evalJS [dimina][service]`);
        // let context = DMPContextUtils.getUIAbilityContext();
        // let s: string = DMPRawFileUtils.loadFile(context, 'nextTick.js');
        // jsEngine.evalJS(s);
      }
        break;
      case 'evalJS': {
        let request: EvalPayload = e.data as EvalPayload;
        // DMPLogger.e(Tags.JS_ENGINE, `worker evalJS ${request.strVal!}`);
        jsEngine.evalJS(request.strVal, request.sourceURL);
      }
        break;
      case 'evalJSByUri': {
        let request: EvalPayload = e.data as EvalPayload;
        jsEngine.evalJSPath(request.strVal, request.sourceURL);
      }
        break;
      case 'evalJSAb': {
        let request: AbPayload = e.data as AbPayload;
        jsEngine.evalJSAb(request.ab, request.sourceURL);
      }
        break;
      case 'flush': {
        // Worker messages are FIFO. Reaching this command guarantees all previously posted
        // triggerCallback/page lifecycle scripts have already executed in QuickJS.
        const flushRequest = e.data as WorkerFlushRequest;
        workerPort.postMessage(new WorkerFlushResponse(flushRequest.requestId));
      }
        break;
      case 'destroy': {
        canvasReplies.forEach((resolve: (value: string) => void) => resolve(canvasError('service destroyed')));
        canvasReplies.clear();
        networkInterceptReplies.forEach((resolve: (result: DMPNetworkRequest | null) => void) => resolve(null));
        networkInterceptReplies.clear();
        workerModuleManager?.dispose();
        jsEngine.destroy();
        workerPort.postMessage(new WorkerDestroyedResponse());
      }
        break;
      case 'updateWorkerAppData': {
        DMPLogger.d(Tags.LAUNCH, "Worker线程创建 WorkerBridge 模块");
        let workerAppData: WorkerAppData = request.payload.appData!;
        if (!workerModuleManager) {
          workerModuleManager = new DMPWorkerModuleManager(workerAppData,
            networkInterceptionEnabled ? interceptWorkerNetworkRequest : undefined);
        } else {
          workerModuleManager.app = workerAppData;
        }
      }
        break;
      default:
        break;
    }

  } catch (err) {
    const error: string = err.message;
    DMPLogger.e(Tags.JS_ENGINE, `worker error ${error}`);
  }
}

/**
 * Defines the event handler to be called when the worker receives a message that cannot be deserialized.
 * The event handler is executed in the worker thread.
 *
 * @param e message data
 */
workerPort.onmessageerror = (e: MessageEvents) => {
  DMPLogger.e(Tags.JS_ENGINE, `worker onmessageerror`);
}

/**
 * Defines the event handler to be called when an exception occurs during worker execution.
 * The event handler is executed in the worker thread.
 *
 * @param e error message
 */
workerPort.onerror = (e: ErrorEvent) => {
  DMPLogger.e(Tags.JS_ENGINE, `worker onerror`);
}
