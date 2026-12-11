import { http } from "@kit.NetworkKit"
import { DMPMap } from "../Utils/DMPMap";
import { DMPHttpResponse, DMPInterceptedHttp, DMPInterceptedHttpOptions } from './DMPInterceptedHttp';
import { DMPNetworkApi, DMPNetworkRequest } from './DMPNetworkInterceptor';

export async function request(option: DMPRequestOption): Promise<DMPHttpResponse> {
  return new DMPHttpTransfer().request(option);
}

function requestOptions(option: DMPRequestOption): http.HttpRequestOptions {
  const options: http.HttpRequestOptions = {
    method: option.methodType,
    extraData: option.body, //body string
    expectDataType: option.responseType === 'arraybuffer' ? http.HttpDataType.ARRAY_BUFFER : http.HttpDataType.STRING,
    usingCache: false,
    header: option.headers?.toJSON(),
    readTimeout: option.readTimeOut,
    connectTimeout: option.connectTimeout,
  };
  if (option.multipart) options.multiFormDataList = option.multipart;
  else options.usingProxy = false;
  return options;
}

export interface DMPHttpHeaders {
  header: object;
  responseCode: number;
  cookies?: string;
}

export function responseCookies(header: object, fallback?: string): string[] {
  const headers = DMPMap.toMap<string, string | string[]>(header);
  let headerStringCookie: string | undefined;
  for (const key of headers.keys()) {
    if (key.toLowerCase() !== 'set-cookie') continue;
    const value = headers.get(key);
    if (Array.isArray(value)) return value as string[];
    if (typeof value === 'string' && value) headerStringCookie = value;
  }
  if (fallback) {
    const parsed = fallback.split(/\r?\n/).filter((cookie: string): boolean => !!cookie);
    if (parsed.length > 0) return parsed;
  }
  return headerStringCookie ? [headerStringCookie] : [];
}

export type DMPNetworkRequestResolver = (request: DMPNetworkRequest) => Promise<DMPNetworkRequest | null>;

export class DMPHttpTransfer {
  private transport?: http.HttpRequest;
  private interceptedTransport?: DMPInterceptedHttp;
  private rejectPending?: (error: Error) => void;
  private abortCleanup?: () => void;
  private aborted: boolean = false;
  private closed: boolean = false;
  private interceptor?: DMPNetworkRequestResolver;

  constructor(interceptor?: DMPNetworkRequestResolver) {
    this.interceptor = interceptor;
  }

  get isAborted(): boolean { return this.aborted; }

  request(option: DMPRequestOption,
    onHeaders?: (header: object, statusCode?: number, cookies?: string[]) => void,
    onProgress?: (total: number, sent: number) => void): Promise<DMPHttpResponse> {
    return this.run<DMPHttpResponse>(async () => {
      if (this.interceptor) {
        const approved = await this.approve(option, this.interceptor);
        return this.interceptedTransfer().send(approved, option, onHeaders, undefined, onProgress);
      }
      const transport = this.nativeTransfer();
      if (onHeaders) {
        transport.on('headersReceive', (header: object) => {
          if (this.transport === transport) onHeaders(header);
        });
      }
      if (onProgress) {
        transport.on('dataSendProgress', (info: http.DataSendProgressInfo) => {
          if (this.transport === transport) onProgress(info.totalSize, info.sendSize);
        });
      }
      const response = await transport.request(option.url, requestOptions(option));
      return { header: response.header, responseCode: response.responseCode, result: response.result,
        cookies: response.cookies };
    });
  }

  stream(option: DMPRequestOption,
    onHeaders: (header: object, statusCode?: number, cookies?: string[]) => void,
    onData: (data: ArrayBuffer) => void, prepare?: () => void): Promise<DMPHttpHeaders> {
    return this.run<DMPHttpHeaders>(async () => {
      if (this.interceptor) {
        const approved = await this.approve(option, this.interceptor);
        const transport = this.interceptedTransfer();
        prepare?.();
        const response = await transport.send(approved, option, onHeaders, onData);
        return { header: response.header, responseCode: response.responseCode, cookies: response.cookies };
      }
      prepare?.();
      const transport = this.nativeTransfer();
      let responseHeaders: object = new Object();
      const endOfBody = new Promise<void>((resolve, reject) => {
        transport.on('headersReceive', (header: object) => {
          if (this.transport !== transport) return;
          responseHeaders = header;
          try { onHeaders(header); } catch (error) { reject(error); }
        });
        transport.on('dataReceive', (data: ArrayBuffer) => {
          if (this.transport !== transport) return;
          try { onData(data); } catch (error) { reject(error); }
        });
        transport.on('dataEnd', () => resolve());
      });
      const options = requestOptions(option);
      const responseCodes = await Promise.all([transport.requestInStream(option.url, options), endOfBody]);
      return { header: responseHeaders, responseCode: responseCodes[0] };
    });
  }

  cancel(): void {
    if (this.aborted) return;
    this.aborted = true;
    this.abortCleanup?.();
    this.abortCleanup = undefined;
    this.rejectPending?.(new Error('abort'));
    this.close();
  }

  setAbortCleanup(cleanup?: () => void): void {
    this.abortCleanup = cleanup;
  }

  private async run<T>(perform: () => Promise<T>): Promise<T> {
    if (this.closed) throw new Error('abort');
    const cancelled = new Promise<T>((_resolve, reject) => {
      this.rejectPending = (error: Error): void => reject(error);
    });
    try {
      return await Promise.race([perform(), cancelled]);
    } finally {
      this.rejectPending = undefined;
      this.close();
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    const transport = this.transport;
    this.transport = undefined;
    transport?.destroy();
    this.interceptedTransport?.close();
    this.interceptedTransport = undefined;
  }

  private nativeTransfer(): http.HttpRequest {
    const transport = http.createHttp();
    this.transport = transport;
    return transport;
  }

  private interceptedTransfer(): DMPInterceptedHttp {
    if (this.closed) throw new Error('abort');
    const transport = new DMPInterceptedHttp();
    this.interceptedTransport = transport;
    return transport;
  }

  private async approve(option: DMPRequestOption, interceptor: DMPNetworkRequestResolver): Promise<DMPNetworkRequest> {
    const headers: Record<string, string> = {};
    option.headers?.toMap<string, Object>().forEach((value: Object, key: string): void => {
      if (key === '__proto__') return;
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') headers[key] = String(value);
    });
    const request: DMPNetworkRequest = {
      api: option.api,
      url: option.url,
      method: option.methodType,
      headers: headers
    };
    let approved: DMPNetworkRequest | null;
    try { approved = await interceptor(request); } catch (_) { approved = null; }
    if (!approved) throw new Error('blocked by host network interceptor');
    return approved;
  }
}

export interface DMPRequestOption extends DMPInterceptedHttpOptions {
  api: DMPNetworkApi;
  headers?: DMPMap;
  url: string;
  methodType: http.RequestMethod
}
