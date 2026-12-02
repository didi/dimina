import { isWebWorker } from '@dimina/common'
import { invokeAPI } from '@/api/common'
import { createNativeEvent } from '../network/socket/shared'

const locationChangeEvent = createNativeEvent('onLocationChange', 'offLocationChange')
const locationErrorEvent = createNativeEvent('onLocationChangeError', 'offLocationChangeError')

function locationOptions(options, defaultType = 'wgs84') {
	const type = options?.type
	return { ...options, type: type === 'wgs84' || type === 'gcj02' ? type : defaultType }
}

/**
 * 获取当前的地理位置、速度。
 * https://developers.weixin.qq.com/miniprogram/dev/api/location/wx.getLocation.html
 */
export function getLocation(opts) {
	return invokeAPI('getLocation', locationOptions(opts))
}

/** 获取经过系统模糊授权的地理位置。 */
export function getFuzzyLocation(opts) {
	return invokeAPI('getFuzzyLocation', locationOptions(opts))
}

/**
 * 打开地图选择位置，由宿主提供选点能力。
 * https://developers.weixin.qq.com/miniprogram/dev/api/location/wx.chooseLocation.html
 */
export function chooseLocation(opts) {
	return invokeAPI('chooseLocation', opts)
}

/**
 * 开启小程序进入前台时接收位置消息。
 * https://developers.weixin.qq.com/miniprogram/dev/api/location/wx.startLocationUpdate.html
 */
export function startLocationUpdate(opts) {
	// Browsers only expose WGS-84. Native hosts can provide the WeChat GCJ-02 default.
	return invokeAPI('startLocationUpdate', locationOptions(opts, isWebWorker ? 'wgs84' : 'gcj02'))
}

/**
 * 使用内置地图查看位置
 * https://developers.weixin.qq.com/miniprogram/dev/api/location/wx.openLocation.html
 */
export function openLocation(opts) {
	return invokeAPI('openLocation', opts)
}

/**
 * 关闭监听实时位置变化，前后台都停止消息接收
 * https://developers.weixin.qq.com/miniprogram/dev/api/location/wx.stopLocationUpdate.html
 */
export function stopLocationUpdate(opts) {
	return invokeAPI('stopLocationUpdate', opts)
}

/**
 * 监听实时地理位置变化事件
 * https://developers.weixin.qq.com/miniprogram/dev/api/location/wx.onLocationChange.html
 */
export function onLocationChange(listener) {
	locationChangeEvent.on(listener)
}

/**
 * 移除实时地理位置变化事件的监听函数
 * https://developers.weixin.qq.com/miniprogram/dev/api/location/wx.offLocationChange.html
 * @param {*} listener onLocationChange 传入的监听函数。不传此参数则移除所有监听函数。
 */
export function offLocationChange(listener) {
	locationChangeEvent.off(listener)
}

/** 监听持续定位失败事件。 */
export function onLocationChangeError(listener) {
	locationErrorEvent.on(listener)
}

/** 移除持续定位失败事件的监听函数。 */
export function offLocationChangeError(listener) {
	locationErrorEvent.off(listener)
}
