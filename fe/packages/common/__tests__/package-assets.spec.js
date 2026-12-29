import { describe, expect, it } from 'vitest'
import { createPackageAssetResolver, resolveStyleUrls } from '../src/core/package-assets.js'

describe('compiled package assets', () => {
	const base = 'https://example.org/session/packages/'
	const resolve = createPackageAssetResolver('demo', base)

	it('leaves native hosts and root deployments alone', () => {
		for (const url of [undefined, '/', 'file:///packages/', 'https://example.org/']) {
			expect(createPackageAssetResolver('demo', url)).toBeUndefined()
		}
		expect(resolveStyleUrls('url(/demo/main/static/a.png)', undefined)).toBe('url(/demo/main/static/a.png)')
	})

	it('resolves legacy stylesheet paths at the Web root only for the active package', () => {
		const options = { legacyStylesheet: true }
		const root = 'https://example.org/'
		const resolveStyle = createPackageAssetResolver('demo', root, undefined, options)
		const path = 'demo/main/static/dot.png?v=1#icon'
		expect(resolveStyle(path)).toBe(root + path)
		expect(resolveStyle('other/main/static/dot.png')).toBe('other/main/static/dot.png')
		expect(createPackageAssetResolver('demo', 'file:///', undefined, options)).toBeUndefined()
	})

	it('decodes CSS escapes in compiled URLs before resolving package paths', () => {
		const dir = base + 'demo/main/'
		const css = String.raw`url(/demo/main/static/a_\6d4b\8bd5.png), url(demo/main/static/b_\80cc\666f 1.png), url("static/c_\01f60a\20 x.png?v=1#dot")`
		const url = name => `url("${dir}static/${encodeURIComponent(name)}")`
		expect(resolveStyleUrls(css, resolve, dir + 'app.css')).toBe([
			url('a_测试.png'), url('b_背景1.png'), `url("${dir}static/c_%F0%9F%98%8A%20x.png?v=1#dot")`,
		].join(', '))
	})

	it('only trims CSS whitespace around an unquoted URL', () => {
		const name = '\u3000icon\u00A0.png#\u3000'
		const css = `url( \t${name}\n )`
		expect(resolveStyleUrls(css, undefined, base + 'app.css')).toBe(`url("${new URL(name, base).href}")`)
	})

	it('leaves invalid unquoted URLs alone but resolves escaped and quoted controls', () => {
		const invalid = ['\u0001', '\u000B', '\u001F', '\u007F'].map(char => `url(a${char}b.png)`).join(', ')
		const valid = String.raw`url(a\b b.png)` + ', url("a\u000Bb.png")'
		const url = `url("${base}a%0Bb.png")`
		expect(resolveStyleUrls(`${invalid}, ${valid}`, undefined, base + 'app.css')).toBe(`${invalid}, ${url}, ${url}`)
	})

	it('only treats a complete CSS function name as url', () => {
		const names = ['预览url', '📷URL', 'my-url', String.raw`\9884\89c8 url`]
		const custom = names.map(name => `${name}(./base\u3000a.png)`).join(' ')
		const css = `.card { --token: ${custom}; background: var(--bg, URL(./a.png)); }`
		expect(resolveStyleUrls(css, undefined, base + 'app.css')).toBe(css.replace('URL(./a.png)', `url("${base}a.png")`))
	})

	it('looks up runtime image paths relative to the owner or package root', () => {
		const images = {
			'icons/a.png': 'root_a.png',
			'pages/icons/a.png': 'pages_a.png',
			'pages/icons/图 标.svg': 'pages_图 标.svg',
		}
		for (const url of [base, 'https://example.org/']) {
			const lookup = createPackageAssetResolver('demo', url, images)
			const root = `${url}demo/main/static/`
			expect(lookup('icons/a.png', '/pages/home')).toBe(`${root}pages_a.png`)
			expect(lookup('./icons/a.png', 'pages/home')).toBe(`${root}pages_a.png`)
			expect(lookup(' ./icons/a.png?v=1 ', 'pages/home')).toBe(`${root}pages_a.png?v=1`)
			expect(lookup(' ./icons/unknown.png ', 'pages/home')).toBe(' ./icons/unknown.png ')
			expect(lookup('../icons/a.png', 'pages/home')).toBe(`${root}root_a.png`)
			expect(lookup('/icons/a.png?v=2#icon', 'pages/home')).toBe(`${root}root_a.png?v=2#icon`)
			for (const name of ['图 标.svg', encodeURIComponent('图 标.svg')]) {
				expect(lookup(`icons/${name}`, 'pages/home')).toBe(root + encodeURIComponent('pages_图 标.svg'))
			}
			expect(lookup('icons/a.png')).toBe('icons/a.png')
			expect(lookup('icons/a.png', 'shared/card')).toBe('icons/a.png')
		}
	})

	it('does not redirect unrelated URLs or escape the package via an image path', () => {
		const lookup = createPackageAssetResolver('demo', base, {
			'icons/a.png': 'a.png',
			'invalid.png': '../other/a.png',
		})
		for (const src of [
			'../../icons/a.png', '/%2e%2e/icons/a.png', '/icons%2fa.png', '/bad%path', '/invalid.png',
			'//icons/a.png', 'https://icons/a.png', 'difile://icons/a.png', 'dimina-image://icons/a.png',
			'data:image/png;base64,AA==', '/other/main/static/a.png', '#a.png',
		]) expect(lookup(src, 'pages/home')).toBe(src)
	})

	it('only resolves current and legacy paths in the active app', () => {
		const path = 'demo/main/static/icons/a.png?v=2#icon'
		expect(resolve(`/${path}`)).toBe(base + path)
		expect(resolve(path)).toBe(base + path)
		for (const source of [
			undefined, null, '', '/logo.png', '/other/main/static/a.png', '/demo/main/static/%2e%2e/logic.js',
			'/demo/main/static-other/a.png', `//${path}`, `https://cdn.example/${path}`, base + path,
			'dimina-image://icon', 'difile://usr/a.png', 'data:image/png;base64,AA==', 'blob:https://example.org/1',
		]) expect(resolve(source)).toBe(source)
	})

	it('preserves shorthands, priority, comments and quoted text while resolving URL tokens', () => {
		const css = `@media screen {
			/* url(/demo/main/static/ignored.png) */
			.box {
				background: url('/demo/main/static/a.png?v=2#icon') no-repeat var(--x) center / contain;
				background-color: #eee;
				mask: URL( demo/main/static/b.png ), url(//cdn.example/c.png) !important;
				content: "url(/demo/main/static/text.png)";
			}
		}`
		expect(resolveStyleUrls(css, resolve)).toBe(css
			.replace("url('/demo/main/static/a.png?v=2#icon')", `url("${base}demo/main/static/a.png?v=2#icon")`)
			.replace('URL( demo/main/static/b.png )', `url("${base}demo/main/static/b.png")`))
	})

	it('uses the stylesheet directory for imports and image sets, without changing type strings', () => {
		const css = '@import "./theme.css"; .x{background:image-set("static/a.png" type("image/png") 1x, "static/b.png" 2x)}'
		const dir = `${base}demo/main/`
		expect(resolveStyleUrls(css, resolve, `${dir}app.css`)).toBe(css
			.replace('./theme.css', `${dir}theme.css`)
			.replaceAll('"static/', `"${dir}static/`))
	})

	it('retains the stylesheet base for other relative URLs', () => {
		const css = 'url("../font.woff2"),url(#icon),url(data:image/png;base64,AA==),url(/static/b.png),url(https://cdn.example/c.png)'
		expect(resolveStyleUrls(css, resolve)).toBe(css)
		expect(resolveStyleUrls(css, resolve, `${base}demo/main/app.css`))
			.toBe(css.replace('../font.woff2', `${base}demo/font.woff2`))
	})
})
