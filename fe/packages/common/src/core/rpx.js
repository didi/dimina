export const APP_RPX_VALUES_PROPERTY = '--dimina-rpx-app'
export const PAGE_RPX_VALUES_PROPERTY = '--dimina-rpx-page'

const variablePrefix = '--dimina-rpx-value-'
const cssEscape = String.raw`\\(?:[\da-fA-F]{1,6}(?:\r\n|[ \t\r\n\f])?|[^\r\n\f])`
const cssName = String.raw`(?:[\w\u0080-\uFFFF-]|${cssEscape})+`
const cssString = String.raw`(?:"(?:\\[\s\S]|[^"\\])*(?:"|\\?$)|'(?:\\[\s\S]|[^'\\])*(?:'|\\?$))`
const cssIgnored = String.raw`(?:\/\*[\s\S]*?(?:\*\/|$)|${cssString}|[uU][rR][lL]\((?:${cssString}|${cssEscape}|[^"'\\)])*(?:\)|$))`
const cssNumber = String.raw`[+-]?(?:\d*\.\d+|\d+)(?:[eE][+-]?\d+)?`
const cssToken = new RegExp(String.raw`${cssIgnored}|#${cssName}|(${cssNumber})(${cssName})?|${cssName}`, 'g')
const rpxReferencePattern = new RegExp(String.raw`${cssIgnored}|var\(\s*${variablePrefix}(-?\d+(?:_\d+)?(?:e-?\d+)?)\s*,`, 'g')

const hasRpxUnit = /rpx/i

export function replaceRpxLengths(styleText, replace) {
	if (typeof styleText !== 'string' || !hasRpxUnit.test(styleText)) return styleText
	return styleText.replace(cssToken, (token, number, unit) => {
		if (!unit || unit.toLowerCase() !== 'rpx') return token
		const value = Number(number)
		return Number.isFinite(value) ? replace(value) : token
	})
}

export function rpxVariableName(value) {
	const key = String(value).replace('.', '_').replace('+', '')
	return `${variablePrefix}${key}`
}

function rpxViewportLength(value) {
	const viewportWidth = Number((value / 7.5).toFixed(6))
	return `${Object.is(viewportWidth, -0) ? 0 : viewportWidth}vw`
}

export function transformRpxToViewport(styleText) {
	return replaceRpxLengths(styleText, rpxViewportLength)
}

export function rpxReference(value) {
	return `var(${rpxVariableName(value)},${rpxViewportLength(value)})`
}

export function getRpxReferenceValues(css) {
	const values = new Set()
	for (const [, key] of css.matchAll(rpxReferencePattern)) {
		if (key === undefined) continue
		const value = Number(key.replace('_', '.'))
		if (Number.isFinite(value)) values.add(value)
	}
	return [...values]
}

// Render and components can each bundle Common. They share the page document.
const rpxPixelState = Symbol.for('dimina.rpxPixelConversion')

function readViewport(state) {
	const { view } = state
	const viewportWidth = view.document.documentElement.clientWidth || view.innerWidth
	const width = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 0
	const pixelRatio = view.devicePixelRatio || 2
	const changed = width !== state.width || pixelRatio !== state.pixelRatio
	state.width = width
	state.pixelRatio = pixelRatio
	return changed
}

function rpxPixelLength(value, state) {
	if (!state.width) return
	// Preserve float32 rounding of the viewport calculation before truncation.
	const scaled = Math.fround(Math.fround(Math.fround(value) * Math.fround(state.width)) / 750)
	if (!Number.isFinite(scaled)) return
	const minimum = state.isIOS && state.pixelRatio !== 1 ? 0.5 : 1
	const pixels = value === 0 ? 0 : Math.sign(value) * Math.max(Math.floor(Math.abs(scaled)), minimum)
	return `${pixels}px`
}

