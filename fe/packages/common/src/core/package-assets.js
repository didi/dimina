// Render and components can bundle Common separately but share one page document.
export const PACKAGE_ASSET_RESOLVER = Symbol.for('dimina.packageAssetResolver')

export function resolvePackageAsset(source, doc = document) {
	return doc[PACKAGE_ASSET_RESOLVER]?.(source) ?? source
}

// Only DMCC's static files belong under this app's package base. Ordinary
// root-relative paths, other apps, virtual files and network URLs keep their meaning.
export function createPackageAssetResolver(appId, base) {
	if (!appId || !base || !/^https?:\/\//i.test(base) || new URL(base).pathname === '/') return
	const prefix = `${appId}/main/static/`
	const root = new URL(prefix, base).href
	return (source) => {
		if (typeof source !== 'string') return source
		const path = source.startsWith('/') ? source.slice(1) : source
		if (!path.startsWith(prefix)) return source
		const url = new URL(path, base).href
		return url.startsWith(root) ? url : source
	}
}

// Rewrite before parsing. CSSOM cannot round-trip a var() shorthand after a
// longhand override. A quoted string is a URL only in url(), @import or image-set().
const cssString = String.raw`"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'`
const cssToken = new RegExp(String.raw`\/\*[\s\S]*?\*\/|\burl\(\s*(${cssString}|(?:\\.|[^\s"')\\])+)\s*\)|(@import\s+)?(${cssString})|(-?\b[\w-]+|)\(|\)`, 'gi')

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
		if (!value || /^(?:[a-z][\w+.-]*:|\/\/|#)/i.test(value)) return match
		const source = value.replace(/\\([ "'()])/g, '$1')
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
