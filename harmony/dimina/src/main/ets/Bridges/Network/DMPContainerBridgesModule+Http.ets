
import { DMPNetServiceNext } from '../../HttpManager/DMPNetServiceNext';
import { DMPHttpTransfer, DMPNetworkRequestResolver, responseCookies } from '../../HttpManager/DMPHttp';
import { HTTP_NETWORK_TASK_API_NAMES } from './DMPHttpApiNames';
import { DMPContainerBridgesModule } from '../DMPContainerBridgesModule';
import { DMPBridgeCallback, DMPBridgeCallbackType } from '../DMPTSUtil';
import { BusinessError, request } from '@kit.BasicServicesKit';
import { http } from '@kit.NetworkKit';
import { util } from '@kit.ArkTS';
import fs from '@ohos.file.fs';
import { DMPMap } from '@didi-dimina/dimina/ets/Utils/DMPMap';
import { DMPContextUtils } from '../../Utils/DMPContextUtils';
import { DMPFileUrlConvertor, DMPVirtualFileConfig } from '../../Bundle/Util/DMPFileUrlConvertor';
import { DMPFilePathResolver } from '../../Bundle/Util/DMPFilePathResolver';
import { DMPFileManager } from '../../Bundle/Util/DMPFileManager';
import { WorkerAppData } from '../../Service/DMPSendableObjects';

const TASK_ID = '__diminaTaskId';
const TASK_EVENT = '__diminaTaskEvent';
const MAX_DOWNLOAD_BYTES = 200 * 1024 * 1024;

export class DMPContainerBridgesModuleHttp extends DMPContainerBridgesModule {
  private networkTasks: Map<string, DMPHttpTransfer> = new Map();
  private uploadTasks: Map<string, DMPHttpTransfer> = new Map();
  private interceptor?: DMPNetworkRequestResolver;

  constructor(app: WorkerAppData, interceptNetworkRequest?: DMPNetworkRequestResolver) {
    super(app);
    this.interceptor = interceptNetworkRequest;
  }

  getExportMethods(): string[] {
    return [...HTTP_NETWORK_TASK_API_NAMES, 'uploadFile', 'uploadFileTaskAbort'];
  }

  request(data: DMPMap, callback: DMPBridgeCallback) {
    const service = new DMPNetServiceNext(data, this.appData.appId, this.appData.jsAppVersion);
    const taskId = data.getString(TASK_ID);
    if (taskId || this.interceptor) {
      this.runNetworkTask('request', data, callback, (transport: DMPHttpTransfer): Promise<DMPMap> => {
        if (!taskId) return service.request(transport);
        const onHeaders = (header: object, statusCode?: number, cookies?: string[]): void => {
          this.emitTaskHeaders(data, callback, header, statusCode, cookies);
        };
        const onChunk = data.getBoolean('enableChunked') === true ? (chunk: ArrayBuffer): void => {
          const encoded = new util.Base64Helper().encodeToStringSync(new Uint8Array(chunk));
          this.emitTaskEvent(data, callback, new DMPMap({ type: 'chunk', data: {
            __diminaArrayBufferBase64: encoded
          } }));
        } : undefined;
        return service.request(transport, onHeaders, onChunk);
      });
      return;
    }

    service.request()
      .then(res => {
        this.invokeSuccessCallback(callback, res)
      })
      .catch((err: Error) => {
        this.invokeFailureCallback(callback, null, err.message)
      })
  }


  getNameFromFile(path: string): string {
    if (path) {
      let names = path.split("/")
      if (names && names.length > 0) {
        return names[names.length-1]
      }
    }
    return ''
  }

  getNameFromFileName(fileName:string):string{
    if (fileName) {
      let names = fileName.split(".")
      if (names && names.length > 0) {
        return names[0]
      }
    }
    return ''
  }

  getTypeFromFile(path: string): string {
    if (path) {
      let names = path.split(".")
      if (names && names.length > 0) {
        return names[names.length-1]
      }
    }
    return ''
  }

