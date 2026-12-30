import { BusinessError } from '@kit.BasicServicesKit'
import { DMPApp } from '../DApp/DMPApp'
import { DMPChooseLocation, hasLocationCoordinates } from '../Map/DMPChooseLocation'
import { DMPDeviceLocation } from '../Map/DMPDeviceLocation'
import { DMPMapProviders, DMPWGS84Converter } from '../Map/DMPMapProvider'
import { DMPMap } from '../Utils/DMPMap'
import { DMPContainerBridgesModule } from './DMPContainerBridgesModule'
import { DMPBridgeCallback, DMPBridgeCallbackType } from './DMPTSUtil'

export class DMPContainerBridgesModuleLocation extends DMPContainerBridgesModule {
  private static active?: DMPChooseLocation
  private picker?: DMPChooseLocation
  private pageId?: number
  private device: DMPDeviceLocation = new DMPDeviceLocation()
  private locationCallbacks: Map<string, DMPBridgeCallback> = new Map()
  private errorCallbacks: Map<string, DMPBridgeCallback> = new Map()
  private converter?: DMPWGS84Converter
  private pendingStart?: DMPBridgeCallback
  private updatesRequested: boolean = false
  private foreground: boolean = true
  private visibilityGeneration: number = 0
  private disposed: boolean = false

  getExportMethods(): string[] {
    return ['chooseLocation', 'openLocation', 'getLocation', 'getFuzzyLocation',
      'startLocationUpdate', 'stopLocationUpdate', 'onLocationChange', 'offLocationChange',
      'onLocationChangeError', 'offLocationChangeError']
  }

  isAvailable(api: string): boolean {
    if (api === 'chooseLocation' || api === 'openLocation') return DMPMapProviders.isConfigured()
    return DMPDeviceLocation.isSupported()
  }

  chooseLocation(data: DMPMap, callback: DMPBridgeCallback, webViewId?: number): void {
    if (!(data instanceof DMPMap)) {
      this.fail(callback, 'chooseLocation', 'invalid options')
      return
    }
    const hasCoordinates = data.hasOwnKey('latitude') || data.hasOwnKey('longitude')
    if (hasCoordinates && !hasLocationCoordinates(data)) {
      this.fail(callback, 'chooseLocation', 'invalid coordinates')
      return
    }
    const initial = hasCoordinates ? new DMPMap({
      latitude: data.getNumber('latitude'), longitude: data.getNumber('longitude')
    }) : undefined
    this.presentMap('chooseLocation', initial, callback, webViewId)
  }

  openLocation(data: DMPMap, callback: DMPBridgeCallback, webViewId?: number): void {
    if (!(data instanceof DMPMap) || !hasLocationCoordinates(data)) {
      this.fail(callback, 'openLocation', 'invalid coordinates')
      return
    }
    const scale = data.hasOwnKey('scale') ? data.getNumber('scale') : 18
    if (typeof scale !== 'number' || !Number.isFinite(scale) || scale < 5 || scale > 18) {
      this.fail(callback, 'openLocation', 'invalid scale')
      return
    }
    const name = data.getString('name')
    const address = data.getString('address')
    const initial = new DMPMap({
      latitude: data.getNumber('latitude'), longitude: data.getNumber('longitude'), scale,
      name: typeof name === 'string' ? name : '',
      address: typeof address === 'string' ? address : ''
    })
    this.presentMap('openLocation', initial, callback, webViewId)
  }

  private presentMap(api: string, initial: DMPMap | undefined, callback: DMPBridgeCallback, webViewId?: number): void {
    if (!this.isAvailable(api)) {
      this.fail(callback, api, 'map provider is not configured')
      return
    }
    if (this.disposed || !this.foreground) {
      this.fail(callback, api, 'no active page')
      return
    }
    const embedded = this.app.embeddedHost
    if (this.picker || (!embedded && DMPContainerBridgesModuleLocation.active)) {
      this.fail(callback, api, api === 'chooseLocation' ? 'location picker is already open' : 'location dialog is already open')
      return
    }

    const pageId = webViewId && webViewId > 0 ? webViewId : this.app.navigatorManager.getActivePageRecord()?.webViewId
    const page = embedded && pageId ? this.app.navigatorManager.getPageRecordById(pageId) : undefined
    if (embedded && (!page || pageId !== this.app.currentWebViewId || embedded.disposed)) {
      this.fail(callback, api, 'no active page')
      return
    }
    const webContainer = pageId ? this.app.render.getController(pageId)?.webContainer : undefined
    try {
      const context = page ? undefined : DMPApp.getWindowStage().getMainWindowSync().getUIContext()
      const picker = new DMPChooseLocation(context, initial, (selection, error) => {
        if (selection) this.succeed(callback, api, selection)
        else this.fail(callback, api, error ?? 'cancel')
      }, () => {
        this.picker = undefined
        this.pageId = undefined
        if (page) page.embeddedLocation = undefined
        else DMPContainerBridgesModuleLocation.active = undefined
        webContainer?.setModalInteractionBlocked(false)
      }, api === 'openLocation')
      this.picker = picker
      this.pageId = pageId
      if (page) page.embeddedLocation = picker
      else DMPContainerBridgesModuleLocation.active = picker
      webContainer?.setModalInteractionBlocked(true)
      picker.open()
    } catch (error) {
      this.fail(callback, api, (error as Error).message || 'could not open location dialog')
    }
  }

  getLocation(data: DMPMap, callback: DMPBridgeCallback): void {
    this.readLocation(data, callback, false)
  }

