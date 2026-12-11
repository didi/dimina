import { DMPHttpParamsNext } from './DMPHttpParamsNext';
import { DMPLogger } from '../EventTrack/DMPLogger';
import { DMPMap } from '../Utils/DMPMap';
import { http } from '@kit.NetworkKit';
import { util } from '@kit.ArkTS';
import { DMPHttpTransfer, DMPRequestOption, request, responseCookies } from './DMPHttp';

interface DMPRequestBinary {
  __diminaArrayBufferBase64?: string;
}

export class DMPNetServiceNext {
  params: DMPHttpParamsNext;

  constructor(data: DMPMap, appId: string, appVersion: string) {
    this.params = new DMPHttpParamsNext(data, appId, appVersion);
  }

  async request(transport?: DMPHttpTransfer,
    onHeaders?: (header: object, statusCode?: number, cookies?: string[]) => void,
    onChunk?: (chunk: ArrayBuffer) => void): Promise<DMPMap> {
    if (!this.params.canRequest()) throw new Error('request:fail invalid url');
    const method = this.params.method.toUpperCase();
    if (!['GET', 'HEAD', 'DELETE', 'POST', 'PUT', 'PATCH', 'OPTIONS', 'TRACE', 'CONNECT'].includes(method)) {
      throw new Error('request:fail unsupported method ' + method);
    }
    const body = ['GET', 'HEAD'].includes(method) ? undefined : this.requestBody();
    const option: DMPRequestOption = {
      api: 'request',
      url: this.params.url,
      methodType: method as http.RequestMethod,
      body,
      headers: this.params.headers,
      responseType: this.params.responseType,
      readTimeOut: this.params.timeout,
      connectTimeout: this.params.timeout,
    };
    if (transport && onHeaders && onChunk) {
      const pieces: Uint8Array[] = [];
      let length = 0;
      const response = await transport.stream(option, onHeaders, (chunk: ArrayBuffer) => {
        pieces.push(new Uint8Array(chunk));
        length += chunk.byteLength;
        onChunk(chunk);
      });
      const bodyBytes = new Uint8Array(length);
      let offset = 0;
      pieces.forEach((piece: Uint8Array) => {
        bodyBytes.set(piece, offset);
        offset += piece.byteLength;
      });
      const body = this.params.responseType === 'arraybuffer'
        ? bodyBytes.buffer : util.TextDecoder.create('utf-8').decodeToString(bodyBytes);
      const result = this.handleResponse(body, response.responseCode, response.header);
      result.set('cookies', responseCookies(response.header, response.cookies));
      return result;
    }
    const response = transport ? await transport.request(option, onHeaders) : await request(option);
    const result = this.handleResponse(response.result, response.responseCode, response.header);
    if (transport) result.set('cookies', responseCookies(response.header, response.cookies));
    return result;
  }

  private requestBody(): string | ArrayBuffer | undefined {
    const body = this.params.body;
    if (body === undefined) return undefined;
    const encoded = (body as DMPRequestBinary)?.__diminaArrayBufferBase64;
    if (typeof encoded === 'string') {
      return new util.Base64Helper().decodeSync(encoded).slice().buffer;
    }
    return typeof body === 'string' ? body : JSON.stringify(body);
  }

  private handleResponse(body: string | object | ArrayBuffer, statusCode: number, header: object): DMPMap {
    const result = new DMPMap();
    if (this.params.responseType === 'arraybuffer') {
      result.set('data', {
        __diminaArrayBufferBase64: new util.Base64Helper().encodeToStringSync(new Uint8Array(body as ArrayBuffer))
      });
    } else {
      const text = body as string;
      let value: object | string | number | boolean | null = text;
      if (this.params.dataType.toLowerCase() === 'json' && text.length > 0) {
        try { value = JSON.parse(text); } catch (_) { /* Non-JSON responses remain text. */ }
      }
      result.set('data', value);
    }
    result.set('errMsg', 'request:ok');
    result.set('statusCode', statusCode);
    result.set('header', new DMPMap(header));
    DMPLogger.d('[network]', 'response=' + result.toStr());
    return result;
  }
}