  downloadFile(data: DMPMap, callback: DMPBridgeCallback) {
    if (data.getString(TASK_ID) || this.interceptor) {
      this.runNetworkTask('downloadFile', data, callback, (transport: DMPHttpTransfer): Promise<DMPMap> => {
        return this.streamDownload(data, callback, transport);
      });
      return;
    }
    const url: string = data.get('url')
    const context = DMPContextUtils.getUIAbilityContext()
    const timestamp = new Date().getTime().toString();
    const fileType: string = this.safeExtension(url, 'tmp')
    const directory = `${DMPFilePathResolver.tempRoot(this.currentAppId())}/downloadFile`;
    DMPFilePathResolver.ensureDirectory(directory);
    const localPath: string = `${directory}/${timestamp}.${fileType}`
    try {
      request.downloadFile(context, {
        url: url,
        filePath: localPath
      }).then((downloadTask) => {
        downloadTask.on('complete', () => {
          const tempFilePath = DMPFileUrlConvertor.vPathFromLocalPath(localPath)
          const params = new DMPMap()
          params.set('tempFilePath', tempFilePath)
          params.set('statusCode', 200)
          this.invokeSuccessCallback(callback, params)
        })
        downloadTask.on('fail', (errorCode: number) => {
          this.invokeFailureCallback(callback, null, `downloadFile:fail ${errorCode}`)
        })
      }).catch((err: BusinessError) => {
        this.invokeFailureCallback(callback, null, `downloadFile:fail ${err.message}`)
      });
    } catch (err) {
      this.invokeFailureCallback(callback, null, `downloadFile:fail ${err}`)
    }

  }

  abortNetworkTask(data: DMPMap, _callback: DMPBridgeCallback): void {
    const id = data.getString(TASK_ID);
    if (id) this.networkTasks.get(id)?.cancel();
  }

  dispose(): void {
    const tasks = Array.from(this.networkTasks.values());
    this.networkTasks.clear();
    tasks.forEach((task: DMPHttpTransfer) => task.cancel());
    const uploads = Array.from(this.uploadTasks.values());
    this.uploadTasks.clear();
    uploads.forEach((task: DMPHttpTransfer) => task.cancel());
  }

  private async runNetworkTask(name: string, data: DMPMap, callback: DMPBridgeCallback,
    run: (transport: DMPHttpTransfer) => Promise<DMPMap>): Promise<void> {
    const id = data.getString(TASK_ID) || util.generateRandomUUID();
    if (this.networkTasks.has(id)) {
      this.invokeFailureCallback(callback, null, `${name}:fail duplicate task`);
      return;
    }
    let transport: DMPHttpTransfer | undefined;
    let result: DMPMap | undefined;
    let failure: string = '';
    try {
      transport = new DMPHttpTransfer(this.interceptor);
      this.networkTasks.set(id, transport);
      result = await run(transport);
    } catch (error) {
      const message = (error as Error).message ?? String(error);
      failure = message.startsWith(`${name}:fail`) ? message : `${name}:fail ${message}`;
    } finally {
      transport?.close();
    }
    if (transport && this.networkTasks.get(id) !== transport) return;
    this.networkTasks.delete(id);
    if (result) this.invokeSuccessCallback(callback, result);
    else this.invokeFailureCallback(callback, null, failure);
  }

  private emitTaskEvent(data: DMPMap, callback: DMPBridgeCallback, payload: DMPMap): void {
    const callbackId = data.getString(TASK_EVENT);
    if (callbackId && callback) callback(payload, DMPBridgeCallbackType.Success, callbackId);
  }

  private emitTaskHeaders(data: DMPMap, callback: DMPBridgeCallback, header: object,
    statusCode?: number, cookies?: string[]): void {
    const headerMap = new DMPMap(header);
    const statusLine = headerMap.getString('status-line');
    const status = typeof statusLine === 'string' ? /^HTTP\/\S+\s+(\d{3})(?:\s|$)/i.exec(statusLine) : null;
    const resolvedStatus = typeof statusCode === 'number' && Number.isFinite(statusCode)
      ? statusCode : (status ? Number(status[1]) : undefined);
    const payload = new DMPMap({ type: 'headers', header: header, cookies: cookies ?? responseCookies(header) });
    if (resolvedStatus !== undefined) payload.set('statusCode', resolvedStatus);
    this.emitTaskEvent(data, callback, payload);
  }

  private extractContentLength(headers: object): number {
    let raw: Object | undefined;
    Object.keys(headers).forEach((key: string): void => {
      if (raw === undefined && key.toLowerCase() === 'content-length') {
        raw = (headers as Record<string, Object>)[key];
      }
    });
    if (raw === undefined) return 0;
    const parts: string[] = Array.isArray(raw)
      ? (raw as string[]).map((item: string): string => String(item).trim())
      : String(raw).split(',').map((item: string): string => item.trim());
    const valid = parts.filter((item: string): boolean => item.length > 0);
    if (valid.length === 0) return 0;
    const first = Number(valid[0]);
    if (!Number.isFinite(first) || first <= 0) return 0;
    if (valid.some((item: string): boolean => Number(item) !== first)) return 0;
    return first;
  }

