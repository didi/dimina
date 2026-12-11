import { rcp } from '@kit.RemoteCommunicationKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { util } from '@kit.ArkTS';
import { http } from '@kit.NetworkKit';
import { DMPNetworkRequest } from './DMPNetworkInterceptor';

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

export class DMPInterceptedHttp {
  private session?: rcp.Session;

  async send(request: DMPNetworkRequest, options: DMPInterceptedHttpOptions, onHeaders?: (header: object) => void,
    onData?: (chunk: ArrayBuffer) => void, onProgress?: (total: number, sent: number) => void): Promise<DMPHttpResponse> {
    let callbackError: Error | undefined;
    let rejectCallback: ((error: Error) => void) | undefined;
    const callbackFailure = new Promise<rcp.Response>((_resolve, reject) => {
      rejectCallback = (error: Error): void => reject(error);
    });
    const failCallback = (error: Error): void => {
      callbackError = error;
      rejectCallback?.(error);
    };
    const events: rcp.HttpEventsHandler = {
      onHeaderReceive: onHeaders ? (headers: rcp.ResponseHeaders): void => {
        if (!this.session || callbackError) return;
        try { onHeaders(headers); } catch (error) { failCallback(error as Error); }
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
      return { header: response.headers, responseCode: response.statusCode, result: result };
    } catch (error) {
      if (callbackError) throw callbackError;
      // RCP errors can include outgoing request details.
      throw new Error((error as BusinessError)?.code === 1007900028 ? 'timeout' : 'network request failed');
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