function updateStaticStyles(state) {
	const style = state.view.document.documentElement.style
	for (const value of state.staticValues) {
		const property = rpxVariableName(value)
		const length = rpxPixelLength(value, state)
		if (length === undefined) style.removeProperty(property)
		else style.setProperty(property, length)
	}
}

function dispatchChange(state) {
	const EventCtor = state.view.Event || Event
	state.events.dispatchEvent(new EventCtor('change'))
}

function refreshViewport(state) {
	if (!state.enabled || !readViewport(state)) return
	updateStaticStyles(state)
	dispatchChange(state)
}

function observeRootSize(state) {
	const { view } = state
	if (typeof view.ResizeObserver !== 'function') return
	state.rootObserver ??= new view.ResizeObserver(() => {
		if (!state.enabled || state.viewportFrame !== undefined) return
		// Perform style writes outside ResizeObserver delivery to avoid a resize loop.
		if (typeof view.requestAnimationFrame === 'function') {
			state.viewportFrame = view.requestAnimationFrame(() => {
				state.viewportFrame = undefined
				refreshViewport(state)
			})
		}
		else {
			state.viewportFrame = 0
			Promise.resolve().then(() => {
				if (state.viewportFrame !== 0) return
				state.viewportFrame = undefined
				refreshViewport(state)
			})
		}
	})
	// Scrollbars can change the root's layout width without firing window.resize.
	state.rootObserver.observe(view.document.documentElement)
}

function getOrCreateRpxPixelState() {
	const doc = globalThis.document
	const view = doc?.defaultView
	if (!view) return

	let state = doc[rpxPixelState]
	if (!state) {
		const EventTargetCtor = view.EventTarget || EventTarget
		state = {
			enabled: false,
			events: new EventTargetCtor(),
			isIOS: /iPad|iPhone|iPod/.test(view.navigator.userAgent),
			pixelRatio: 0,
			staticValues: new Set(),
			view,
			width: 0,
		}
		doc[rpxPixelState] = state
		view.addEventListener('resize', () => refreshViewport(state))
	}
	return state
}

export function enableRpxPixelConversion(values = []) {
	const state = getOrCreateRpxPixelState()
	if (!state) return

	const style = state.view.document.documentElement.style
	const staticValues = new Set(Array.from(values).filter(Number.isFinite))
	for (const value of state.staticValues) {
		if (!staticValues.has(value)) style.removeProperty(rpxVariableName(value))
	}
	const viewportChanged = readViewport(state)
	const wasEnabled = state.enabled
	state.enabled = true
	state.staticValues = staticValues
	updateStaticStyles(state)
	if (!wasEnabled) observeRootSize(state)
	if (!wasEnabled || viewportChanged) dispatchChange(state)
}

export function disableRpxPixelConversion() {
	const state = globalThis.document?.[rpxPixelState]
	if (!state?.enabled) return

	const style = state.view.document.documentElement.style
	for (const value of state.staticValues) {
		style.removeProperty(rpxVariableName(value))
	}
	state.staticValues.clear()
	state.enabled = false
	state.rootObserver?.disconnect()
	if (state.viewportFrame !== undefined) {
		if (typeof state.view.cancelAnimationFrame === 'function') {
			state.view.cancelAnimationFrame(state.viewportFrame)
		}
		state.viewportFrame = undefined
	}
	dispatchChange(state)
}

export function subscribeRpxPixelConversion(callback) {
	const state = getOrCreateRpxPixelState()
	if (!state) return () => {}
	const listener = () => callback()
	state.events.addEventListener('change', listener)
	return () => state.events.removeEventListener('change', listener)
}

export function isRpxPixelConversionEnabled() {
	return globalThis.document?.[rpxPixelState]?.enabled === true
}

export function transformRpxToPixels(styleText) {
	const state = globalThis.document?.[rpxPixelState]
	if (!state?.enabled) return styleText
	return replaceRpxLengths(styleText, value => rpxPixelLength(value, state) ?? rpxViewportLength(value))
}
