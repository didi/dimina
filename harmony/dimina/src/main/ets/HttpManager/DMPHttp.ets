import { http } from "@kit.NetworkKit"
import { DMPMap } from "../Utils/DMPMap";

export async function request(option: DMPRequestOption): Promise<http.HttpResponse> {
  return new DMPHttpTransfer().request(option);
}

function requestOptions(option: DMPRequestOption): http.HttpRequestOptions {
  return {
    method: option.methodType,
    extraData: option.body, //body string
    expectDataType: option.responseType === 'arraybuffer' ? http.HttpDataType.ARRAY_BUFFER : http.HttpDataType.STRING,
    usingCache: false,
    header: option.headers?.toJSON(),
    readTimeout: option.readTimeOut,
    connectTimeout: option.connectTimeout,
    usingProxy: false,
    caPath: undefined
  }
}

export interface DMPHttpHeaders {
  header: object;
  responseCode: number;
}

export function responseCookies(header: object, fallback?: string): string[] {
  const headers = DMPMap.toMap<string, string | string[]>(header);
  for (const key of headers.keys()) {
    if (key.toLowerCase() !== 'set-cookie') continue;
    const value = headers.get(key);
    if (Array.isArray(value)) return value as string[];
    if (typeof value === 'string' && value) return [value];
  }
  return fallback ? fallback.split(/\r?\n/).filter((cookie: string): boolean => !!cookie) : [];
}

export class DMPHttpTransfer {
  private transport?: http.HttpRequest = http.createHttp();
  private rejectPending?: (error: Error) => void;
  private abortCleanup?: () => void;
  private aborted: boolean = false;

  get isAborted(): boolean { return this.aborted; }

  request(option: DMPRequestOption, onHeaders?: (header: object) => void): Promise<http.HttpResponse> {
    return this.run<http.HttpResponse>((transport: http.HttpRequest) => {
      if (onHeaders) {
        transport.on('headersReceive', (header: object) => {
          if (this.transport === transport) onHeaders(header);
        });
      }
      return transport.request(option.url, requestOptions(option));
    });
  }

  stream(option: DMPRequestOption, onHeaders: (header: object) => void,
    onData: (data: ArrayBuffer) => void): Promise<DMPHttpHeaders> {
    return this.run<DMPHttpHeaders>(async (transport: http.HttpRequest) => {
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

  private async run<T>(perform: (transport: http.HttpRequest) => Promise<T>): Promise<T> {
    const transport = this.transport;
    if (!transport) throw new Error('abort');
    const cancelled = new Promise<T>((_resolve, reject) => {
      this.rejectPending = (error: Error): void => reject(error);
    });
    try {
      return await Promise.race([perform(transport), cancelled]);
    } finally {
      this.rejectPending = undefined;
      this.close();
    }
  }

  close(): void {
    const transport = this.transport;
    this.transport = undefined;
    transport?.destroy();
  }
}

export interface DMPRequestOption {
  headers?: DMPMap;
  body?: string | ArrayBuffer;
  responseType?: string;
  url: string;
  methodType: http.RequestMethod
  readTimeOut?: number
  connectTimeout?: number
}