  private async streamDownload(data: DMPMap, callback: DMPBridgeCallback, transport: DMPHttpTransfer): Promise<DMPMap> {
    const url = data.getString('url');
    if (!url) throw new Error('url is required');
    const appId = this.currentAppId();
    const filePath = data.getString('filePath');
    const token = util.generateRandomUUID();
    const fileName = `${token}.${this.safeExtension(url, 'tmp')}`;
    const tempFilePath = `${DMPVirtualFileConfig.getPrefix()}tmp/downloadFile/${fileName}`;
    const requestedTimeout = data.getNumber('timeout') ?? 60000;
    const timeout = requestedTimeout > 0 ? requestedTimeout : 60000;
    const header = new DMPMap(data.getObject('header'));
    let destination = '';
    let stagePath = '';
    let file: fs.File | undefined;
    const prepare = (): void => {
      if (!filePath) DMPFilePathResolver.ensureDirectory(`${DMPFilePathResolver.tempRoot(appId)}/downloadFile`);
      destination = DMPFilePathResolver.resolve(filePath || tempFilePath, appId);
      if (fs.accessSync(destination) && fs.statSync(destination).isDirectory()) throw new Error('invalid filePath');
      stagePath = `${destination}.part-${token}`;
      file = fs.openSync(stagePath, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.NOFOLLOW);
    };
    const cleanup = (): void => {
      try { if (file) fs.closeSync(file); } catch (_) { /* Preserve the transport error. */ }
      file = undefined;
      try { if (stagePath && fs.accessSync(stagePath)) fs.unlinkSync(stagePath); } catch (_) { /* Best-effort cleanup. */ }
    };
    // Worker teardown can terminate this thread before the download promise runs its finally handler.
    transport.setAbortCleanup(cleanup);
    let written = 0;
    let expected = 0;
    let lastPercent = -1;
    let lastReportedSize = -1;
    const reportProgress = (finished: boolean): void => {
      const progress = finished ? 100 : expected > 0 ? Math.min(99, Math.floor(written * 100 / expected)) : 0;
      if (lastPercent === progress && (expected > 0 || written - lastReportedSize < 64 * 1024)) return;
      lastPercent = progress;
      lastReportedSize = written;
      this.emitTaskEvent(data, callback, new DMPMap({ type: 'progress', progress: progress,
        totalBytesWritten: written, totalBytesExpectedToWrite: finished ? written : expected }));
    };
    try {
      const response = await transport.stream({
        api: 'downloadFile',
        url: url, methodType: http.RequestMethod.GET, headers: header,
        responseType: 'arraybuffer', readTimeOut: timeout, connectTimeout: timeout },
      (headers: object, statusCode?: number, cookies?: string[]) => {
        expected = this.extractContentLength(headers);
        this.emitTaskHeaders(data, callback, headers, statusCode, cookies);
        if (expected > MAX_DOWNLOAD_BYTES) throw new Error('file too large');
      }, (chunk: ArrayBuffer) => {
        if (!file) throw new Error('could not write download');
        if (written + chunk.byteLength > MAX_DOWNLOAD_BYTES) throw new Error('file too large');
        let remaining = chunk;
        while (remaining.byteLength > 0) {
          const count = fs.writeSync(file.fd, remaining);
          if (count <= 0) throw new Error('could not write download');
          written += count;
          if (count === remaining.byteLength) break;
          remaining = remaining.slice(count);
        }
        reportProgress(false);
      }, prepare);
      reportProgress(true);
      if (transport.isAborted) throw new Error('abort');
      if (!file) throw new Error('could not write download');
      fs.closeSync(file.fd);
      file = undefined;
      fs.renameSync(stagePath, destination);
      const result = new DMPMap({ statusCode: response.responseCode, errMsg: 'downloadFile:ok' });
      if (filePath) result.set('filePath', filePath);
      else result.set('tempFilePath', tempFilePath);
      return result;
    } finally {
      transport.setAbortCleanup();
      cleanup();
    }
  }

  uploadFile(param: DMPMap, callback: DMPBridgeCallback): void {
    this.runUpload(param, callback);
  }

