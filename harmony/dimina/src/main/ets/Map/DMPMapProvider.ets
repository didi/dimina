import fs from '@ohos.file.fs'
import { http } from '@kit.NetworkKit'
import { DMPFilePathResolver } from '../Bundle/Util/DMPFilePathResolver'
import { DMPVirtualFileConfig } from '../Bundle/Util/DMPFileUrlConvertor'
import { DMPMap } from '../Utils/DMPMap'
import { DMPApp } from '../DApp/DMPApp'
import { DMPAppManager } from '../DApp/DMPAppManager'
import { DMPChannelProxyNext } from '../Service/DMPChannelProxyNext'
import { DMPContextUtils } from '../Utils/DMPContextUtils'
import { openMapNavigation } from './DMPMapNavigation'

export interface DMPNativeMapEvents {
  ready: () => void
  event: (name: string, detail: DMPMap) => void
  error: (message: string) => void
  loadMapImage?: (source: string) => Promise<ArrayBuffer>
}
export interface DMPNativeMapHandle {
  builder: WrappedBuilder<[DMPMap]>
  builderParams: DMPMap
  update(props: DMPMap): void
  invoke(command: string, args: DMPMap): Promise<DMPMap>
  locateForPicker?: () => Promise<DMPMap>
  detach?: () => void
  destroy(): void
}
export type DMPWGS84Converter = (latitude: number, longitude: number) => DMPMap

export interface DMPNativeMapProvider {
  create(params: DMPMap, events: DMPNativeMapEvents): DMPNativeMapHandle
  getWGS84Converter?: () => DMPWGS84Converter
}
export class DMPMapProviders {
  private static providers: Map<string, DMPNativeMapProvider> = new Map()
  private static selected: string = ''
  static register(name: string, provider: DMPNativeMapProvider, select: boolean = true): void {
    DMPMapProviders.providers.set(name, provider)
    if (select) DMPMapProviders.selected = name
  }
  static select(name: string): void {
    if (!DMPMapProviders.providers.has(name)) throw new Error(`Map provider is not registered: ${name}`)
    DMPMapProviders.selected = name
  }
  static isConfigured(): boolean {
    return DMPMapProviders.providers.has(DMPMapProviders.selected)
  }
  static getWGS84Converter(): DMPWGS84Converter | undefined {
    return DMPMapProviders.providers.get(DMPMapProviders.selected)?.getWGS84Converter?.()
  }
  static create(params: DMPMap, events: DMPNativeMapEvents): DMPNativeMapHandle {
    const provider = DMPMapProviders.providers.get(DMPMapProviders.selected)
    if (!provider) throw new Error('Native map provider is not configured')
    return provider.create(params, events)
  }
}
class MapSession {
  app: DMPApp
  webViewId: number
  params: DMPMap
  handle: DMPNativeMapHandle
  constructor(app: DMPApp, webViewId: number, params: DMPMap, handle: DMPNativeMapHandle) {
    this.app = app; this.webViewId = webViewId; this.params = params; this.handle = handle
  }
}
export class DMPNativeMapManager {
  private static sessions: Map<string, MapSession> = new Map()
  private static key(appIndex: number, webViewId: number, id: string): string { return `${appIndex}/${webViewId}/${id}` }
  static get(appIndex: number, webViewId: number, id: string): DMPNativeMapHandle | undefined {
    return DMPNativeMapManager.sessions.get(DMPNativeMapManager.key(appIndex, webViewId, id))?.handle
  }
  private static send(app: DMPApp, webViewId: number, type: string, body: DMPMap): void {
    DMPChannelProxyNext.ContainerToRender(new DMPMap({ type: type, body: body.toJSON() }), app, webViewId)
  }
  private static result(app: DMPApp, webViewId: number, params: DMPMap, ok: boolean, data: DMPMap): void {
    const requestId = params.getString('requestId')
    if (!requestId) return
    DMPNativeMapManager.send(app, webViewId, 'mapResult', new DMPMap({
      id: params.getString('id'), requestId: requestId, ok: ok, data: data.toJSON()
    }))
  }
  static mount(app: DMPApp, webViewId: number, params: DMPMap): void {
    const id = params.getString('id') ?? ''
    const key = DMPNativeMapManager.key(app.appIndex, webViewId, id)
    DMPNativeMapManager.remove(app.appIndex, webViewId, id)
    try {
      let settled = false
      let stored = false
      let pendingReady = false
      const events: DMPNativeMapEvents = {
        loadMapImage: (source: string): Promise<ArrayBuffer> => loadMapImage(app, source),
        ready: () => {
          if (!stored) { pendingReady = true; return }
          if (!DMPNativeMapManager.sessions.has(key) || settled) return
          settled = true
          DMPNativeMapManager.result(app, webViewId, params, true, new DMPMap())
          events.event('rendersuccess', new DMPMap())
        },
        event: (name: string, detail: DMPMap) => {
          if (!DMPNativeMapManager.sessions.has(key)) return
          DMPNativeMapManager.send(app, webViewId, 'mapEvent', new DMPMap({ id: id, event: name, detail: detail.toJSON() }))
        },
        error: (message: string) => {
          if (!settled) { settled = true; DMPNativeMapManager.result(app, webViewId, params, false, new DMPMap({ errMsg: message })) }
          events.event('error', new DMPMap({ errMsg: message }))
        }
      }
      const handle = DMPMapProviders.create(params, events)
      DMPNativeMapManager.sessions.set(key, new MapSession(app, webViewId, params, handle))
      stored = true
      if (pendingReady) events.ready()
    } catch (error) {
      DMPNativeMapManager.result(app, webViewId, params, false, new DMPMap({ errMsg: (error as Error).message }))
    }
  }
  static update(app: DMPApp, webViewId: number, params: DMPMap): void {
    try {
      const handle = DMPNativeMapManager.get(app.appIndex, webViewId, params.getString('id') ?? '')
      if (!handle) throw new Error('Map not found')
      if (!params.getBoolean('layoutOnly')) handle.update(new DMPMap(params.get('props')))
      DMPNativeMapManager.result(app, webViewId, params, true, new DMPMap())
    } catch (error) {
      DMPNativeMapManager.result(app, webViewId, params, false, new DMPMap({ errMsg: (error as Error).message }))
    }
  }
  static async invoke(app: DMPApp, webViewId: number, params: DMPMap): Promise<void> {
    const id = params.getString('id') ?? ''
    const handle = DMPNativeMapManager.get(app.appIndex, webViewId, id)
    try {
      if (!handle) throw new Error('Map not found')
      const command = params.getString('command') ?? ''
      const args = new DMPMap(params.get('args'))
      let result: DMPMap
      if (command === 'openMapApp') {
        const manager = DMPAppManager.sharedInstance()
        if (!manager.isHostVisible() || manager.getPresentedApp(app.embeddedHost) !== app ||
          app.currentWebViewId !== webViewId || app.navigatorManager.isRetainedInBackground ||
          !app.render.getController(webViewId)?.isControllerAttached) {
          throw new Error('No active map page')
        }
        result = await openMapNavigation(DMPContextUtils.getUIAbilityContext(), args)
      } else {
        result = await handle.invoke(command, args)
      }
      if (handle === DMPNativeMapManager.get(app.appIndex, webViewId, id)) DMPNativeMapManager.result(app, webViewId, params, true, result)
    } catch (error) {
      DMPNativeMapManager.result(app, webViewId, params, false, new DMPMap({ errMsg: (error as Error).message }))
    }
  }
  static clearPage(appIndex: number, webViewId: number): void {
    const prefix = `${appIndex}/${webViewId}/`
    const keys: string[] = []
    DMPNativeMapManager.sessions.forEach((_session, key) => { if (key.startsWith(prefix)) keys.push(key) })
    keys.forEach(key => {
      const session = DMPNativeMapManager.sessions.get(key)
      DMPNativeMapManager.sessions.delete(key)
      session?.handle.destroy()
    })
  }
  static remove(appIndex: number, webViewId: number, id: string): void {
    const key = DMPNativeMapManager.key(appIndex, webViewId, id)
    const session = DMPNativeMapManager.sessions.get(key)
    DMPNativeMapManager.sessions.delete(key)
    session?.handle.destroy()
  }
}