  getFuzzyLocation(data: DMPMap, callback: DMPBridgeCallback): void {
    this.readLocation(data, callback, true)
  }

  private async readLocation(data: DMPMap, callback: DMPBridgeCallback, approximateOnly: boolean): Promise<void> {
    const api = approximateOnly ? 'getFuzzyLocation' : 'getLocation'
    const generation = this.visibilityGeneration
    try {
      if (!this.foreground || this.disposed) throw new Error('no active page')
      const result = await this.device.read(data, approximateOnly)
      if (!this.disposed && generation === this.visibilityGeneration) this.succeed(callback, api, result)
      else if (!this.disposed) this.fail(callback, api, 'mini program is in background')
    } catch (error) {
      if (!this.disposed) this.failWithError(callback, api, error as BusinessError)
    }
  }

  async startLocationUpdate(data: DMPMap, callback: DMPBridgeCallback): Promise<void> {
    const previous = this.pendingStart
    this.pendingStart = callback
    if (previous) this.fail(previous, 'startLocationUpdate', 'superseded')

    try {
      if (this.disposed || !this.foreground) throw new Error('no active page')
      const convert = DMPDeviceLocation.converter(data, true)
      await this.device.authorize()
      if (this.pendingStart !== callback || this.disposed) return
      if (!this.foreground) throw new Error('mini program is in background')

      this.updatesRequested = false
      this.converter = convert
      this.resumeUpdates()
      this.updatesRequested = true
      this.pendingStart = undefined
      this.succeed(callback, 'startLocationUpdate')
    } catch (error) {
      if (this.pendingStart !== callback || this.disposed) return
      this.pendingStart = undefined
      this.failWithError(callback, 'startLocationUpdate', error as BusinessError)
    }
  }

  stopLocationUpdate(_: DMPMap, callback: DMPBridgeCallback): void {
    this.suspendUpdates()
    this.updatesRequested = false
    const pending = this.pendingStart
    this.pendingStart = undefined
    if (pending) this.fail(pending, 'startLocationUpdate', 'cancel')
    this.succeed(callback, 'stopLocationUpdate')
  }

  onLocationChange(data: DMPMap, callback: DMPBridgeCallback): void {
    this.addListener('onLocationChange', this.locationCallbacks, data, callback)
  }

  offLocationChange(data: DMPMap): void {
    this.removeListener(this.locationCallbacks, data)
  }

  onLocationChangeError(data: DMPMap, callback: DMPBridgeCallback): void {
    this.addListener('onLocationChangeError', this.errorCallbacks, data, callback)
  }

  offLocationChangeError(data: DMPMap): void {
    this.removeListener(this.errorCallbacks, data)
  }

  setForeground(foreground: boolean): void {
    if (this.disposed || this.foreground === foreground) return
    this.foreground = foreground
    this.visibilityGeneration++
    if (!foreground) {
      this.suspendUpdates()
      return
    }
    if (!this.updatesRequested) return
    try {
      this.resumeUpdates()
    } catch (error) {
      const failure = error as BusinessError
      this.emitLocationError(failure.message, failure.code)
    }
  }

  private addListener(api: string, listeners: Map<string, DMPBridgeCallback>, data: DMPMap,
    callback: DMPBridgeCallback): void {
    const callbackId = data.getString('callbackId') ?? data.getString('success')
    if (!callbackId || !this.isAvailable(api)) {
      this.fail(callback, api, callbackId ? 'location is unsupported' : 'invalid callback')
      return
    }
    listeners.set(callbackId, callback)
  }

  private removeListener(listeners: Map<string, DMPBridgeCallback>, data: DMPMap): void {
    const callbackId = data.getString('callbackId')
    if (callbackId) listeners.delete(callbackId)
    else listeners.clear()
  }

  private resumeUpdates(): void {
    this.device.watch(this.converter, (location: DMPMap): void => {
      this.locationCallbacks.forEach(callback => callback(location, DMPBridgeCallbackType.Success))
    }, (message: string, code?: number): void => {
      this.emitLocationError(message, code)
    })
  }

  private suspendUpdates(): void {
    this.device.stop()
  }

  private emitLocationError(message: string, code?: number): void {
    const errCode = typeof code === 'number' && Number.isFinite(code) ? code : 2
    const result = new DMPMap({ errMsg: `onLocationChangeError:fail ${message}`, errCode })
    this.errorCallbacks.forEach(callback => callback(result, DMPBridgeCallbackType.Success))
  }

  cancelForPage(pageId: number): void {
    if (this.pageId === pageId) this.picker?.cancelForTeardown()
  }

  dispose(): void {
    this.disposed = true
    this.picker?.cancelForTeardown()
    this.pendingStart = undefined
    this.updatesRequested = false
    this.suspendUpdates()
    this.locationCallbacks.clear()
    this.errorCallbacks.clear()
  }

  private succeed(callback: DMPBridgeCallback, api: string, result: DMPMap = new DMPMap()): void {
    result.set('errMsg', `${api}:ok`)
    if (!callback) return
    callback(result, DMPBridgeCallbackType.Success)
    callback(result, DMPBridgeCallbackType.Complete)
  }

  private failWithError(callback: DMPBridgeCallback, api: string, error: BusinessError): void {
    this.fail(callback, api, error.message || 'operation failed', error.code)
  }

  private fail(callback: DMPBridgeCallback, api: string, message: string, code?: number): void {
    const result = typeof code === 'number' ? new DMPMap({ errCode: code }) : null
    this.invokeFailureCallback(callback, result, `${api}:fail ${message}`)
  }
}
