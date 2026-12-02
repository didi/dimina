import { abilityAccessCtrl, Permissions } from '@kit.AbilityKit'
import { BusinessError } from '@kit.BasicServicesKit'
import { geoLocationManager } from '@kit.LocationKit'
import { DMPApp } from '../DApp/DMPApp'
import { DMPMap } from '../Utils/DMPMap'
import { DMPPermissionUtils } from '../Utils/DMPPermissionUtils'
import { hasLocationCoordinates } from './DMPChooseLocation'
import { DMPMapProviders, DMPWGS84Converter } from './DMPMapProvider'

const APPROXIMATE: Permissions = 'ohos.permission.APPROXIMATELY_LOCATION'
const PRECISE: Permissions = 'ohos.permission.LOCATION'
const DEFAULT_TIMEOUT_MS = 10000
const MIN_HIGH_ACCURACY_MS = 3000
const MAX_HIGH_ACCURACY_MS = 30000

class DMPDeviceLocationError extends Error {
  readonly code: number

  constructor(message: string, code: number) {
    super(message)
    this.code = code
  }
}

export class DMPDeviceLocation {
  private permissionRequest?: Promise<void>
  private locationListener?: (location: geoLocationManager.Location) => void
  private errorListener?: (code: geoLocationManager.LocationError) => void

  static isSupported(): boolean {
    return canIUse('SystemCapability.Location.Location.Core')
  }

  static converter(options: DMPMap, preferProvider: boolean = false): DMPWGS84Converter | undefined {
    const type = options.getString('type')
    if (type === undefined) return preferProvider ? DMPMapProviders.getWGS84Converter() : undefined
    if (type === 'wgs84') return undefined
    if (type !== 'gcj02') throw new Error('invalid coordinate type')
    const convert = DMPMapProviders.getWGS84Converter()
    if (!convert) throw new Error('GCJ-02 requires a coordinate conversion provider')
    return convert
  }

  async authorize(approximateOnly: boolean = false): Promise<void> {
    if (!DMPDeviceLocation.isSupported()) throw new Error('location is unsupported')
    if (this.permissionRequest) await this.permissionRequest
    if (!await DMPDeviceLocation.hasPermission(APPROXIMATE)) {
      if (!this.permissionRequest) {
        this.permissionRequest = this.requestPermission(approximateOnly).finally(() => {
          this.permissionRequest = undefined
        })
      }
      await this.permissionRequest
    }
    if (!geoLocationManager.isLocationEnabled()) throw new Error('location is disabled')
  }

  async read(options: DMPMap, approximateOnly: boolean): Promise<DMPMap> {
    const convert = DMPDeviceLocation.converter(options)
    await this.authorize(approximateOnly)
    if (approximateOnly && await DMPDeviceLocation.hasPermission(PRECISE)) {
      throw new Error('system approximate-only location is unavailable with precise location permission')
    }

    const requestedTimeout = options.getNumber('highAccuracyExpireTime')
    if (!approximateOnly && options.hasOwnKey('highAccuracyExpireTime') &&
      (typeof requestedTimeout !== 'number' || !Number.isFinite(requestedTimeout) || requestedTimeout < 0)) {
      throw new Error('invalid highAccuracyExpireTime')
    }
    const includeAltitude = !approximateOnly && options.getBoolean('altitude') === true
    const timedHighAccuracy = !approximateOnly && options.getBoolean('isHighAccuracy') === true &&
      (requestedTimeout ?? DEFAULT_TIMEOUT_MS) >= MIN_HIGH_ACCURACY_MS
    const request: geoLocationManager.SingleLocationRequest = {
      locatingPriority: includeAltitude || timedHighAccuracy ? geoLocationManager.LocatingPriority.PRIORITY_ACCURACY :
        geoLocationManager.LocatingPriority.PRIORITY_LOCATING_SPEED,
      locatingTimeoutMs: timedHighAccuracy ? Math.floor(Math.min(requestedTimeout ?? DEFAULT_TIMEOUT_MS,
        MAX_HIGH_ACCURACY_MS)) : DEFAULT_TIMEOUT_MS
    }
    const location = await geoLocationManager.getCurrentLocation(request)
    if (approximateOnly && await DMPDeviceLocation.hasPermission(PRECISE)) {
      throw new Error('system approximate-only location is unavailable with precise location permission')
    }
    return DMPDeviceLocation.result(location, convert, approximateOnly, includeAltitude)
  }

  watch(convert: DMPWGS84Converter | undefined, onChange: (location: DMPMap) => void,
    onError: (message: string, code?: number) => void): void {
    this.stop()
    const onLocation = (location: geoLocationManager.Location): void => {
      if (this.locationListener !== onLocation) return
      try {
        onChange(DMPDeviceLocation.result(location, convert, false))
      } catch (error) {
        onError((error as Error).message)
      }
    }
    const onLocationError = (code: geoLocationManager.LocationError): void => {
      if (this.errorListener === onLocationError) onError('location update failed', code)
    }
    this.locationListener = onLocation
    this.errorListener = onLocationError
    try {
      geoLocationManager.on('locationError', onLocationError)
      geoLocationManager.on('locationChange', {
        interval: 1,
        locationScenario: geoLocationManager.UserActivityScenario.DAILY_LIFE_SERVICE
      }, onLocation)
    } catch (error) {
      this.stop()
      const cause = error as BusinessError
      throw new DMPDeviceLocationError(cause.message || 'location update failed', cause.code ?? 2)
    }
  }

  stop(): void {
    const locationListener = this.locationListener
    const errorListener = this.errorListener
    this.locationListener = undefined
    this.errorListener = undefined
    if (locationListener) {
      try { geoLocationManager.off('locationChange', locationListener) } catch (_) {}
    }
    if (errorListener) {
      try { geoLocationManager.off('locationError', errorListener) } catch (_) {}
    }
  }

  private async requestPermission(approximateOnly: boolean): Promise<void> {
    const permissions: Permissions[] = approximateOnly ? [APPROXIMATE] : [APPROXIMATE, PRECISE]
    const result = await abilityAccessCtrl.createAtManager().requestPermissionsFromUser(DMPApp.context, permissions)
    const approximateIndex = result.permissions.indexOf(APPROXIMATE)
    if (approximateIndex < 0 || result.authResults[approximateIndex] !== abilityAccessCtrl.GrantStatus.PERMISSION_GRANTED) {
      throw new Error('location permission denied')
    }
  }

  private static async hasPermission(permission: Permissions): Promise<boolean> {
    const grant = await DMPPermissionUtils.checkPermissionGrant(permission)
    return grant === abilityAccessCtrl.GrantStatus.PERMISSION_GRANTED
  }

  private static result(location: geoLocationManager.Location, convert: DMPWGS84Converter | undefined,
    approximateOnly: boolean, includeAltitude: boolean = true): DMPMap {
    const latitude = location.latitude
    const longitude = location.longitude
    const coordinates = convert ? convert(latitude, longitude) : new DMPMap({ latitude, longitude })
    if (!hasLocationCoordinates(coordinates)) throw new Error('invalid location coordinates')
    if (approximateOnly) return coordinates

    const accuracy = Number.isFinite(location.accuracy) ? location.accuracy : 0
    coordinates.set('accuracy', accuracy)
    coordinates.set('horizontalAccuracy', accuracy)
    coordinates.set('verticalAccuracy', 0)
    if (includeAltitude) coordinates.set('altitude', Number.isFinite(location.altitude) ? location.altitude : 0)
    coordinates.set('speed', Number.isFinite(location.speed) ? location.speed : -1)
    return coordinates
  }
}