const MAX_MAP_IMAGE_BYTES = 8 * 1024 * 1024
const MAP_IMAGE_REQUEST_TIMEOUT_MS = 10000

async function loadMapImage(app: DMPApp, source: string): Promise<ArrayBuffer> {
  if (/^https?:\/\//i.test(source)) {
    const request = http.createHttp()
    try {
      const response = await request.request(source, {
        method: http.RequestMethod.GET, expectDataType: http.HttpDataType.ARRAY_BUFFER,
        connectTimeout: MAP_IMAGE_REQUEST_TIMEOUT_MS, readTimeout: MAP_IMAGE_REQUEST_TIMEOUT_MS,
        maxLimit: MAX_MAP_IMAGE_BYTES
      })
      const data = response.result
      if (response.responseCode < 200 || response.responseCode >= 300 ||
        !(data instanceof ArrayBuffer) || data.byteLength === 0 || data.byteLength > MAX_MAP_IMAGE_BYTES) {
        throw new Error('could not load map image')
      }
      return data
    } finally {
      request.destroy()
    }
  }
  if (!source.startsWith(DMPVirtualFileConfig.getPrefix()) && /^[a-z][a-z\d+.-]*:/i.test(source)) {
    throw new Error('unsupported map image URL')
  }
  const appId = app.appConfig.appId
  const bundleRoot = app.bundleManager.getCurrentJSAppDir()
  const path = resolveLocalMapImage(source, appId, bundleRoot)
  const file = await fs.open(path, fs.OpenMode.READ_ONLY)
  try {
    const stat = await fs.stat(file.fd)
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_MAP_IMAGE_BYTES) {
      throw new Error('invalid map image size')
    }
    const data = new ArrayBuffer(stat.size)
    if (await fs.read(file.fd, data) !== stat.size) throw new Error('could not read map image')
    return data
  } finally {
    await fs.close(file)
  }
}

function resolveLocalMapImage(source: string, appId: string, bundleRoot: string): string {
  const resolve = (rawPath: string): string => {
    const localPath = rawPath.replace(/^\/+/, '')
    const packagePath = localPath.startsWith(`${appId}/main/static/`) ? localPath.slice(appId.length + 1) : localPath
    return DMPFilePathResolver.resolve(packagePath, appId, bundleRoot)
  }
  const withoutSuffix = source.split(/[?#]/, 1)[0]
  if (withoutSuffix !== source) {
    try {
      const exactPath = resolve(source)
      if (fs.accessSync(exactPath)) return exactPath
    } catch (_) {
      // A cache-busting suffix can contain characters rejected in a file path.
    }
  }
  return resolve(withoutSuffix)
}
