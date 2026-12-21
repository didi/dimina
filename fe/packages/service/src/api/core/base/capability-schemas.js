import { systemInfoFields } from '@/core/host-env'

// Include the public properties implemented by the runtime, rather than every
// property accepted by a component's template or declared in its props.
const components = {
	block: '',
	button: 'size type plain disabled loading form-type hover-class hover-stop-propagation hover-start-time hover-stay-time',
	camera: 'mode device-position flash scan-area frame-size resolution',
	canvas: 'canvas-id disable-scroll type',
	checkbox: 'value disabled checked color',
	'checkbox-group': '',
	'cover-image': 'src',
	'cover-view': 'scroll-top scroll-left hover-class hover-stop-propagation hover-start-time hover-stay-time',
	form: 'report-submit',
	icon: 'type size color',
	image: 'src mode lazy-load webp',
	input: 'value type password placeholder placeholder-style placeholder-class disabled maxlength focus auto-focus cursor-spacing confirm-type confirm-hold cursor selection-start selection-end adjust-position hold-keyboard',
	'keyboard-accessory': '',
	label: 'for',
	map: 'latitude longitude scale markers include-points polyline circles polygons show-location enable-zoom enable-scroll enable-rotate enable-satellite enable-traffic enable-poi enable-building rotate skew min-scale max-scale setting',
	'movable-area': 'scale-area',
	'movable-view': 'direction inertia out-of-bounds x y damping friction disabled scale scale-min scale-max scale-value animation',
	'navigation-bar': 'title loading front-color background-color',
	navigator: 'target url redirect open-type delta app-id path extra-data version hover-class hover-stop-propagation hover-start-time hover-stay-time',
	'open-data': 'type open-gid lang default-text default-avatar',
	'page-meta': 'background-text-style background-color background-color-top background-color-bottom page-style page-font-size root-font-size scroll-top scroll-duration',
	picker: 'mode disabled range range-key start end fields value custom-item level',
	'picker-view': 'value indicator-style indicator-class mask-style mask-class immediate-change',
	'picker-view-column': '',
	progress: 'percent show-info border-radius font-size stroke-width color active-color background-color active active-mode duration',
	radio: 'value checked disabled color',
	'radio-group': '',
	'rich-text': 'nodes space user-select',
	'root-portal': 'enable external-class',
	'scroll-view': 'scroll-x scroll-y upper-threshold lower-threshold scroll-top scroll-left scroll-into-view scroll-into-view-offset scroll-with-animation enable-back-to-top refresher-enabled refresher-threshold refresher-default-style refresher-background refresher-triggered bounces show-scrollbar enable-flex enhanced paging-enabled using-sticky',
	slider: 'min max step disabled value color selected-color active-color background-color block-size block-color show-value',
	slot: 'name',
	swiper: 'indicator-dots indicator-color indicator-active-color autoplay current current-item-id interval duration circular vertical display-multiple-items previous-margin easing-function next-margin snap-to-edge',
	'swiper-item': 'item-id',
	switch: 'checked disabled type color',
	template: 'is data',
	text: 'selectable user-select space decode',
	textarea: 'value placeholder placeholder-style placeholder-class disabled maxlength auto-focus focus auto-height cursor-spacing cursor show-confirm-bar selection-start selection-end adjust-position hold-keyboard disable-default-padding confirm-type confirm-hold fixed',
	video: 'src duration controls autoplay loop muted initial-time object-fit poster direction show-progress show-fullscreen-btn show-play-btn show-center-play-btn enable-progress-gesture show-mute-btn play-btn-position',
	view: 'hover-class hover-stop-propagation hover-start-time hover-stay-time',
	'web-view': 'src',
}

const componentValues = {
	'button.form-type': 'submit reset',
	'button.size': 'default mini',
	'button.type': 'primary default warn',
	'camera.device-position': 'front back',
	'camera.mode': 'normal scanCode',
	'canvas.type': '2d webgl',
	'input.type': 'text number idcard digit',
	'movable-view.direction': 'all vertical horizontal none',
	'navigator.open-type': 'navigate redirect switchTab reLaunch navigateBack',
	'picker.mode': 'selector multiSelector time date region',
	'picker.level': 'province city region sub-district',
	'switch.type': 'switch checkbox',
	'text.space': 'ensp emsp nbsp',
	'video.object-fit': 'contain fill cover',
}

const taskAPIs = { RequestTask: 'request', DownloadTask: 'downloadFile' }
const taskMethods = {
	RequestTask: 'abort onHeadersReceived offHeadersReceived onChunkReceived offChunkReceived',
	DownloadTask: 'abort onHeadersReceived offHeadersReceived onProgressUpdate offProgressUpdate',
}
const taskCallbacks = {
	RequestTask: { onHeadersReceived: 'header statusCode cookies', onChunkReceived: 'data' },
	DownloadTask: { onHeadersReceived: 'header', onProgressUpdate: 'progress totalBytesWritten totalBytesExpectedToWrite' },
}

