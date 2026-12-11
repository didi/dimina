// 因为 worker 线程不能直接使用 app 对象，这个类作用是用于更新数据
import { DMPMap } from '../Utils/DMPMap';
import { util } from '@kit.ArkTS';
import common from '@ohos.app.ability.common';

// 这个是传递用
@Sendable
export class WorkerAppData {
  appIndex: number = -1;
  appId: string = '';
  jsAppVersion: string = '';
}

// 这个是 Worker 使用，之所以要用两个，是因为 Sendable 在有些类里面不能成为成员变量
export class AppData {
  appIndex: number = -1;
  appId: string = '';
  jsAppVersion: string = '';
}

@Sendable
export class Payload {
  // init 使用
  appIndex?: number;
  // evalJS 使用
  script?: string;
  // updateAppData 使用
  appData?: WorkerAppData;

  constructor(appIndex?: number, script?: string, appData?: WorkerAppData) {
    this.appIndex = appIndex;
    this.script = script;
    this.appData = appData;
  }
}


export class AbPayload {
  command: string;
  ab: ArrayBuffer;
  sourceURL: string;

  constructor(command: string, ab: ArrayBuffer, sourceURL: string) {
    this.command = command;
    this.ab = ab;
    this.sourceURL = sourceURL;
  }
}

@Sendable
export class EvalPayload {
  command: string;
  strVal: string;
  sourceURL: string;

  constructor(command: string, strVal: string, sourceURL: string) {
    this.command = command;
    this.strVal = strVal;
    this.sourceURL = sourceURL;
  }
}

export class DiagnosticWorkerEvent {
  type: string = 'diagnostic';
  generation: number;
  id: string;
  api: string;
  bridgeId?: string;
  phase: string;
  timestamp: number;
  outcome?: string;

  constructor(generation: number, id: string, api: string, bridgeId: string | undefined,
    phase: string, timestamp: number, outcome?: string) {
    this.generation = generation;
    this.id = id;
    this.api = api;
    this.bridgeId = bridgeId;
    this.phase = phase;
    this.timestamp = timestamp;
    this.outcome = outcome;
  }
}

export class DiagnosticCaptureRequest {
  command: string = 'diagnosticsCapture';
  generation?: number;

  constructor(generation?: number) {
    this.generation = generation;
  }
}

// 初始化引擎用的数据结构
export class initPayload {
  command: string;
  context: common.UIAbilityContext;
  appIndex: number;
  isDebugMode: boolean;
  debuggerAddress: string;
  runtimeSourceURL: string;
  virtualFilePrefix: string;
  diagnosticsGeneration?: number;
  diagnosticsWorkerId: number;
  networkInterceptionEnabled: boolean;

  constructor(command: string, appIndex: number, context: common.UIAbilityContext, isDebugMode: boolean,
    debuggerAddress: string, runtimeSourceURL: string, virtualFilePrefix: string,
    diagnosticsWorkerId: number = 0, diagnosticsGeneration?: number, networkInterceptionEnabled: boolean = false) {
    this.command = command;
    this.appIndex = appIndex;
    this.context = context;
    this.isDebugMode = isDebugMode;
    this.debuggerAddress = debuggerAddress;
    this.runtimeSourceURL = runtimeSourceURL;
    this.virtualFilePrefix = virtualFilePrefix;
    this.diagnosticsWorkerId = diagnosticsWorkerId;
    this.diagnosticsGeneration = diagnosticsGeneration;
    this.networkInterceptionEnabled = networkInterceptionEnabled;
  }
}


// @Sendable 不支持下面这种类型定义，编译能通过，但是会在运行时报错
export type WorkerMessageType = number | string | boolean;

export type CallerReturnType = DMPMap | number | string | boolean | object;

@Sendable
export class WorkerRequest {
  command: string;
  payload: Payload;

  constructor(command: string, payload: Payload) {
    this.command = command;
    this.payload = payload;
  }
}

@Sendable
export class WorkerFlushRequest {
  command: string = 'flush';
  requestId: number;

  constructor(requestId: number) {
    this.requestId = requestId;
  }
}

@Sendable
export class WorkerFlushResponse {
  type: string = 'flush';
  requestId: number;

  constructor(requestId: number) {
    this.requestId = requestId;
  }
}


@Sendable
export class WorkerAppDataRequest {
  id: string;
  command: string;
  payload?: WorkerMessageType;

  constructor(id: string, command: string, payload?: WorkerMessageType) {
    this.id = id;
    this.command = command;
    this.payload = payload;
  }
}


export class WorkerResponse {
  id: number;
  ab: ArrayBuffer;
  type?: string;

  constructor(id: number, ab: ArrayBuffer, type?: string) {
    this.id = id;
    this.ab = ab;
    this.type = type;
  }
}

export interface WorkerCallback {
  result?: WorkerMessageType;
}

export interface PendingRequest {
  resolve: (value: WorkerMessageType) => void;
  reject: (reason?: string) => void;
}

// Plain structured-clone messages; Canvas feedback can contain large binary payloads.
export class WorkerCanvasRequest {
  type: string = 'canvasSync';
  deadline: number = Date.now() + 5000;
  requestId: number;
  body: string;
  structuredBody?: Object;
  constructor(requestId: number, body: string, structuredBody?: Object) {
    this.requestId = requestId; this.body = body; this.structuredBody = structuredBody;
  }
}
export class WorkerCanvasResult {
  command: string = 'canvasSyncResult';
  requestId: number;
  result: string;
  constructor(requestId: number, result: string) { this.requestId = requestId; this.result = result; }
}

export const DMP_NETWORK_INTERCEPT_TIMEOUT_MS = 5000;

// These messages stay on the native Worker port. The result may contain host credentials.
export class WorkerNetworkInterceptRequest {
  type: string = 'networkIntercept';
  deadline: number;
  requestId: number;
  body: string;

  constructor(requestId: number, body: string) {
    this.requestId = requestId;
    this.body = body;
    this.deadline = Date.now() + DMP_NETWORK_INTERCEPT_TIMEOUT_MS;
  }
}

export class WorkerNetworkInterceptResult {
  command: string = 'networkInterceptResult';
  requestId: number;
  result: string;

  constructor(requestId: number, result: string) {
    this.requestId = requestId;
    this.result = result;
  }
}

export class WorkerDestroyedResponse {
  type: string = 'destroyed';
}
class WorkerCanvasError {
  error: string;
  constructor(message: string) { this.error = message; }
}
export function canvasError(message: string): string {
  return JSON.stringify(new WorkerCanvasError(message));
}
