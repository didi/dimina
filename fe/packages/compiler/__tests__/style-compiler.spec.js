import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import postcss from 'postcss'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { APP_RPX_VALUES_PROPERTY, PAGE_RPX_VALUES_PROPERTY, rpxReference } from '../../common/src/core/rpx.js'
import { boostExternalClassSelectors, ensureImportSemicolons, normalizeCssUrlValue, normalizeRootStyleImports, resolveStyleImportPath } from '../src/core/style-compiler'
import { getAppStyleScopeId, getComponent, getDependencyGraph, getPages, storeInfo } from '../src/env.js'
import { compileSS } from '../src/core/style-compiler.js'
import { compileML } from '../src/core/view-compiler.js'
import { createWatchBuildPlan } from '../src/bin/watch.js'

describe('ensureImportSemicolons', () => {
	it('should add semicolons to @import statements that do not have them', () => {
		const input = `@import url("style1.css")
@import url("style2.css");
@import "style3.css"
@import "style4.css";`

		const expected = `@import url("style1.css");
@import url("style2.css");
@import "style3.css";
@import "style4.css";`

		expect(ensureImportSemicolons(input)).toEqual(expected)
	})

	it('should not modify @import statements that already have semicolons', () => {
		const input = `@import url("style1.css");
@import "style2.css";`

		expect(ensureImportSemicolons(input)).toEqual(input)
	})

	it('should handle @import statements with comments', () => {
		const input = `/* Comment */
@import url("style1.css") /* inline comment */
@import "style2.css"; /* another comment */`

		const expected = `/* Comment */
@import url("style1.css") /* inline comment */;
@import "style2.css"; /* another comment */`

		expect(ensureImportSemicolons(input)).toEqual(expected)
	})

	it('should handle complex CSS with multiple @import statements', () => {
		const input = `/* Header styles */
@import url("header.css")

body {
  margin: 0;
  padding: 0;
}

@import "footer.css"

.container {
  max-width: 1200px;
}`

		const expected = `/* Header styles */
@import url("header.css");

body {
  margin: 0;
  padding: 0;
}

@import "footer.css";

.container {
  max-width: 1200px;
}`

		expect(ensureImportSemicolons(input)).toEqual(expected)
	})

	it('should return the original CSS if there are no @import statements', () => {
		const input = `body {
  margin: 0;
  padding: 0;
}

.container {
  max-width: 1200px;
}`

		expect(ensureImportSemicolons(input)).toEqual(input)
	})

	it('should handle empty input', () => {
		expect(ensureImportSemicolons('')).toEqual('')
	})
})

describe('style import path helpers', () => {
	it('应该将根路径 import 解析到小程序项目根目录', () => {
		const result = resolveStyleImportPath('/tmp/app/pages/home/index.less', '/variable.less', '/tmp/app')
		expect(result.endsWith('/variable.less')).toBe(true)
		expect(result.includes('/pages/home/')).toBe(false)
	})

	it('应该将根路径 less import 重写为绝对路径', () => {
		const result = normalizeRootStyleImports('@import "/variable.less";', '/tmp/app')
		expect(result).toContain('/variable.less')
		expect(result).not.toContain('@import "/variable.less";')
	})
})

describe('normalizeCssUrlValue', () => {
	it('应该将协议相对 URL 规范化为 https', () => {
		const input = 'url(//at.alicdn.com/iconfont.woff2?t=1)'
		expect(normalizeCssUrlValue(input, '/tmp/app/pages/index.wxss')).toBe('url(https://at.alicdn.com/iconfont.woff2?t=1)')
	})

	it('应该保留 https URL 不变', () => {
		const input = 'url("https://example.com/a.png")'
		expect(normalizeCssUrlValue(input, '/tmp/app/pages/index.wxss')).toBe(input)
	})
})

describe('external class selector specificity', () => {
	it('adds a higher-specificity alternative only for external-class roots', () => {
		const output = boostExternalClassSelectors('.loading[data-v-parent]{display:flex}', 'parent')

		expect(output).toContain('.loading[data-v-parent]')
		expect(output).toContain('.loading[data-v-parent][data-dd-external-class-scope~=data-v-parent]')
		expect(output).not.toContain('@supports')
	})
})

