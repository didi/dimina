import { rcp } from '@kit.RemoteCommunicationKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { util } from '@kit.ArkTS';
import { http } from '@kit.NetworkKit';
import { DMPLogger } from '../EventTrack/DMPLogger';
import { Tags } from '../EventTrack/Tags';
import { DMPNetworkRequest } from './DMPNetworkInterceptor';

const RCP_ERROR_TIMEOUT = 1007900028;
const RCP_ERROR_CANCELED = 1007900992;

export interface DMPHttpResponse {
  header: object;
  responseCode: number;
  result: string | object | ArrayBuffer;
  cookies?: string;
}

export interface DMPInterceptedHttpOptions {
  body?: string | ArrayBuffer;
  multipart?: http.MultiFormData[];
  responseType?: string;
  readTimeOut?: number;
  connectTimeout?: number;
}

function normalizeResponseHeaders(headers?: rcp.ResponseHeaders): Record<string, string> {
  const normalized: Record<string, string> = {};
  if (!headers) return normalized;
  Object.keys(headers).forEach((key: string): void => {
    const value: string | string[] | undefined = headers[key];
    if (value === undefined) return;
    if (Array.isArray(value)) {
      const parts = value.filter((item: string | undefined): boolean => typeof item === 'string');
      if (parts.length > 0) normalized[key] = parts.join(', ');
      return;
    }
    if (typeof value === 'string') {
      normalized[key] = value;
    }
  });
  return normalized;
}

function extractResponseCookies(headers?: rcp.ResponseHeaders): string[] {
  const cookies: string[] = [];
  if (!headers) return cookies;
  Object.keys(headers).forEach((key: string): void => {
    if (key.toLowerCase() !== 'set-cookie') return;
    const value: string | string[] | undefined = headers[key];
    if (Array.isArray(value)) {
      value.forEach((item: string | undefined): void => {
        if (typeof item === 'string' && item.length > 0) cookies.push(item);
      });
    } else if (typeof value === 'string' && value.length > 0) {
      cookies.push(value);
    }
  });
  return cookies;
}

export class DMPInterceptedHttp {
  private session?: rcp.Session;

  async send(request: DMPNetworkRequest, options: DMPInterceptedHttpOptions,
    onHeaders?: (header: object, statusCode?: number, cookies?: string[]) => void,
    onData?: (chunk: ArrayBuffer) => void, onProgress?: (total: number, sent: number) => void): Promise<DMPHttpResponse> {
    let callbackError: Error | undefined;
    let currentStatusCode: number | undefined;
    let rejectCallback: ((error: Error) => void) | undefined;
    const callbackFailure = new Promise<rcp.Response>((_resolve, reject) => {
      rejectCallback = (error: Error): void => reject(error);
    });
    const failCallback = (error: Error): void => {
      callbackError = error;
      try { this.session?.cancel(); } catch (_) {}
      rejectCallback?.(error);
    };
    const events: rcp.HttpEventsHandler = {
      onStatusCodeReceive: onHeaders ? (statusCode: number): void => {
        if (!this.session || callbackError) return;
        currentStatusCode = statusCode;
      } : undefined,
      onHeaderReceive: onHeaders ? (headers: rcp.ResponseHeaders): void => {
        if (!this.session || callbackError) return;
        // Skip interim 1xx responses (e.g. 100 Continue) so JS receives only the final headers.
        if (currentStatusCode !== undefined && currentStatusCode >= 100 && currentStatusCode < 200) return;
        try {
          onHeaders(normalizeResponseHeaders(headers), currentStatusCode, extractResponseCookies(headers));
        } catch (error) {
          failCallback(error as Error);
        }
      } : undefined,
      onDataReceive: onData ? (chunk: ArrayBuffer): number => {
        if (!this.session || callbackError) return 0;
        try {
          onData(chunk);
          return chunk.byteLength;
        } catch (error) {
          failCallback(error as Error);
          return 0;
        }
      } : undefined,
      onUploadProgress: onProgress ? (total: number, sent: number): void => {
        if (!this.session || callbackError) return;
        try { onProgress(total, sent); } catch (error) { failCallback(error as Error); }
      } : undefined
    };
    try {
      const headers: rcp.RequestHeaders = {};
      Object.keys(request.headers).forEach((key: string): void => {
        // RCP generates Content-Type with the boundary that it uses in the multipart body.
        if (!options.multipart || key.toLowerCase() !== 'content-type') headers[key] = request.headers[key];
      });
      const body = options.multipart ? this.multipart(options.multipart) : options.body;
      const target = new rcp.Request(request.url, request.method, headers, body);
      const session = rcp.createSession({
        requestConfiguration: {
          // NetworkKit cannot disable redirects on the supported Harmony SDK versions.
          transfer: {
            autoRedirect: false,
            timeout: { connectMs: options.connectTimeout, transferMs: options.readTimeOut }
          },
          tracing: { httpEventsHandler: events },
          proxy: 'no-proxy'
        }
      });
      this.session = session;
      const fetch = Promise.resolve().then((): Promise<rcp.Response> => {
        if (this.session !== session) throw new Error('abort');
        return session.fetch(target);
      });
      const response = await Promise.race([fetch, callbackFailure]);
      if (callbackError) throw callbackError;
      const bytes = response.body ?? new ArrayBuffer(0);
      const result = options.responseType === 'arraybuffer' ? bytes
        : util.TextDecoder.create('utf-8').decodeToString(new Uint8Array(bytes));
      const cookies = extractResponseCookies(response.headers);
      return {
        header: normalizeResponseHeaders(response.headers),
        responseCode: response.statusCode,
        result: result,
        cookies: cookies.length > 0 ? cookies.join('\n') : undefined,
      };
    } catch (error) {
      if (callbackError) throw callbackError;
      const errMessage = (error as Error)?.message;
      const code = (error as BusinessError)?.code;
      if (errMessage === 'abort' || code === RCP_ERROR_CANCELED) {
        throw new Error('abort');
      }
      if (errMessage === 'invalid form field') {
        throw new Error('invalid form field');
      }
      // Log only the structured numeric code; RCP error messages may include outgoing request details.
      DMPLogger.e(Tags.NETWORK, `intercepted http failed code=${code ?? 'unknown'}`);
      throw new Error(code === RCP_ERROR_TIMEOUT ? 'timeout' : 'network request failed');
    } finally {
      this.close();
    }
  }

  close(): void {
    const session = this.session;
    this.session = undefined;
    if (!session) return;
    // Cleanup failures must not override the network or task result.
    try { session.cancel(); } catch (_) {}
    try { session.close(); } catch (_) {}
  }

  private multipart(parts: http.MultiFormData[]): rcp.MultipartForm {
    const values = new Map<string, rcp.MultipartFormFieldValue[]>();
    parts.forEach((part: http.MultiFormData): void => {
      const fields = values.get(part.name) ?? [];
      if (part.filePath) {
        const file: rcp.FormFieldFileValue = {
          contentOrPath: part.filePath,
          remoteFileName: part.remoteFileName,
          contentType: part.contentType
        };
        fields.push(file);
      } else {
        fields.push(String(part.data ?? ''));
      }
      values.set(part.name, fields);
    });
    const fields: rcp.MultipartFormFields = {};
    values.forEach((parts: rcp.MultipartFormFieldValue[], name: string): void => {
      if (name === '__proto__') throw new Error('invalid form field');
      fields[name] = parts;
    });
    return new rcp.MultipartForm(fields);
  }
}
