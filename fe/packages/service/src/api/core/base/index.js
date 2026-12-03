import { isWebWorker } from '@dimina/common'
import { supportsWebVideoDecoder } from '@/api/core/media/video/web-video-decoder'
import { invokeAPI } from '@/api/common'
import { fileSystemManagerAPINames, VIRTUAL_FILE_PREFIX } from '@/api/core/file'
import { updateManagerAPINames } from '@/api/core/base/update/api-names'
import fonts from '@/core/font-face'
import hostEnv from '@/core/host-env'
import { matchesCapabilitySchema } from './capability-schemas'

/**
 * 环境变量
 * https://developers.weixin.qq.com/miniprogram/dev/api/base/wx.env.html
 */
export const env = {
	USER_DATA_PATH: `${VIRTUAL_FILE_PREFIX}usr`,
}

// JS 层内置支持的API列表
const builtInAPIs = new Set([
	'canIUse',
	'nextTick',
	'Page.getOpenerEventChannel',
	'Component.getOpenerEventChannel',
	'startPullDownRefresh',
	'stopPullDownRefresh',
	'onError',
	'offError',
	'onUnhandledRejection',
	'offUnhandledRejection',
	'onPageNotFound',
	'offPageNotFound',
	'onThemeChange',
	'offThemeChange',
	'onAppShow',
	'onAppHide',
	'offAppShow',
	'offAppHide',
	'onKeyboardHeightChange',
	'offKeyboardHeightChange',
	'onShow',
	'offShow',
	'onHide',
	'offHide',
	'createCanvas',
	'createImage',
	'onTouchStart',
	'offTouchStart',
	'onTouchMove',
	'offTouchMove',
	'onTouchEnd',
	'offTouchEnd',
	'onTouchCancel',
	'offTouchCancel',
	'getUpdateManager',
	'UpdateManager',
	...updateManagerAPINames.map(name => `UpdateManager.${name}`),
	'getPerformance',
	'getFileSystemManager',
	'FileSystemManager',
	...fileSystemManagerAPINames.map(name => `FileSystemManager.${name}`),
])

// Native object factories live in the service layer, while their capability is
// provided by the native object methods. Probe a representative native method
// so canIUse stays platform-aware.
const nativeBackedFactorySchemas = {
	createVideoDecoder: 'VideoDecoder.start',
	VideoDecoder: 'VideoDecoder.start',
	'VideoDecoder.on': 'VideoDecoder.start',
	'VideoDecoder.off': 'VideoDecoder.start',
	createUDPSocket: 'UDPSocket.bind',
	UDPSocket: 'UDPSocket.bind',
	createTCPSocket: 'TCPSocket.connect',
	TCPSocket: 'TCPSocket.connect',
	batchSetStorage: 'setStorage',
	batchSetStorageSync: 'setStorageSync',
	batchGetStorage: 'getStorage',
	batchGetStorageSync: 'getStorageSync',
}

function webApiCapabilities() {
	if (isWebWorker) {
		try {
			const names = JSON.parse(globalThis.name || '{}').webApiCapabilities
			if (Array.isArray(names)) return new Set(names)
		}
		catch {}
	}
	return new Set()
}

const supportedWebApis = webApiCapabilities()

const snapshotApis = new Set(['getSystemInfoSync', 'getWindowInfo', 'getAppBaseInfo', 'getDeviceInfo'])
const webContainerApis = new Set(['getSystemInfo', 'getSystemInfoAsync', 'getNetworkType', 'showToast', 'navigateTo', 'navigateBack', 'redirectTo', 'reLaunch', 'switchTab'])
	
/**
 * 判断小程序的API，回调，参数，组件等是否在当前版本可用。
 * https://developers.weixin.qq.com/miniprogram/dev/api/base/wx.canIUse.html
 */
export function canIUse(schema = '') {
	// eslint-disable-next-line unicorn/prefer-type-error -- Both reference base libraries throw an Error subclass here.
	if (typeof schema !== 'string') throw new Error('canIUse: schema should be a string')
	if (!schema || schema === 'abortNetworkTask') return false
	const parts = schema.split('.')
	if (parts.some(part => !part)) return false
	const resolved = matchesCapabilitySchema(parts, {
		available: isApiAvailable,
		hasNetworkTask: (task, api) => isWebWorker ? supportedWebApis.has(task) : isApiAvailable(api) && isApiAvailable('abortNetworkTask'),
		systemInfo: hostEnv.getSystemInfo(),
	})
	return resolved ?? isApiAvailable(schema)
}

function isApiAvailable(schema) {
	if (schema === 'loadFontFace') return fonts.supported
	if (schema === 'WXWebAssembly') return typeof globalThis.WXWebAssembly?.instantiate === 'function'
	if (schema.startsWith('WXWebAssembly.')) return typeof globalThis.WXWebAssembly?.[schema.slice(14)] === 'function'
	if (isWebWorker && (schema === 'createVideoDecoder' || schema === 'VideoDecoder' || /^VideoDecoder\.(start|seek|stop|remove|getFrameData|on|off)$/.test(schema))) return supportsWebVideoDecoder()
	if (builtInAPIs.has(schema) || supportedWebApis.has(schema) || (isWebWorker && webContainerApis.has(schema))) return true
	if (snapshotApis.has(schema) && hostEnv.getSystemInfo()) return true
	try {
		const nativeSchema = Object.hasOwn(nativeBackedFactorySchemas, schema)
			? nativeBackedFactorySchemas[schema]
			: schema
		if (supportedWebApis.has(nativeSchema)) return true
		return invokeAPI('canIUse', nativeSchema) === true
	} catch (error) {
		console.warn(`[canIUse] check ${schema} error:`, error)
		return false
	}
}