describe('style compiler regressions', () => {
	let tempDir
	let outputDir
	let originalTargetPath

	function writeProjectFile(filePath, content) {
		const fullPath = path.join(tempDir, filePath)
		fs.mkdirSync(path.dirname(fullPath), { recursive: true })
		fs.writeFileSync(fullPath, content)
	}

	function prepareBaseProject(extraPageJson = {}, styleExt = 'wxss') {
		writeProjectFile('app.json', JSON.stringify({
			pages: ['pages/home/index'],
		}))
		writeProjectFile('project.config.json', JSON.stringify({ appid: 'test-app-id' }))
		writeProjectFile('pages/home/index.wxml', '<view>home</view>')
		writeProjectFile(`pages/home/index.${styleExt}`, '')
		writeProjectFile('pages/home/index.json', JSON.stringify(extraPageJson))
	}

	beforeEach(() => {
		originalTargetPath = process.env.TARGET_PATH
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'style-compiler-regression-'))
		outputDir = path.join(tempDir, 'dist')
		fs.mkdirSync(outputDir, { recursive: true })
		process.env.TARGET_PATH = outputDir
	})

	afterEach(() => {
		vi.restoreAllMocks()
		vi.unstubAllEnvs()
		if (originalTargetPath) {
			process.env.TARGET_PATH = originalTargetPath
		}
		else {
			delete process.env.TARGET_PATH
		}

		if (tempDir && fs.existsSync(tempDir)) {
			fs.rmSync(tempDir, { recursive: true, force: true })
		}
	})

	it.each([undefined, '1'])('emits an app.css-relative background with ASSETS_PATH_PREFIX=%s', async (prefix) => {
		vi.stubEnv('ASSETS_PATH_PREFIX', prefix)
		prepareBaseProject()
		writeProjectFile('images/dot.png', 'image')
		writeProjectFile('app.wxss', '.bg { background: url(/images/dot.png) no-repeat center / contain; }')
		storeInfo(tempDir)
		await compileSS([{ path: 'app', id: getAppStyleScopeId() }], null, { completedTasks: 0 })

		const dir = path.join(outputDir, 'main')
		const css = fs.readFileSync(path.join(dir, 'app.css'), 'utf8')
		const url = css.match(/url\(([^)]+)\)/)[1]
		expect(url).toMatch(/^static\/[^/]+_dot\.png$/)
		expect(fs.readFileSync(path.resolve(dir, url), 'utf8')).toBe('image')
	})

	it.each(['', '?v=2#icon'])('tracks the source file for WXSS background URL dot.png%s', async (suffix) => {
		prepareBaseProject()
		writeProjectFile('images/dot.png', 'image')
		writeProjectFile('pages/home/index.wxss', `.dot { background: url(/images/dot.png${suffix}) no-repeat; }`)

		storeInfo(tempDir)
		await compileSS(getPages().mainPages, null, { completedTasks: 0 })

		const css = fs.readFileSync(path.join(outputDir, 'main/pages_home_index.css'), 'utf8')
		expect(css).toContain('url(static/')
		expect(css).toContain(`_dot.png${suffix}`)
		const dependencyGraph = getDependencyGraph()
		const filePath = path.join(tempDir, 'images/dot.png')
		const images = dependencyGraph.toJSON().fileEdges.filter(edge => edge.file.includes('.png'))
		expect(images.map(edge => edge.file)).toEqual([filePath])
		expect(createWatchBuildPlan({ event: 'change', filePath, dependencyGraph, publishedPath: outputDir }))
			.toMatchObject({ skip: false, options: { affectedEntries: ['pages/home/index'] } })
	})

	it.each([false, true])('tracks Sass modules and their forwarded partials (sourcemap=%s)', async (sourcemap) => {
		prepareBaseProject({}, 'scss')
		writeProjectFile('styles/_sizes.scss', '$space: 150rpx;')
		writeProjectFile('pages/home/_theme.scss', '@forward "styles/sizes";')
		writeProjectFile('pages/home/index.scss', [
			'@use "sass:math";',
			'@use "sass:color";',
			'@use "./theme";',
			'.card { padding: math.div(theme.$space, 2); color: color.adjust(black, $lightness: 20%); }',
		].join('\n'))

		storeInfo(tempDir)
		await compileSS(getPages().mainPages, null, { completedTasks: 0 }, { sourcemap })

		const css = fs.readFileSync(path.join(outputDir, 'main/pages_home_index.css'), 'utf8')
		expect(css).toContain(`padding:${rpxReference(75)}`)
		expect(css).toContain('color:#333')
		const dependencyGraph = getDependencyGraph()
		for (const partial of ['pages/home/_theme.scss', 'styles/_sizes.scss']) {
			const filePath = path.join(tempDir, partial)
			expect(createWatchBuildPlan({ event: 'change', filePath, dependencyGraph, publishedPath: outputDir }))
				.toMatchObject({ skip: false, options: { affectedEntries: ['pages/home/index'], stages: ['style'] } })
		}
	})

	it('preserves CSS slashes and user-defined Sass functions while migrating legacy arithmetic', async () => {
		prepareBaseProject({}, 'scss')
		writeProjectFile('pages/home/index.scss', [
			'@use "sass:math";',
			'@use "sass:color";',
			'@function lighten($color, $amount) { @return color.adjust($color, $lightness: $amount); }',
			'$space: 40rpx;',
			'.card {',
			'  width: math.div($space, 2);',
			'  height: calc(100% / var(--columns));',
			'  color: lighten(black, 20%);',
			'  font: 16px/1.5 sans-serif;',
			'  aspect-ratio: 16 / 9;',
			'  grid-column: 1 / 3;',
			'  border-radius: 10px / 12px;',
			'  background: center / cover no-repeat;',
			'  --ratio: 3 / 2;',
			'  content: "darken(white, 20%)";',
			'}',
		].join('\n'))
		storeInfo(tempDir)
		await compileSS(getPages().mainPages, null, { completedTasks: 0 })

		const css = fs.readFileSync(path.join(outputDir, 'main/pages_home_index.css'), 'utf8')
		expect(css).toContain(`width:${rpxReference(20)}`)
		expect(css).toContain('color:#333')
		expect(css).toMatch(/height:calc\(100%\s*\/\s*var\(--columns\)\)/)
		expect(css).toMatch(/font:16px\s*\/\s*1\.5/)
		expect(css).toContain('darken(white, 20%)')
		expect(fs.existsSync(path.join(outputDir, 'main/pages_home_index.css.map'))).toBe(false)
	})

	it('resolves a shared stylesheet from both main and nested subpackage output directories', async () => {
		prepareBaseProject()
		writeProjectFile('images/dot.png', 'image')
		writeProjectFile('shared.wxss', '.dot { background: url(/images/dot.png?v=2#icon); }')
		writeProjectFile('pages/home/index.wxss', '@import "/shared.wxss";')
		storeInfo(tempDir)
		const pages = getPages().mainPages
		for (const root of [null, 'sub_feature/detail']) {
			await compileSS(pages, root, { completedTasks: 0 }, { preserveCache: true })
			const dir = path.join(outputDir, root || 'main')
			const css = fs.readFileSync(path.join(dir, 'pages_home_index.css'), 'utf8')
			const url = css.match(/url\(([^)]+)\)/)[1]
			expect(url).toMatch(/_dot\.png\?v=2#icon$/)
			expect(fs.readFileSync(path.resolve(dir, url.split('?')[0]), 'utf8')).toBe('image')
		}
	})

	it('handles circular component dependency without emitting undefined', async () => {
		prepareBaseProject({
			usingComponents: { 'comp-a': '/components/a' },
		})

		writeProjectFile('components/a.json', JSON.stringify({
			component: true,
			usingComponents: { 'comp-b': '/components/b' },
		}))
		writeProjectFile('components/a.wxss', '.a { color: red; }')
		writeProjectFile('components/b.json', JSON.stringify({
			component: true,
			usingComponents: { 'comp-a': '/components/a' },
		}))
		writeProjectFile('components/b.wxss', '.b { color: blue; }')

		const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

		storeInfo(tempDir)
		await compileSS(getPages().mainPages, null, { completedTasks: 0 })

		const outputCss = fs.readFileSync(path.join(outputDir, 'main/pages_home_index.css'), 'utf-8')
		expect(outputCss).not.toContain('undefined')
		expect(outputCss).toContain('.a')
		expect(outputCss).toContain('.b')
		expect(warnSpy).not.toHaveBeenCalled()
	})

	it('keeps compiled rpx stable when page-meta changes the rem root size', async () => {
		prepareBaseProject()
		writeProjectFile('pages/home/index.wxml', '<page-meta root-font-size="system"/><view class="box"/>')
		writeProjectFile('pages/home/index.wxss', '.box { width: 750rpx; margin-left: -7.5rpx; font-size: 1rem; }')

		storeInfo(tempDir)
		await compileSS(getPages().mainPages, null, { completedTasks: 0 })

		const outputCss = fs.readFileSync(path.join(outputDir, 'main/pages_home_index.css'), 'utf-8')
		expect(outputCss).toContain(`width:${rpxReference(750)}`)
		expect(outputCss).toContain(`margin-left:${rpxReference(-7.5)}`)
		expect(outputCss).toContain('font-size:1rem')
		expect(outputCss).not.toContain('750rem')
		expect(outputCss).toContain(`:root{${PAGE_RPX_VALUES_PROPERTY}:enabled 750 -7.5}`)
	})

	it.each([false, true])('emits rpx values from app, imported, and page styles (sourcemap=%s)', async (sourcemap) => {
		prepareBaseProject()
		writeProjectFile('app.wxss', 'page { font-size: 28rpx }')
		writeProjectFile('pages/home/size.wxss', '.size { margin-left: -16rpx }')
		writeProjectFile('pages/home/index.wxss', [
			'@import "./size.wxss";',
			'.box { width: calc(100% - 20rpx); padding: 20rpx; content: "20rpx"; font-size: 1rem }',
		].join('\n'))

		storeInfo(tempDir)
		await compileSS([{ path: 'app', id: getAppStyleScopeId() }, ...getPages().mainPages], null, { completedTasks: 0 }, { sourcemap })

		const appCss = fs.readFileSync(path.join(outputDir, 'main/app.css'), 'utf-8')
		const pageCss = fs.readFileSync(path.join(outputDir, 'main/pages_home_index.css'), 'utf-8')
		expect(appCss).toContain(`font-size:${rpxReference(28).split(',')[0]},`)
		expect(appCss).toContain(`:root{${APP_RPX_VALUES_PROPERTY}:enabled 28}`)
		expect(pageCss).toContain(`margin-left:${rpxReference(-16).split(',')[0]},`)
		expect(pageCss).toContain(`width:calc(100% - ${rpxReference(20).split(',')[0]},`)
		expect(pageCss).toContain('content:"20rpx"')
		expect(pageCss).toContain('font-size:1rem')
		expect(pageCss).toMatch(new RegExp(`:root\\{${PAGE_RPX_VALUES_PROPERTY}:enabled (?:-16 20|20 -16)\\}`))
	})

	it('emits app and page rpx markers even without stylesheet content', async () => {
		prepareBaseProject()
		storeInfo(tempDir)

		await compileSS([{ path: 'app', id: getAppStyleScopeId() }, ...getPages().mainPages], null, { completedTasks: 0 })
		const appCss = fs.readFileSync(path.join(outputDir, 'main/app.css'), 'utf-8')
		const pageCss = fs.readFileSync(path.join(outputDir, 'main/pages_home_index.css'), 'utf-8')
		expect(appCss.trim()).toBe(`:root{${APP_RPX_VALUES_PROPERTY}:enabled}`)
		expect(pageCss.trim()).toBe(`:root{${PAGE_RPX_VALUES_PROPERTY}:enabled}`)
	})

	it.each([false, true])('preserves WXSS tag specificity across scoped imports (sourcemap=%s, #452)', async (sourcemap) => {
		prepareBaseProject()
		writeProjectFile('app.wxss', '.demo { align-items: center; } button { font-size: 16px; line-height: 1.2; }')
		writeProjectFile('common/reset.wxss', '.reset\\,alt, view, button, .reset { align-items: stretch; }')
		writeProjectFile('pages/home/index.wxss', [
			'@import "../../common/reset.wxss";',
			'view > button::after { content: "B"; }',
			'view.demo > text::before { content: "A"; }',
			'.dd-view { color: red; }',
		].join('\n'))

		storeInfo(tempDir)
		const appScopeId = getAppStyleScopeId()
		const [page] = getPages().mainPages
		await compileSS([{ path: 'app', id: appScopeId }, page], null, { completedTasks: 0 }, { sourcemap })

		const appCss = fs.readFileSync(path.join(outputDir, 'main/app.css'), 'utf8')
		const pageCss = fs.readFileSync(path.join(outputDir, 'main/pages_home_index.css'), 'utf8')
		const scope = `[data-v-${page.id}]`
		const external = `[data-dd-external-class-scope~=data-v-${page.id}]`
		const view = ':where(.dd-view):is(*,view)'
		expect(appCss).toContain(`.demo[data-v-${appScopeId}]`)
		expect(appCss).toContain(`:where(.dd-button[data-v-${appScopeId}]):is(*,button)`)
		expect(pageCss).toContain(`:where(.dd-view${scope}):is(*,view)`)
		expect(pageCss).toContain(`:where(.dd-button${scope}):is(*,button)`)
		expect(pageCss).toContain(`${view}>:where(.dd-button${scope}):is(*,button):after`)
		expect(pageCss).not.toContain(`:is(*,button)${scope}`)
		expect(pageCss).not.toContain(`${view}${scope}`)
		expect(pageCss).toContain(`.reset\\,alt${scope}${external}`)
		expect(pageCss).toContain(`.reset${scope}${external}`)
		expect(pageCss).toContain(`${view}.demo>:where(.dd-text):is(*,text)${scope}:before`)
		expect(pageCss).toContain(`.dd-view${scope}`)
		// Chrome 83 drops the entire selector list if even one entry uses :where().
		const fallbacks = []
		const prefixed = []
		postcss.parse(pageCss).walkRules((rule) => {
			const parent = rule.parent
			if (parent.type === 'root') return
			const nested = parent.parent.type === 'atrule'
			expect((nested ? parent.parent : parent).params).toBe('not selector(:where(*):is(*))')
			if (parent.params === 'selector(:-webkit-any(*))') {
				prefixed.push(rule.selector)
			}
			else {
				if (nested) expect(parent.params).toBe('not selector(:-webkit-any(*))')
				fallbacks.push(rule.selector)
			}
		})
		expect(prefixed.join(',')).toContain(`:-webkit-any(.dd-button${scope})`)
		expect(prefixed.join(',')).toContain(`:-webkit-any(.dd-view${scope})`)
		expect(prefixed.join(',')).toContain(`.reset${scope}${external}`)
		const legacy = fallbacks.join(',')
		expect(legacy).toContain(`.dd-view${scope}`)
		expect(legacy).toContain(`.dd-button${scope}`)
		expect(legacy).not.toContain(`.dd-button${scope}${external}`)
		expect(legacy).toContain(`.reset\\,alt${scope}${external}`)
		expect(legacy).toContain(`.dd-view.demo>.dd-text${scope}:before`)
		expect(legacy).not.toContain(':where(')
		expect(legacy).not.toContain(':-webkit-any(')
	})

	it('preserves caller-before-child style order while emitting external-class override selectors', async () => {
		prepareBaseProject({
			usingComponents: { parent: '/components/parent' },
		})
		writeProjectFile('pages/home/index.wxss', '.page-style { color: black; }')
		writeProjectFile('components/parent.json', JSON.stringify({
			component: true,
			usingComponents: { child: '/components/child' },
		}))
		writeProjectFile('components/parent.wxss', '.parent-external { display: flex; }')
		writeProjectFile('components/child.json', JSON.stringify({ component: true }))
		writeProjectFile('components/child.wxss', '.child-internal { display: inline-flex; }')

		storeInfo(tempDir)
		await compileSS(getPages().mainPages, null, { completedTasks: 0 })

		const outputCss = fs.readFileSync(path.join(outputDir, 'main/pages_home_index.css'), 'utf-8')
		const childIndex = outputCss.indexOf('.child-internal')
		const parentIndex = outputCss.indexOf('.parent-external')
		const pageIndex = outputCss.indexOf('.page-style')

		expect(childIndex).toBeGreaterThanOrEqual(0)
		expect(parentIndex).toBeGreaterThan(pageIndex)
		expect(childIndex).toBeGreaterThan(parentIndex)
		expect(outputCss).toContain('data-dd-external-class-scope')
	})

	it('compiles a deep acyclic component dependency chain without truncation', async () => {
		const depth = 22
		prepareBaseProject({
			usingComponents: { 'comp-0': '/components/c0' },
		})

		for (let i = 0; i < depth; i++) {
			const usingComponents = i < depth - 1 ? { [`comp-${i + 1}`]: `/components/c${i + 1}` } : {}
			writeProjectFile(`components/c${i}.json`, JSON.stringify({
				component: true,
				usingComponents,
			}))
			writeProjectFile(`components/c${i}.wxss`, `.c${i} { width: ${i + 1}px; }`)
		}

		const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

		storeInfo(tempDir)
		await compileSS(getPages().mainPages, null, { completedTasks: 0 })

		const outputCss = fs.readFileSync(path.join(outputDir, 'main/pages_home_index.css'), 'utf-8')
		expect(outputCss).not.toContain('undefined')
		expect(outputCss).toContain('.c0')
		expect(outputCss).toContain(`.c${depth - 1}`)
		expect(warnSpy).not.toHaveBeenCalled()
	})

	it('isolates cache by module id for same imported style path', async () => {
		prepareBaseProject({
			usingComponents: {
				'comp-a': '/components/a',
				'comp-b': '/components/b',
			},
		})

		writeProjectFile('components/shared.wxss', '.shared { color: green; }')
		writeProjectFile('components/a.json', JSON.stringify({ component: true }))
		writeProjectFile('components/a.wxss', '@import "./shared.wxss";')
		writeProjectFile('components/b.json', JSON.stringify({ component: true }))
		writeProjectFile('components/b.wxss', '@import "./shared.wxss";')

		storeInfo(tempDir)
		await compileSS(getPages().mainPages, null, { completedTasks: 0 })

		const compA = getComponent('/components/a')
		const compB = getComponent('/components/b')
		const outputCss = fs.readFileSync(path.join(outputDir, 'main/pages_home_index.css'), 'utf-8')

		expect(compA.id).toBeTruthy()
		expect(compB.id).toBeTruthy()
		expect(compA.id).not.toBe(compB.id)
		expect(outputCss).toContain(`data-v-${compA.id}`)
		expect(outputCss).toContain(`data-v-${compB.id}`)
	})

	it('aligns isolated, apply-shared, shared, and legacy addGlobalClass styles', async () => {
		prepareBaseProject({
			usingComponents: {
				isolated: '/components/isolated',
				'applied-json': '/components/applied-json',
				'shared-script': '/components/shared-script',
				'legacy-script': '/components/legacy-script',
			},
		})
		writeProjectFile('pages/home/index.wxss', 'view .page-target { color: black; }')

		writeProjectFile('components/isolated.json', JSON.stringify({ component: true }))
		writeProjectFile('components/isolated.wxss', '.isolated-style { color: red; }')
		writeProjectFile('components/applied-json.json', JSON.stringify({
			component: true,
			styleIsolation: 'apply-shared',
		}))
		writeProjectFile('components/applied-json.wxss', '.applied-style { color: blue; }')
		writeProjectFile('components/shared-script.json', JSON.stringify({ component: true }))
		writeProjectFile('components/shared-script.js', "Component({ options: { styleIsolation: 'shared' } })")
		writeProjectFile('components/shared-script.wxss', ':host { display: block; } .shared-style { color: green; }')
		writeProjectFile('components/legacy-script.json', JSON.stringify({ component: true }))
		writeProjectFile('components/legacy-script.js', 'Component({ options: { addGlobalClass: true } })')
		writeProjectFile('components/legacy-script.wxss', '.legacy-style { color: purple; }')

		storeInfo(tempDir)
		const pages = getPages()
		await compileSS(pages.mainPages, null, { completedTasks: 0 })

		const page = pages.mainPages[0]
		const isolated = getComponent('/components/isolated')
		const applied = getComponent('/components/applied-json')
		const shared = getComponent('/components/shared-script')
		const legacy = getComponent('/components/legacy-script')
		const outputCss = fs.readFileSync(path.join(outputDir, 'main/pages_home_index.css'), 'utf-8')

		expect(isolated.styleIsolation).toBe('isolated')
		expect(applied.styleIsolation).toBe('apply-shared')
		expect(shared.styleIsolation).toBe('shared')
		expect(legacy.styleIsolation).toBe('apply-shared')
		expect(page.sharedStyleScopeIds).toEqual([shared.id])
		expect(outputCss).toContain(`:where(.dd-view):is(*,view) .page-target[data-v-${page.id}]`)
		expect(outputCss).toContain(`.isolated-style[data-v-${isolated.id}]`)
		expect(outputCss).toContain(`.applied-style[data-v-${applied.id}]`)
		expect(outputCss).toContain(`.shared-style[data-v-${shared.id}]`)
		expect(outputCss).toContain(`[data-dd-style-host~=${shared.id}][data-v-${shared.id}]`)
		expect(outputCss).toContain(`.legacy-style[data-v-${legacy.id}]`)
	})

	it('emits deterministic style metadata and keeps JSON precedence across nested shared components', async () => {
		prepareBaseProject({
			usingComponents: {
				conflict: '/components/conflict',
				nested: '/components/nested',
				'shared-ts': '/components/shared-ts',
				invalid: '/components/invalid',
			},
		})

		writeProjectFile('components/conflict.json', JSON.stringify({
			component: true,
			styleIsolation: 'apply-shared',
		}))
		writeProjectFile('components/conflict.js', "Component({ options: { styleIsolation: 'shared' } })")
		writeProjectFile('components/conflict.wxml', '<view>conflict</view>')

		writeProjectFile('components/shared-ts.json', JSON.stringify({ component: true }))
		writeProjectFile('components/shared-ts.ts', "Component({ options: { styleIsolation: 'shared' } })")
		writeProjectFile('components/shared-ts.wxml', '<view>shared</view>')

		writeProjectFile('components/nested.json', JSON.stringify({
			component: true,
			usingComponents: {
				shared: '/components/shared-ts',
			},
		}))
		writeProjectFile('components/nested.wxml', '<shared />')

		writeProjectFile('components/invalid.json', JSON.stringify({
			component: true,
			styleIsolation: 'unsupported-mode',
		}))
		writeProjectFile('components/invalid.wxml', '<view>invalid</view>')

		storeInfo(tempDir)
		const pages = getPages()
		const page = pages.mainPages[0]
		const conflict = getComponent('/components/conflict')
		const shared = getComponent('/components/shared-ts')
		const invalid = getComponent('/components/invalid')

		expect(conflict.styleIsolation).toBe('apply-shared')
		expect(shared.styleIsolation).toBe('shared')
		expect(invalid.styleIsolation).toBe('isolated')
		expect(page.appStyleScopeId).toBe(getAppStyleScopeId())
		// The same shared component is reachable both directly and through nested.
		expect(page.sharedStyleScopeIds).toEqual([shared.id])

		await compileML(pages.mainPages, null, { completedTasks: 0 })
		const output = fs.readFileSync(path.join(outputDir, 'main/pages_home_index.js'), 'utf-8')
		expect(output).toMatch(new RegExp(`path:\\s*["']pages/home/index["'][\\s\\S]{0,240}appStyleScopeId:\\s*["']${page.appStyleScopeId}["']`))
		expect(output).toMatch(new RegExp(`sharedStyleScopeIds:\\s*\\[["']${shared.id}["']\\]`))
		expect(output).toMatch(/path:\s*["']\/components\/conflict["'][\s\S]{0,240}styleIsolation:\s*["']apply-shared["']/)
		expect(output).toMatch(/path:\s*["']\/components\/shared-ts["'][\s\S]{0,240}styleIsolation:\s*["']shared["']/)
		expect(output).toMatch(/path:\s*["']\/components\/invalid["'][\s\S]{0,240}styleIsolation:\s*["']isolated["']/)
	})

	it('scopes app styles so isolated components do not receive them implicitly', async () => {
		prepareBaseProject()
		writeProjectFile('app.wxss', [
			'page { position: fixed; overflow: hidden; background: linear-gradient(#fff, #eee); }',
			'page .global-target { color: red; }',
		].join('\n'))

		storeInfo(tempDir)
		const appStyleScopeId = getAppStyleScopeId()
		await compileSS([{ path: 'app', id: appStyleScopeId }], null, { completedTasks: 0 })

		const outputCss = fs.readFileSync(path.join(outputDir, 'main/app.css'), 'utf-8')
		expect(outputCss).toContain(`:where(.dd-page[data-v-${appStyleScopeId}]):is(*,page)`)
		expect(outputCss).toContain('position:fixed')
		expect(outputCss).toContain('overflow:hidden')
		expect(outputCss).toContain('linear-gradient')
		expect(outputCss).toContain(`:where(.dd-page):is(*,page) .global-target[data-v-${appStyleScopeId}]`)
	})
})
