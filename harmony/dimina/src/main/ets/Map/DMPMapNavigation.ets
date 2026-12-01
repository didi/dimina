import type { AbilityStartFailureCode, common } from '@kit.AbilityKit'
import { deviceInfo } from '@kit.BasicServicesKit'
import { DMPMap } from '../Utils/DMPMap'

const NAVIGATION_CHOICE_CALLBACK_API = 21
// AbilityStartFailureCode.FAILURE_CODE_USER_CANCEL is available from API 21.
const USER_CANCELLED_NAVIGATION = 1
const MAP_APPLICATIONS = ['petal', 'amap', 'baidu', 'tencent', 'google', 'apple']
// HarmonyOS navigation-panel POI IDs use the documented vendor codes.
const NAVIGATION_POI_VENDOR_CODES: Record<string, number> = { 'petal': 1, 'amap': 2, 'baidu': 3 }
let navigationInProgress = false

function navigationParams(args: DMPMap): Record<string, Object> {
  const latitude = args.getNumber('latitude')
  const longitude = args.getNumber('longitude')
  if (typeof latitude !== 'number' || !Number.isFinite(latitude) || Math.abs(latitude) > 90 ||
    typeof longitude !== 'number' || !Number.isFinite(longitude) || Math.abs(longitude) > 180) {
    throw new Error('Invalid destination coordinates')
  }
  const destination = args.getString('destination')
  if (typeof destination !== 'string' || !destination.trim()) throw new Error('Destination is required')
  const preferred = args.getString('preferApplication')
  if (preferred !== undefined && (typeof preferred !== 'string' || !MAP_APPLICATIONS.includes(preferred))) {
    throw new Error('Invalid preferred map application')
  }

  // The system panel lists compatible apps and accepts GCJ-02 directly. Its
  // public contract has no field for recommending or preselecting a vendor.
  const params: Record<string, Object> = {
    'sceneType': 1,
    'destinationName': destination.trim(),
    'destinationLatitude': latitude,
    'destinationLongitude': longitude,
  }
  const poiId = args.getObject('poiId')
  if (poiId !== undefined) {
    if (poiId === null || typeof poiId !== 'object' || Array.isArray(poiId)) throw new Error('Invalid map POI IDs')
    const poi = new DMPMap(poiId)
    const ids: Record<number, string> = {}
    Object.keys(NAVIGATION_POI_VENDOR_CODES).forEach(vendor => {
      const id = poi.getString(vendor)
      if (id === undefined) return
      if (typeof id !== 'string') throw new Error('Invalid map POI ID')
      if (id.trim()) ids[NAVIGATION_POI_VENDOR_CODES[vendor]] = id.trim()
    })
    if (Object.keys(ids).length > 0) params['destinationPoiIds'] = ids
  }
  return params
}

function startNavigationPanel(context: common.UIAbilityContext, params: Record<string, Object>): Promise<void> {
  const reportsSelection = deviceInfo.sdkApiVersion >= NAVIGATION_CHOICE_CALLBACK_API
  return new Promise<void>((resolve, reject) => {
    const callback: common.AbilityStartCallback = {
      onError: (_code: number, _name: string, message: string): void => {
        reject(new Error(message || 'Could not start the navigation panel'))
      },
    }
    if (reportsSelection) {
      callback.completionHandler = {
        onRequestSuccess: (): void => resolve(),
        onRequestFailure: (_name: string, failureCode: AbilityStartFailureCode, message: string): void => {
          const reason = failureCode === USER_CANCELLED_NAVIGATION ? 'cancel' : (message || 'Could not open a map app')
          reject(new Error(reason))
        },
      }
    }
    context.startAbilityByType('navigation', params, callback).then(() => {
      if (!reportsSelection) resolve()
    }).catch((error: Error) => reject(error))
  })
}

export async function openMapNavigation(context: common.UIAbilityContext, args: DMPMap): Promise<DMPMap> {
  if (navigationInProgress) throw new Error('A map app request is already in progress')
  const params = navigationParams(args)
  navigationInProgress = true
  try {
    await startNavigationPanel(context, params)
  } finally {
    navigationInProgress = false
  }
  return new DMPMap()
}