const apiFields = {
	authorize: { object: 'scope' },
	chooseImage: { object: 'count sizeType sourceType', success: 'tempFilePaths tempFiles' },
	chooseVideo: { object: 'maxDuration compressed sourceType camera', success: 'tempFilePath duration size height width' },
	downloadFile: { object: 'url header timeout filePath', success: 'tempFilePath filePath statusCode' },
	getClipboardData: { success: 'data' },
	getLocation: { object: 'type altitude isHighAccuracy highAccuracyExpireTime', success: 'latitude longitude speed accuracy horizontalAccuracy verticalAccuracy altitude' },
	getNetworkType: { success: 'networkType' },
	getStorage: { object: 'key', success: 'data' },
	getStorageInfo: { success: 'keys currentSize limitSize' },
	navigateBack: { object: 'delta' },
	navigateTo: { object: 'url events', success: 'eventChannel' },
	onKeyboardHeightChange: { callback: 'height duration' },
	onLocationChange: { callback: 'latitude longitude speed accuracy horizontalAccuracy verticalAccuracy altitude' },
	onNetworkStatusChange: { callback: 'isConnected networkType' },
	onThemeChange: { callback: 'theme' },
	redirectTo: { object: 'url' },
	reLaunch: { object: 'url' },
	removeStorage: { object: 'key' },
	request: { object: 'url data header method timeout dataType responseType', success: 'data statusCode header cookies' },
	setClipboardData: { object: 'data' },
	setStorage: { object: 'key data' },
	showToast: { object: 'title icon duration' },
	switchTab: { object: 'url' },
	'FileSystemManager.readFile': { object: 'filePath encoding position length', success: 'data' },
	'FileSystemManager.stat': { object: 'path recursive', success: 'stats' },
	'FileSystemManager.writeFile': { object: 'filePath data encoding' },
}

const apiValues = {
	'request.object.method': 'GET HEAD POST PUT DELETE PATCH',
	'request.object.responseType': 'text arraybuffer',
	'request.object.dataType': 'json',
	'getLocation.object.type': 'wgs84 gcj02',
}

const hasWord = (words, value) => typeof words === 'string' && words.split(' ').includes(value)

function hasPath(value, path) {
	for (const field of path) {
		if (!value || typeof value !== 'object' || !Object.hasOwn(value, field)) return false
		value = value[field]
	}
	return value !== undefined
}

export function matchesCapabilitySchema(parts, { available, hasNetworkTask, systemInfo }) {
	const [name, member, value] = parts
	if (Object.hasOwn(components, name)) {
		if (parts.length === 1) return true
		if (name === 'button' && member === 'open-type') {
			if (parts.length === 2) return available('openSetting') || available('getUserInfo')
			return parts.length === 3 && (value === 'openSetting' || value === 'getUserInfo') && available(value)
		}
		const found = hasWord(components[name], member) || hasWord('id class style hidden', member)
		return found && (parts.length === 2 || (parts.length === 3 && hasWord(componentValues[`${name}.${member}`], value)))
	}
	if (Object.hasOwn(taskAPIs, name)) {
		if (!hasNetworkTask(name, taskAPIs[name])) return false
		if (parts.length === 1) return true
		if (parts.length === 2) return hasWord(taskMethods[name], member)
		return parts.length === 4 && value === 'callback' && hasWord(taskCallbacks[name][member], parts[3])
	}
	if (name === 'EventChannel') {
		return (parts.length === 1 || (parts.length === 2 && hasWord('emit on once off', member))) && available('navigateTo')
	}
	if (parts.join('.') === 'request.object.enableChunked') return hasNetworkTask('RequestTask', 'request')

	const groupIndex = parts.findIndex(part => part === 'object' || part === 'success' || part === 'callback' || part === 'return')
	if (groupIndex < 1) return undefined
	const api = parts.slice(0, groupIndex).join('.')
	const [group, ...fields] = parts.slice(groupIndex)
	const isFullSystemInfo = (api === 'getSystemInfoSync' && group === 'return')
		|| ((api === 'getSystemInfo' || api === 'getSystemInfoAsync') && group === 'success')
	const systemApi = group === 'return' && Object.hasOwn(systemInfoFields, api)
	if ((isFullSystemInfo || systemApi) && systemInfo) {
		return (group === 'return' || available(api))
			&& (!systemApi || fields.length === 0 || systemInfoFields[api].includes(fields[0]))
			&& hasPath(systemInfo, fields)
	}
	const groups = Object.hasOwn(apiFields, api) ? apiFields[api] : undefined
	if (!groups || !Object.hasOwn(groups, group)) return undefined
	if (!fields.length) return available(api)
	if (!hasWord(groups[group], fields[0])) return undefined
	const knownValue = fields.length === 1 || (fields.length === 2 && hasWord(apiValues[`${api}.${group}.${fields[0]}`], fields[1]))
	return knownValue && available(api)
}
