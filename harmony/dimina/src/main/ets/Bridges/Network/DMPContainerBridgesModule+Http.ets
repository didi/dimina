
import { DMPNetServiceNext } from '../../HttpManager/DMPNetServiceNext';
import { DMPHttpTransfer, responseCookies } from '../../HttpManager/DMPHttp';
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

const TASK_ID = '__diminaTaskId';
const TASK_EVENT = '__diminaTaskEvent';
const MAX_DOWNLOAD_BYTES = 200 * 1024 * 1024;

export class DMPContainerBridgesModuleHttp extends DMPContainerBridgesModule {
  private networkTasks: Map<string, DMPHttpTransfer> = new Map();
  private uploadTasks: Map<string, http.HttpRequest> = new Map();
  private uploadCallbacks: Map<string, DMPBridgeCallback> = new Map();
  private settledUploadTasks: Set<string> = new Set();

  getExportMethods(): string[] {
    return [...HTTP_NETWORK_TASK_API_NAMES, 'uploadFile', 'uploadFileTaskAbort'];
  }

  request(data: DMPMap, callback: DMPBridgeCallback) {
    const service = new DMPNetServiceNext(data, this.appData.appId, this.appData.jsAppVersion);
    if (data.getString(TASK_ID)) {
      this.runNetworkTask('request', data, callback, (transport: DMPHttpTransfer): Promise<DMPMap> => {
        const onHeaders = (header: object): void => this.emitTaskHeaders(data, callback, header);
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
    if (data.getString(TASK_ID)) {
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
  }

  private async runNetworkTask(name: string, data: DMPMap, callback: DMPBridgeCallback,
    run: (transport: DMPHttpTransfer) => Promise<DMPMap>): Promise<void> {
    const id = data.getString(TASK_ID) ?? '';
    if (this.networkTasks.has(id)) {
      this.invokeFailureCallback(callback, null, `${name}:fail duplicate task`);
      return;
    }
    let transport: DMPHttpTransfer | undefined;
    let result: DMPMap | undefined;
    let failure: string = '';
    try {
      transport = new DMPHttpTransfer();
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

  private emitTaskHeaders(data: DMPMap, callback: DMPBridgeCallback, header: object): void {
    const headerMap = new DMPMap(header);
    const statusLine = headerMap.getString('status-line');
    const status = typeof statusLine === 'string' ? /^HTTP\/\S+\s+(\d{3})(?:\s|$)/i.exec(statusLine) : null;
    const payload = new DMPMap({ type: 'headers', header: header, cookies: responseCookies(header) });
    if (status) payload.set('statusCode', Number(status[1]));
    this.emitTaskEvent(data, callback, payload);
  }

  private async streamDownload(data: DMPMap, callback: DMPBridgeCallback, transport: DMPHttpTransfer): Promise<DMPMap> {
    const url = data.getString('url');
    if (!url) throw new Error('url is required');
    const appId = this.currentAppId();
    const filePath = data.getString('filePath');
    const token = util.generateRandomUUID();
    const fileName = `${token}.${this.safeExtension(url, 'tmp')}`;
    const tempFilePath = `${DMPVirtualFileConfig.getPrefix()}tmp/downloadFile/${fileName}`;
    if (!filePath) DMPFilePathResolver.ensureDirectory(`${DMPFilePathResolver.tempRoot(appId)}/downloadFile`);
    const destination = DMPFilePathResolver.resolve(filePath || tempFilePath, appId);
    if (fs.accessSync(destination) && fs.statSync(destination).isDirectory()) throw new Error('invalid filePath');
    const stagePath = `${destination}.part-${token}`;
    const requestedTimeout = data.getNumber('timeout') ?? 60000;
    const timeout = requestedTimeout > 0 ? requestedTimeout : 60000;
    const header = new DMPMap(data.getObject('header'));
    let file: fs.File | undefined = fs.openSync(stagePath, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.NOFOLLOW);
    const fd = file.fd;
    const cleanup = (): void => {
      try { if (file) fs.closeSync(file); } catch (_) { /* Preserve the transport error. */ }
      file = undefined;
      try { if (fs.accessSync(stagePath)) fs.unlinkSync(stagePath); } catch (_) { /* Best-effort cleanup on I/O errors. */ }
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
      const response = await transport.stream({ url: url, methodType: http.RequestMethod.GET, headers: header,
        responseType: 'arraybuffer', readTimeOut: timeout, connectTimeout: timeout }, (headers: object) => {
        const map = new DMPMap(headers);
        const length = Number(map.get('content-length') ?? map.get('Content-Length'));
        expected = Number.isFinite(length) && length > 0 ? length : 0;
        this.emitTaskHeaders(data, callback, headers);
        if (expected > MAX_DOWNLOAD_BYTES) throw new Error('file too large');
      }, (chunk: ArrayBuffer) => {
        if (written + chunk.byteLength > MAX_DOWNLOAD_BYTES) throw new Error('file too large');
        let remaining = chunk;
        while (remaining.byteLength > 0) {
          const count = fs.writeSync(fd, remaining);
          if (count <= 0) throw new Error('could not write download');
          written += count;
          if (count === remaining.byteLength) break;
          remaining = remaining.slice(count);
        }
        reportProgress(false);
      });
      reportProgress(true);
      if (transport.isAborted) throw new Error('abort');
      fs.closeSync(fd);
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
    const url = param.getString('url') ?? '';
    const virtualFilePath = param.getString('filePath') ?? '';
    const name = param.getString('name') ?? '';
    const taskId = param.getString('taskId') ?? `${Date.now()}`;
    const progressCallbackId = param.getString('progressCallback') ?? '';
    const headersCallbackId = param.getString('headersCallback') ?? '';
    const requestedTimeout = param.getNumber('timeout') ?? 60000;
    const timeout = requestedTimeout > 0 ? requestedTimeout : 60000;

    this.uploadCallbacks.set(taskId, callback);
    if (!url || !virtualFilePath || !name) {
      this.finishUpload(taskId, callback, false, 'uploadFile:fail missing required parameters');
      return;
    }

    try {
      const filePath = DMPFilePathResolver.resolve(
        virtualFilePath, this.currentAppId(), this.app.bundleManager.getCurrentJSAppDir());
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

      const uploadRequest = http.createHttp();
      this.uploadTasks.set(taskId, uploadRequest);
      uploadRequest.on('dataSendProgress', (progressInfo: http.DataSendProgressInfo) => {
        if (this.settledUploadTasks.has(taskId)) {
          return;
        }
        const progress = progressInfo.totalSize > 0
          ? Math.min(100, Math.max(0, Math.floor(progressInfo.sendSize * 100 / progressInfo.totalSize)))
          : 0;
        this.emitUploadEvent(callback, progressCallbackId, new DMPMap({
          progress: progress,
          totalBytesSent: progressInfo.sendSize,
          totalBytesExpectedToSend: progressInfo.totalSize
        }));
      });
      uploadRequest.on('headersReceive', (headers: object) => {
        if (!this.settledUploadTasks.has(taskId)) {
          this.emitUploadEvent(callback, headersCallbackId, new DMPMap({ header: headers }));
        }
      });

      const uploadOptions: http.HttpRequestOptions = {
        method: http.RequestMethod.POST,
        header: headerMap.toObject<object>(),
        multiFormDataList: multiFormDataList,
        expectDataType: http.HttpDataType.STRING,
        usingCache: false,
        readTimeout: timeout,
        connectTimeout: timeout
      };
      uploadRequest.request(url, uploadOptions)
        .then((response: http.HttpResponse) => {
          const responseData = typeof response.result === 'string'
            ? response.result
            : String(response.result);
          this.finishUpload(taskId, callback, true, 'uploadFile:ok',
            Number(response.responseCode), responseData);
        })
        .catch((error: BusinessError) => {
          if (this.settledUploadTasks.has(taskId)) {
            this.settledUploadTasks.delete(taskId);
            return;
          }
          this.finishUpload(taskId, callback, false, `uploadFile:fail ${error.message}`);
        });
    } catch (error) {
      this.finishUpload(taskId, callback, false, `uploadFile:fail ${String(error)}`);
    }
  }

  private safeExtension(path: string, fallback: string): string {
    const cleanPath = path.split('?')[0].split('#')[0];
    const dotIndex = cleanPath.lastIndexOf('.');
    const extension = dotIndex >= 0 ? cleanPath.substring(dotIndex + 1).toLowerCase() : '';
    return /^[a-z0-9]{1,10}$/.test(extension) ? extension : fallback;
  }

  uploadFileTaskAbort(param: DMPMap, _callback: DMPBridgeCallback): void {
    const taskId = param.getString('taskId') ?? '';
    if (!taskId || this.settledUploadTasks.has(taskId)) {
      return;
    }
    const task = this.uploadTasks.get(taskId);
    const callback = this.uploadCallbacks.get(taskId);
    if (callback) {
      this.finishUpload(taskId, callback, false, 'uploadFile:fail abort', 0, '', true);
    }
    task?.destroy();
    setTimeout(() => this.settledUploadTasks.delete(taskId), 5000);
  }

  private emitUploadEvent(callback: DMPBridgeCallback, callbackId: string, payload: DMPMap): void {
    if (callbackId) {
      callback(payload, DMPBridgeCallbackType.Success, callbackId);
    }
  }

  private finishUpload(taskId: string, callback: DMPBridgeCallback, success: boolean, errMsg: string,
    statusCode: number = 0, responseData: string = '', keepSettled: boolean = false): void {
    if (this.settledUploadTasks.has(taskId)) {
      return;
    }
    this.settledUploadTasks.add(taskId);
    const task = this.uploadTasks.get(taskId);
    this.uploadTasks.delete(taskId);
    this.uploadCallbacks.delete(taskId);

    const result = success
      ? new DMPMap({ data: responseData, statusCode: statusCode, errMsg: errMsg })
      : new DMPMap({ errMsg: errMsg });
    callback(result, success ? DMPBridgeCallbackType.Success : DMPBridgeCallbackType.Fail);
    callback(result, DMPBridgeCallbackType.Complete);
    if (!keepSettled) {
      task?.destroy();
    }

    if (!keepSettled) {
      Promise.resolve(true).then(() => this.settledUploadTasks.delete(taskId));
    }
  }
}
