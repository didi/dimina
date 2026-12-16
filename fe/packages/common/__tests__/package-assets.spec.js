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