  private async runUpload(param: DMPMap, callback: DMPBridgeCallback): Promise<void> {
    const url = param.getString('url') ?? '';
    const virtualFilePath = param.getString('filePath') ?? '';
    const name = param.getString('name') ?? '';
    const taskId = param.getString('taskId') || util.generateRandomUUID();
    const progressCallbackId = param.getString('progressCallback') ?? '';
    const headersCallbackId = param.getString('headersCallback') ?? '';
    const requestedTimeout = param.getNumber('timeout') ?? 60000;
    const timeout = requestedTimeout > 0 ? requestedTimeout : 60000;

    if (this.uploadTasks.has(taskId)) {
      this.finishUpload(callback, new DMPMap({ errMsg: 'uploadFile:fail duplicate task' }), DMPBridgeCallbackType.Fail);
      return;
    }
    if (!url || !virtualFilePath || !name) {
      this.finishUpload(callback, new DMPMap({ errMsg: 'uploadFile:fail missing required parameters' }),
        DMPBridgeCallbackType.Fail);
      return;
    }

    const transport = new DMPHttpTransfer(this.interceptor);
    this.uploadTasks.set(taskId, transport);
    let result: DMPMap;
    let type = DMPBridgeCallbackType.Fail;
    try {
      const appId = this.currentAppId();
      const appVersion = this.appData.jsAppVersion;
      const packageRoot = appVersion ? DMPFileManager.sharedInstance().getJSAppVersionDir(appId, appVersion)
        : this.app?.bundleManager?.getCurrentJSAppDir();
      const filePath = DMPFilePathResolver.resolve(
        virtualFilePath, appId, packageRoot);
      const fileName = this.getNameFromFile(filePath);
      const multiFormDataList: Array<http.MultiFormData> = [];
      const rawFormData: object | undefined = param.getObject('formData');
      if (rawFormData) {
        DMPMap.toMap<string, object>(rawFormData).forEach((value: object, key: string) => {
          multiFormDataList.push({
            name: key,
            contentType: 'text/plain; charset=utf-8',
            data: String(value)
          });
        });
      }
      multiFormDataList.push({
        name: name,
        contentType: 'application/octet-stream',
        remoteFileName: fileName,
        filePath: filePath
      });

      const headerMap = new DMPMap(param.getObject('header'));
      let hasContentType = false;
      headerMap.toMap<string, string>().forEach((_value: string, key: string) => {
        if (key.toLowerCase() === 'content-type') {
          hasContentType = true;
          headerMap.set(key, 'multipart/form-data');
        }
      });
      if (!hasContentType) {
        headerMap.set('Content-Type', 'multipart/form-data');
      }

      const response = await transport.request({
        api: 'uploadFile',
        url: url,
        methodType: http.RequestMethod.POST,
        headers: headerMap,
        multipart: multiFormDataList,
        readTimeOut: timeout,
        connectTimeout: timeout
      }, (headers: object): void => {
        this.emitUploadEvent(callback, headersCallbackId, new DMPMap({ header: headers }));
      }, (total: number, sent: number): void => {
        const progress = total > 0 ? Math.min(100, Math.max(0, Math.floor(sent * 100 / total))) : 0;
        this.emitUploadEvent(callback, progressCallbackId, new DMPMap({
          progress: progress, totalBytesSent: sent, totalBytesExpectedToSend: total
        }));
      });
      result = new DMPMap({ data: String(response.result), statusCode: response.responseCode, errMsg: 'uploadFile:ok' });
      type = DMPBridgeCallbackType.Success;
    } catch (error) {
      const message = (error as Error).message ?? String(error);
      result = new DMPMap({ errMsg: `uploadFile:fail ${message}` });
    } finally {
      transport.close();
    }
    if (this.uploadTasks.get(taskId) === transport) {
      this.uploadTasks.delete(taskId);
      this.finishUpload(callback, result, type);
    }
  }

  private safeExtension(path: string, fallback: string): string {
    const cleanPath = path.split('?')[0].split('#')[0];
    const dotIndex = cleanPath.lastIndexOf('.');
    const extension = dotIndex >= 0 ? cleanPath.substring(dotIndex + 1).toLowerCase() : '';
    return /^[a-z0-9]{1,10}$/.test(extension) ? extension : fallback;
  }

  uploadFileTaskAbort(param: DMPMap, _callback: DMPBridgeCallback): void {
    const taskId = param.getString('taskId');
    if (taskId) this.uploadTasks.get(taskId)?.cancel();
  }

  private emitUploadEvent(callback: DMPBridgeCallback, callbackId: string, payload: DMPMap): void {
    if (callbackId) {
      callback(payload, DMPBridgeCallbackType.Success, callbackId);
    }
  }

  private finishUpload(callback: DMPBridgeCallback, result: DMPMap, type: DMPBridgeCallbackType): void {
    callback(result, type);
    callback(result, DMPBridgeCallbackType.Complete);
  }
}
