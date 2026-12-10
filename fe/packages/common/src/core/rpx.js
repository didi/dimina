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

export function replaceRpxLengths(styleText, replace) {
	if (typeof styleText !== 'string' || !styleText.includes('rpx')) return styleText
	return styleText.replace(cssToken, (token, number, unit) => {
		if (unit !== 'rpx') return token
		const value = Number(number)
		return Number.isFinite(value) ? replace(value) : token
	})
}

export function rpxVariableName(value) {
	const key = String(value).replace('.', '_').replace('+', '')
	return `${variablePrefix}${key}`
}

export function rpxReference(value) {
	const viewportWidth = Number((value / 7.5).toFixed(6))
	return `var(${rpxVariableName(value)},${viewportWidth}vw)`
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

function setRpxPixelProperties(view, values) {
	const root = view.document.documentElement
	const width = root.clientWidth || view.innerWidth
	if (!Number.isFinite(width) || width <= 0) return

	const isIOS = /iPad|iPhone|iPod/.test(view.navigator.userAgent)
	const minimum = isIOS && (view.devicePixelRatio || 2) !== 1 ? 0.5 : 1
	for (const value of values) {
		// WebView's converter multiplies and divides in float32 before truncating.
		const scaled = Math.fround(Math.fround(Math.fround(value) * Math.fround(width)) / 750)
		if (!Number.isFinite(scaled)) continue
		const pixels = value === 0 ? 0 : Math.sign(value) * Math.max(Math.floor(Math.abs(scaled)), minimum)
		root.style.setProperty(rpxVariableName(value), `${pixels}px`)
	}
}

function registerRpxValues(state, values) {
	const added = []
	for (const value of values) {
		if (!Number.isFinite(value) || state.values.has(value)) continue
		state.values.add(value)
		added.push(value)
	}
	if (added.length) setRpxPixelProperties(state.view, added)
}

export function enableRpxPixelConversion(values = []) {
	const doc = globalThis.document
	const view = doc?.defaultView
	if (!view) return

	let state = doc[rpxPixelState]
	if (!state) {
		state = { values: new Set(), view }
		doc[rpxPixelState] = state
		view.addEventListener('resize', () => setRpxPixelProperties(view, state.values))
	}
	registerRpxValues(state, values)
}

export function isRpxPixelConversionEnabled() {
	return Boolean(globalThis.document?.[rpxPixelState])
}

export function transformRpxToPixels(styleText) {
	const state = globalThis.document[rpxPixelState]
	if (!state) return styleText
	const values = new Set()
	const style = replaceRpxLengths(styleText, (value) => {
		values.add(value)
		return rpxReference(value)
	})
	registerRpxValues(state, values)
	return style
}
