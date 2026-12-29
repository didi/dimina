import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveStyleUrls } from '../../common/src/core/package-assets.js'
import { createWatchBuildPlan } from '../src/bin/watch.js'
import { createAppCacheEntry, createCachedAppBuildPlan } from '../src/common/compile-cache.js'
import { DependencyGraph } from '../src/common/dependency-graph.js'
import build from '../src/index.js'

describe('runtime image paths', () => {
	let root, output, published
	function write(name, content) {
		const file = path.join(root, name)
		fs.mkdirSync(path.dirname(file), { recursive: true })
		fs.writeFileSync(file, content)
		return file
	}
	function readIndex() {
		return JSON.parse(fs.readFileSync(path.join(published, 'main/app-config.json'), 'utf8')).imageAssets
	}

	beforeEach(() => {
		root = fs.mkdtempSync(path.join(os.tmpdir(), 'dmcc-images-'))
		output = path.join(root, 'dist')
		published = path.join(output, 'demo')
		vi.stubEnv('TARGET_PATH', path.join(root, 'staging'))
		write('project.config.json', JSON.stringify({ appid: 'demo', packOptions: {
			ignore: [{ type: 'folder', value: './private/' }, { type: 'file', value: 'icons/excluded.png' }],
			include: [{ type: 'file', value: 'private/public.png' }],
		} }))
		write('app.json', JSON.stringify({ pages: ['pages/index'], subPackages: [{ root: 'feature', pages: ['home'] }] }))
		write('app.js', 'App({})')
		write('pages/index.json', '{}')
		write('feature/home.json', '{}')
	})

	afterEach(() => {
		vi.unstubAllEnvs()
		fs.rmSync(root, { recursive: true, force: true })
	})

	it('publishes an empty image index when a mini program has no images', async () => {
		await build(output, root, true, { stages: [] })
		expect(readIndex()).toEqual({})
	})

	it('rewrites quoted WXSS asset paths containing parentheses', async () => {
		const image = write('pages/banner (1).png', 'background')
		write('pages/index.wxss', '.card { background: url("./banner (1).png?v=2#icon"); }')
		const result = await build(output, root, true, { stages: ['style'] })
		const css = fs.readFileSync(path.join(published, 'main/pages_index.css'), 'utf8')
		const asset = readIndex()['pages/banner (1).png']
		expect(css).toContain('static/' + asset + '?v=2#icon')
		expect(new DependencyGraph(result.dependencyGraph).getFileKinds(image)).toContain('style')
	})

	it.each([false, true])('rewrites unquoted WXSS URLs with escaped quotes (sourcemap=%s)', async sourcemap => {
		const image = write('pages/dot.png', 'background')
		const query = String.raw`?name=O\'Reilly`
		write('pages/index.wxss', `.card { background-image: url(./dot.png${query}); }`)
		const result = await build(output, root, true, { stages: ['style'], sourcemap })
		const css = fs.readFileSync(path.join(published, 'main/pages_index.css'), 'utf8')
		const asset = readIndex()['pages/dot.png']
		expect(css).toContain('static/' + asset + query)
		expect(new DependencyGraph(result.dependencyGraph).getFileKinds(image)).toContain('style')
	})

	it.each([false, true])('keeps Unicode spaces in unquoted WXSS image paths (sourcemap=%s)', async sourcemap => {
		const names = ['示例\u3000图.png', 'a\u00A0b.png']
		const images = names.map(name => write('pages/' + name, 'background'))
		write('pages/index.wxss', `.card { background-image: ${names.map(name => `url(./${name})`).join(', ')}; }`)

		const result = await build(output, root, true, { stages: ['style'], sourcemap })
		const base = 'https://example.org/demo/main/'
		const css = fs.readFileSync(path.join(published, 'main/pages_index.css'), 'utf8')
		const resolved = resolveStyleUrls(css, undefined, base + 'pages_index.css')
		const graph = new DependencyGraph(result.dependencyGraph)
		const assets = readIndex()
		for (const [i, name] of names.entries()) {
			const expected = new URL('static/' + assets['pages/' + name], base).href
			expect(resolved).toContain(`url("${expected}")`)
			expect(graph.getFileKinds(images[i])).toContain('style')
		}
	})

	it.skipIf(process.platform === 'win32').each([false, true])('keeps escaped controls valid in compiled WXSS URLs (sourcemap=%s)', async sourcemap => {
		const name = 'pages/a\u000Bb.png'
		const image = write(name, 'background')
		write('pages/index.wxss', String.raw`.card { background-image: url(./a\b b.png?v=2#icon); }`)
		const result = await build(output, root, true, { stages: ['style'], sourcemap })
		const css = fs.readFileSync(path.join(published, 'main/pages_index.css'), 'utf8')
		const asset = readIndex()[name]
		expect(css).toContain('static/' + encodeURIComponent(asset) + '?v=2#icon')
		expect(fs.readFileSync(path.join(published, 'main/static', asset), 'utf8')).toBe('background')
		expect(new DependencyGraph(result.dependencyGraph).getFileKinds(image)).toContain('style')
	})

	it.each([false, true])('ignores invalid URLs and custom WXSS functions ending in url (sourcemap=%s)', async sourcemap => {
		const image = write('pages/base\u3000a.png', 'background')
		const fallback = write('pages/valid.svg', 'fallback')
		write('pages/index.wxss', `.card {
			--token: 预览url(./base\u3000a.png);
			background-image: url(./valid.svg);
			background-image: url(./a\u000Bb.svg);
		}`)
		const result = await build(output, root, true, { stages: ['style'], sourcemap })
		const css = fs.readFileSync(path.join(published, 'main/pages_index.css'), 'utf8')
		const graph = new DependencyGraph(result.dependencyGraph)
		expect(css).toContain('url(./base')
		expect(css).toContain('static/' + readIndex()['pages/valid.svg'])
		expect(graph.getFileKinds(fallback)).toContain('style')
		expect(graph.getFileKinds(image)).not.toContain('style')
		expect(graph.getFileKinds(path.join(root, 'pages/a\u000Bb.svg'))).not.toContain('style')
	})

	it.each([false, true])('resolves CSS escapes in WXSS image filenames (sourcemap=%s)', async sourcemap => {
		const name = "pages/don't (2).png"
		const image = write(name, 'background')
		write('pages/index.wxss', String.raw`.card { background: url('./don\'t (2).png?v=2#icon'); }`)
		write('feature/home.wxss', String.raw`.card { background: url(/pages/don\27 t\ \(2\).png\?v=2\#icon); }`)

		const result = await build(output, root, true, { stages: ['style'], sourcemap })
		const asset = readIndex()[name]
		expect(fs.readFileSync(path.join(published, 'main/static', asset), 'utf8')).toBe('background')
		const base = 'https://example.org/demo/'
		const expected = new URL('main/static/' + asset + '?v=2#icon', base).href
		for (const file of ['main/pages_index.css', 'sub_feature/feature_home.css']) {
			const css = fs.readFileSync(path.join(published, file), 'utf8')
			expect(resolveStyleUrls(css, undefined, base + file)).toContain('url("' + expected + '")')
		}
		const graph = new DependencyGraph(result.dependencyGraph)
		expect(graph.getFileKinds(image)).toContain('style')
		expect(graph.getAffectedEntries(image)).toEqual(['feature/home', 'pages/index'])
	})

	it('leaves escaped URL text in WXSS strings out of the style graph', async () => {
		const image = write("pages/don't (2).png", 'background')
		write('pages/index.wxss', String.raw`.card::before { content: "url('./don\'t (2).png')"; }`)
		const result = await build(output, root, true, { stages: ['style'] })
		const css = fs.readFileSync(path.join(published, 'main/pages_index.css'), 'utf8')
		expect(css).toContain("url('./don't (2).png')")
		expect(new DependencyGraph(result.dependencyGraph).getFileKinds(image)).not.toContain('style')
	})

	it('rewrites local image names starting with http in tabBar, WXSS and WXML (#450)', async () => {
		write('app.json', JSON.stringify({
			pages: ['pages/index'],
			tabBar: { list: [{ pagePath: 'pages/index', iconPath: 'http-home.png', selectedIconPath: 'https-home.png' }] },
		}))
		write('http-home.png', 'home')
		write('https-home.png', 'selected')
		const image = write('pages/http-bg.png', 'background')
		write('pages/index.wxss', '.card { background-image: url("http-bg.png?v=2#icon"); }')
		write('pages/index.wxml', '<image src="http-bg.png" />')

		const result = await build(output, root, true, { stages: ['view', 'style'] })
		const main = path.join(published, 'main')
		const { app, imageAssets } = JSON.parse(fs.readFileSync(path.join(main, 'app-config.json'), 'utf8'))
		const [tab] = app.tabBar.list
		expect(tab.iconPath).toBe('/demo/main/static/' + imageAssets['http-home.png'])
		expect(tab.selectedIconPath).toBe('/demo/main/static/' + imageAssets['https-home.png'])
		const bg = 'static/' + imageAssets['pages/http-bg.png']
		expect(fs.readFileSync(path.join(main, 'pages_index.css'), 'utf8')).toContain(bg + '?v=2#icon')
		expect(fs.readFileSync(path.join(main, 'pages_index.js'), 'utf8')).toContain('/demo/main/' + bg)
		expect(fs.readFileSync(path.join(main, bg), 'utf8')).toBe('background')
		const graph = new DependencyGraph(result.dependencyGraph)
		expect(graph.getFileKinds(image)).toContain('view')
		expect(graph.getFileKinds(image)).toContain('style')
	})

	it('indexes images by package path without relying on any static reference', async () => {
		const names = ['icons/dot.png', 'feature/icons/dot.png', 'images/图 标.PNG', 'miniprogram_npm/card/a.webp', 'private/public.png']
		for (const name of names) write(name, name)
		for (const name of [
			'private/hidden.png', 'icons/excluded.png', '.cache/old.png', 'node_modules/unused/icon.png',
			'dist/demo/main/static/stale.png', 'dist/other/main/static/stale.png',
		]) {
			write(name, 'skip')
		}
		fs.symlinkSync(path.join(root, 'private/hidden.png'), path.join(root, 'icons/link.png'))
		await build(output, root, true, { stages: [] })
		const index = readIndex()
		expect(Object.keys(index).sort()).toEqual(names.sort())
		for (const name of names) {
			expect(fs.readFileSync(path.join(published, 'main/static', index[name]), 'utf8')).toBe(name)
		}
		expect(fs.readdirSync(path.join(published, 'main/static')).sort()).toEqual(Object.values(index).sort())
	})

	it('compiles a static pathname even when its query or fragment contains bindings', async () => {
		write('pages/cache.png', 'cached')
		write('pages/index.wxml', `<image src="./cache.png?v={{version}}" />
			<image src="./cache.png#{{fragment}}" />`)
		write('feature/home.wxml', '<view />')
		const result = await build(output, root, true, { stages: ['view'] })
		const url = '/demo/main/static/' + readIndex()['pages/cache.png']
		const code = fs.readFileSync(path.join(published, 'main/pages_index.js'), 'utf8')
		expect(code).toContain(url + '?v=')
		expect(code).toContain(url + '#')
		expect(new DependencyGraph(result.dependencyGraph).getFileKinds(path.join(root, 'pages/cache.png'))).toContain('view')
	})

	it('shortens long UTF-8 filenames consistently for both static and dynamic references', async () => {
		const name = '图'.repeat(82) + '.png'
		const other = 'a'.repeat(247) + '.PNG'
		write('pages/' + name, 'first')
		write('feature/' + other, 'second')
		write('pages/index.wxml', `<image src="./${name}"/>`)
		write('feature/home.wxml', '<view />')
		await build(output, root, true, { stages: ['view'] })
		const index = readIndex()
		for (const [key, content] of [['pages/' + name, 'first'], ['feature/' + other, 'second']]) {
			const filename = index[key]
			expect(Buffer.byteLength(filename)).toBeLessThanOrEqual(255)
			expect(path.extname(filename)).toBe(path.extname(key))
			expect(fs.readFileSync(path.join(published, 'main/static', filename), 'utf8')).toBe(content)
		}
		const code = fs.readFileSync(path.join(published, 'main/pages_index.js'), 'utf8')
		expect(code).toContain('/demo/main/static/' + index['pages/' + name])
	})

	it('replaces seeded game images in logic-only watch and cached builds', async () => {
		write('project.config.json', JSON.stringify({ appid: 'demo', compileType: 'game' }))
		write('game.json', '{}')
		write('game.js', "globalThis.icon = './images/icon.png'")
		const filePath = write('images/icon.png', 'first')
		const result = await build(output, root)
		const cacheEntry = createAppCacheEntry(result, root)
		const staticDir = path.join(published, 'main/static')
		const asset = path.join(staticDir, fs.readdirSync(staticDir)[0])
		const watch = createWatchBuildPlan({ event: 'change', filePath, dependencyGraph: new DependencyGraph(result.dependencyGraph), publishedPath: published })
		write('images/icon.png', 'watch')
		const cached = createCachedAppBuildPlan({ cacheEntry, workPath: root, publishedPath: published })
		for (const [plan, content] of [[watch, 'watch'], [cached, 'cache']]) {
			expect(plan.options).toMatchObject({ stages: ['logic'], prepareConfig: false })
			write('images/icon.png', content)
			await build(output, root, true, plan.options)
			expect(fs.readFileSync(asset, 'utf8')).toBe(content)
		}
	})

	it('updates dynamic-only images without rebuilding pages and drops deleted entries on rebuild', async () => {
		const filePath = write('images/icon.png', 'first')
		const result = await build(output, root, true, { stages: [] })
		const cacheEntry = createAppCacheEntry(result, root)
		const plan = createWatchBuildPlan({ event: 'change', filePath, dependencyGraph: new DependencyGraph(result.dependencyGraph), publishedPath: published })
		const options = { prepareConfig: true, affectedEntries: [], stages: [] }
		expect(plan).toMatchObject({ skip: false, incremental: true, options })
		write('images/icon.png', 'updated')
		expect(createCachedAppBuildPlan({ cacheEntry, workPath: root, publishedPath: published }))
			.toMatchObject({ mode: 'incremental', options })
		await build(output, root, true, plan.options)
		const asset = path.join(published, 'main/static', readIndex()['images/icon.png'])
		expect(fs.readFileSync(asset, 'utf8')).toBe('updated')
		fs.unlinkSync(filePath)
		await build(output, root, true, { stages: [] })
		expect(readIndex()?.['images/icon.png']).toBeUndefined()
		expect(fs.existsSync(asset)).toBe(false)
	})
})
