export type DMPNetworkApi = 'request' | 'downloadFile' | 'uploadFile' | 'connectSocket';

export interface DMPNetworkRequest {
  api: DMPNetworkApi;
  url: string;
  method: string;
  headers: Record<string, string>;
}

export interface DMPNetworkRequestOptions {
  headers?: Record<string, string>;
}

/** Return null to deny a request. Returned headers override the mini program's headers. */
export type DMPNetworkInterceptor = (request: DMPNetworkRequest) => DMPNetworkRequestOptions | null;

const transportHeaders = new Set([
  'connection', 'content-length', 'host', 'proxy-authorization', 'proxy-connection',
  'te', 'trailer', 'transfer-encoding', 'upgrade',
]);
const headerName = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const unsafeHeaderValue = /[^\t\x20-\x7e]/;
const networkUrl = /^(https?|wss):\/\/(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::([0-9]+))?(?:[/?#]|$)/i;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === null || Object.getPrototypeOf(proto) === null;
}

function mergeHeaders(headers: Record<string, string>, patch: Record<string, string>,
  socket: boolean): Record<string, string> {
  const names = new Map<string, string>();
  const result: Record<string, string> = {};
  for (const source of [headers, patch]) {
    for (const [name, value] of Object.entries(source)) {
      const lower = name.toLowerCase();
      if (transportHeaders.has(lower) || lower === '__proto__' || lower === 'constructor' ||
        (socket && lower.startsWith('sec-websocket-'))) {
        continue;
      }
      if (!headerName.test(name) || typeof value !== 'string' || unsafeHeaderValue.test(value)) {
        throw new Error('invalid network header');
      }
      const existingName = names.get(lower);
      if (existingName !== undefined) delete result[existingName];
      names.set(lower, name);
      result[name] = value;
    }
  }
  return result;
}

export function interceptNetworkRequest(interceptor: DMPNetworkInterceptor,
  request: DMPNetworkRequest): DMPNetworkRequest | null {
  try {
    const socket = request.api === 'connectSocket';
    const method = request.method.toUpperCase();
    const target = networkUrl.exec(request.url);
    if (!target || /[\x00-\x20\x7f\\]/.test(request.url) ||
      (target[3] !== undefined && (Number(target[3]) < 1 || Number(target[3]) > 65535)) ||
      socket !== (target[1].toLowerCase() === 'wss') || method === 'CONNECT' || method === 'TRACE') {
      return null;
    }
    const headers = mergeHeaders(request.headers, {}, socket);
    const options = interceptor({ api: request.api, url: request.url, method, headers: { ...headers } });
    if (!isPlainObject(options) || 'then' in options) return null;
    const patch = options.headers ?? {};
    if (!isPlainObject(patch)) return null;
    return { api: request.api, url: request.url, method, headers: mergeHeaders(headers, patch as Record<string, string>, socket) };
  } catch (_) {
    return null;
  }
}
