// Render and components can bundle Common separately but share one page document.
export const PACKAGE_ASSET_RESOLVER = Symbol.for('dimina.packageAssetResolver')

export function resolvePackageAsset(source, doc = document) {
	return doc[PACKAGE_ASSET_RESOLVER]?.(source) ?? source
}

// Resolve a binding only if its final path exists in this package. Unknown
// URLs retain the host's normal handling (including virtual and remote files).
function lookupImage(source, ownerPath, imageAssets) {
	if (!source || /^(?:[a-z][\w+.-]*:|\/\/)/i.test(source)) return
	const pathname = source.split(/[?#]/, 1)[0]
	if (!pathname || pathname.includes('\\') || /%(?:2f|5c)/i.test(pathname)) return
	const parts = pathname.startsWith('/') ? [] : ownerPath.replace(/^\//, '').split('/').slice(0, -1)
	for (const part of pathname.split('/')) {
		if (!part || part === '.') continue
		if (part === '..') {
			if (parts.length === 0) return
			parts.pop()
		}
		else parts.push(part)
	}
	const key = parts.join('/')
	let filename = imageAssets[key]
	if (!filename && key.includes('%')) {
		try { filename = imageAssets[decodeURIComponent(key)] }
		catch { return }
	}
	if (typeof filename !== 'string' || !filename || /[/\\]/.test(filename) || filename === '.' || filename === '..') return
	return encodeURIComponent(filename) + source.slice(pathname.length)
}

export function createPackageAssetResolver(appId, base, imageAssets, { legacyStylesheet = false } = {}) {
	if (!appId || !base || !/^https?:\/\//i.test(base)) return
	if (!imageAssets && !legacyStylesheet && new URL(base).pathname === '/') return
	const prefix = `${appId}/main/static/`
	const root = new URL(prefix, base).href
	return (source, ownerPath) => {
		if (typeof source !== 'string') return source
		const reference = typeof ownerPath === 'string' ? source.trim() : source
		const path = reference.startsWith('/') ? reference.slice(1) : reference
		if (path.startsWith(prefix)) {
			const url = new URL(path, base).href
			return url.startsWith(root) ? url : source
		}
		if (imageAssets && typeof ownerPath === 'string') {
			const image = lookupImage(reference, ownerPath, imageAssets)
			if (image) return new URL(image, root).href
		}
		return source
	}
}

// Rewrite before parsing. CSSOM cannot round-trip a var() shorthand after a
// longhand override. A quoted string is a URL only in url(), @import or image-set().
const cssString = String.raw`"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'`
// CSS whitespace is narrower than JS \s. NBSP and ideographic spaces are URL characters.
const cssWhitespace = String.raw`\t\n\f\r `
// A hex escape may consume one whitespace character, even in an unquoted URL.
const cssEscape = String.raw`\\(?:[\da-f]{1,6}(?:\r\n|[${cssWhitespace}])|[^\r\n\f])`
// JS \b splits CSS names like 预览url and \9884\89c8 url. Consume the ASCII
// suffix with the preceding non-ASCII characters or escapes.
const cssNameTail = String.raw`(?:[\u0080-\uFFFF]|${cssEscape})+[\w-]*`
// Unquoted URLs cannot contain raw whitespace, non-printable characters or parentheses.
const cssUrl = String.raw`(?:${cssEscape}|[^\x00-\x20\x7F"'()\\])+`
const urlFunction = String.raw`\burl\([${cssWhitespace}]*(${cssString}|${cssUrl})[${cssWhitespace}]*\)`
const cssToken = new RegExp(String.raw`\/\*[\s\S]*?\*\/|${urlFunction}|(@import\s+)?(${cssString})|${cssNameTail}|(-?\b[\w-]+|)\(|\)`, 'gi')

// Consume comments and string literals too, so text such as content: "url(...)"
// can never be mistaken for an asset reference by the compiler.
export function replaceCssUrlFunctions(css, replace) {
	return css.replace(cssToken, (match, rawUrl) => rawUrl ? replace(match, rawUrl) : match)
}

export function decodeCssUrl(value) {
	if (!value.includes('\\')) return value
	return value.replace(/\\(?:([\da-f]{1,6})(?:\r\n|[\t\n\f\r ])?|\r\n|[\n\f\r]|([\s\S]))/gi, (_, hex, literal) => {
		if (!hex) return literal ?? ''
		const code = Number.parseInt(hex, 16)
		return !code || code > 0x10FFFF || (code >= 0xD800 && code <= 0xDFFF) ? '\uFFFD' : String.fromCodePoint(code)
	})
}

export function resolveStyleUrls(css, resolve, stylesheetUrl) {
	if ((!resolve && !stylesheetUrl) || typeof css !== 'string' || !/(?:url\(|image-set\(|@import)/i.test(css)) return css
	const functions = []
	return css.replace(cssToken, (match, rawUrl, importRule, string, name) => {
		if (name !== undefined) functions.push(name.toLowerCase())
		else if (match === ')') functions.pop()
		const parent = functions[functions.length - 1]
		const inImageSet = parent === 'image-set' || parent === '-webkit-image-set'
		if (!rawUrl && !(string && (importRule || inImageSet))) return match

		const raw = rawUrl || string
		const value = raw.startsWith('"') || raw.startsWith("'") ? raw.slice(1, -1) : raw
		const source = decodeCssUrl(value)
		if (!source || /^(?:[a-z][\w+.-]*:|\/\/|#)/i.test(source)) return match
		let url = resolve?.(source) ?? source
		if (url === source) {
			// Inlined package CSS must keep the original file's base for fonts,
			// relative images, imports and other non-package references.
			if (!stylesheetUrl || source.startsWith('/')) return match
			url = new URL(source, stylesheetUrl).href
		}
		return rawUrl ? `url("${url}")` : `${importRule || ''}"${url}"`
	})
}
