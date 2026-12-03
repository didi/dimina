import { parsePath } from '@dimina/common'
import { invokeAPI } from '@/api/common'
import { createNavigationEventChannel, takeOpenerEventChannel } from '@/core/event-channel'
import router from '@/core/router'

function hasRouteCallback(opts) {
	if (!opts || typeof opts !== 'object') return false
	return ['success', 'fail', 'complete'].some(key => typeof opts[key] === 'function' || (typeof opts[key] === 'string' && opts[key].length > 0))
}

function failInvalidRouteUrl(name, opts) {
	const rawUrl = opts && typeof opts === 'object' ? opts.url : undefined
	const typeName = rawUrl === undefined ? 'Undefined' : rawUrl === null ? 'Null' : typeof rawUrl
	const errMsg = typeof rawUrl === 'string'
		? `${name}:fail invalid url ""`
		: `${name}:fail parameter error: parameter.url should be String instead of ${typeName};`
	const error = { errMsg }
	if (hasRouteCallback(opts)) {
		if (typeof opts.fail === 'function') opts.fail(error)
		if (typeof opts.complete === 'function') opts.complete(error)
		return
	}
	return Promise.reject(error)
}

function isValidRouteUrl(opts) {
	return Boolean(opts && typeof opts === 'object' && typeof opts.url === 'string' && opts.url.trim().length > 0)
}

/**
 * 跳转到 tabBar 页面，并关闭其他所有非 tabBar 页面
 * https://developers.weixin.qq.com/miniprogram/dev/api/route/wx.switchTab.html
 * @param {*} opts
 */
export function switchTab(opts) {
	if (!isValidRouteUrl(opts)) {
		return failInvalidRouteUrl('switchTab', opts)
	}
	const url = parsePath(router.getPageInfo().route, opts.url.split('?', 1)[0])
	return invokeAPI('switchTab', { ...opts, url })
}

/**
 * 关闭所有页面，打开到应用内的某个页面
 * https://developers.weixin.qq.com/miniprogram/dev/api/route/wx.reLaunch.html
 * @param {*} opts
 */
export function reLaunch(opts) {
	if (!isValidRouteUrl(opts)) {
		return failInvalidRouteUrl('reLaunch', opts)
	}
	const url = parsePath(router.getPageInfo().route, opts.url)
	return invokeAPI('reLaunch', { ...opts, url })
}

/**
 * 关闭当前页面，跳转到应用内的某个页面。但是不允许跳转到 tabbar 页面。
 * https://developers.weixin.qq.com/miniprogram/dev/api/route/wx.redirectTo.html
 * @param {*} opts
 */
export function redirectTo(opts) {
	if (!isValidRouteUrl(opts)) {
		return failInvalidRouteUrl('redirectTo', opts)
	}
	const url = parsePath(router.getPageInfo().route, opts.url)
	return invokeAPI('redirectTo', { ...opts, url })
}

/**
 * 保留当前页面，跳转到应用内的某个页面。但是不能跳到 tabbar 页面
 * https://developers.weixin.qq.com/miniprogram/dev/api/route/wx.navigateTo.html
 * @param {*} opts
 */
export function navigateTo(opts) {
	if (!isValidRouteUrl(opts)) {
		return failInvalidRouteUrl('navigateTo', opts)
	}
	const { events, success, fail, complete, ...params } = opts
	params.url = parsePath(router.getPageInfo().route, opts.url)
	const { id, channel } = createNavigationEventChannel(events)
	params.eventChannelId = id
	let outcome
	const opened = result => (outcome ??= { errMsg: 'navigateTo:ok', ...result, eventChannel: channel })
	const failed = (result) => {
		takeOpenerEventChannel(id)
		outcome = result
		return result
	}
	try {
		if (hasRouteCallback(opts)) {
			return invokeAPI('navigateTo', {
				...params,
				success(result) {
					opened(result)
					if (typeof success === 'function') success(outcome)
				},
				fail(result) {
					failed(result)
					if (typeof fail === 'function') fail(result)
				},
				...(typeof complete === 'function' && { complete: result => complete(outcome ?? result) }),
			})
		}
		const result = invokeAPI('navigateTo', params)
		return result?.then?.(opened, (error) => { throw failed(error) }) ?? result
	}
	catch (error) {
		throw failed(error)
	}
}

/**
 * 关闭当前页面，返回上一页面或多级页面。可通过 getCurrentPages 获取当前的页面栈，决定需要返回几层。
 * https://developers.weixin.qq.com/miniprogram/dev/api/route/wx.navigateBack.html
 * @param {*} opts
 */
export function navigateBack(opts) {
	return invokeAPI('navigateBack', opts)
}
