import fs from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ALL_DOCS, getDocBySlug, resolveDocHref, resolveDocImage } from '../src/docsRegistry.js'
import { renderMarkdown } from '../src/markdownRenderer.js'

describe('docs registry and markdown renderer', () => {
	it('resolves relative markdown links to internal doc sub-pages and keeps external links intact', () => {
		expect(resolveDocHref('./API-Reference.md#wxrequest', 'docs/README.md')).toEqual({
			type: 'doc',
			slug: 'api-reference',
			title: '能力参考',
			hash: '#wxrequest',
			url: './docs.html?doc=api-reference#wxrequest',
		})

		expect(resolveDocHref('../android/README.md', 'docs/README.md')).toEqual({
			type: 'doc',
			slug: 'android',
			title: 'Android SDK',
			hash: '',
			url: './docs.html?doc=android',
		})

		expect(resolveDocHref('../fe/packages/container-sdk/README.md', 'docs/README.md')).toEqual({
			type: 'doc',
			slug: 'web-sdk',
			title: 'Web 容器 SDK',
			hash: '',
			url: './docs.html?doc=web-sdk',
		})

		expect(resolveDocHref('../CONTRIBUTING.md', 'docs/README.md')).toEqual({
			type: 'doc',
			slug: 'contributing',
			title: '贡献指南',
			hash: '',
			url: './docs.html?doc=contributing',
		})

		expect(resolveDocHref('https://didi.github.io/dimina/docs.html?doc=api-reference#wxrequest', 'docs/README.md')).toEqual({
			type: 'doc',
			slug: 'api-reference',
			title: '能力参考',
			hash: '#wxrequest',
			url: './docs.html?doc=api-reference#wxrequest',
		})

		expect(resolveDocHref('https://github.com/didi/dimina/blob/main/docs/Map-Integration.md', 'harmony/map_amap/README.md')).toEqual({
			type: 'doc',
			slug: 'map',
			title: '地图接入',
			hash: '',
			url: './docs.html?doc=map',
		})

		expect(resolveDocHref('../LICENSE', 'docs/README.md')).toEqual({
			type: 'external',
			url: 'https://github.com/didi/dimina/blob/HEAD/LICENSE',
		})

		expect(resolveDocHref('https://example.com', 'docs/README.md')).toEqual({
			type: 'external',
			url: 'https://example.com',
		})
	})

	it('resolves bundled architecture svg locally and remote images to github raw', () => {
		const localSvg = resolveDocImage('./Dimina-Architecture-Diagram.svg', 'docs/Architecture-Diagram.md')
		expect(localSvg).toBeTruthy()
		expect(localSvg).not.toContain('raw.githubusercontent.com')

		expect(resolveDocImage('../static/android.jpg', 'docs/README.md')).not.toContain('raw.githubusercontent.com')
		expect(resolveDocImage('./static/wechat.jpg', 'README.md')).not.toContain('raw.githubusercontent.com')
		expect(resolveDocImage('./static/donate.png', 'README.md')).not.toContain('raw.githubusercontent.com')
		expect(resolveDocImage('./static/unbundled-example.png', 'README.md')).toBe(
			'https://raw.githubusercontent.com/didi/dimina/HEAD/static/unbundled-example.png',
		)
	})

	it('renders README HTML details, QR figures, hero images, and screenshot tables safely', () => {
		const md = [
			'<p align="center">',
			'  <img src="./assets/hero.svg" width="100%" alt="Hero">',
			'</p>',
			'',
			'<details open>',
			'  <summary>来微信交流群聊聊</summary>',
			'  <p align="center">',
			'    <a href="./static/wechat.jpg"><img src="./static/wechat.jpg" alt="微信群" width="240"></a>',
			'  </p>',
			'</details>',
			'',
			'<p align="center">',
			'  <a href="./static/donate.png"><img src="./static/donate.png" alt="赞赏码" width="300"></a>',
			'</p>',
		].join('\n')

		const { html } = renderMarkdown(md, {
			currentRepoPath: 'README.md',
			resolveHref: resolveDocHref,
			resolveImage: resolveDocImage,
		})

		expect(html).toContain('alt="Hero"')
		expect(html).toContain('<details class="docs-details" open><summary>来微信交流群聊聊</summary>')
		expect(html).toContain('alt="微信群"')
		expect(html).toContain('max-width:min(100%, 240px)')
		expect(html).toContain('alt="赞赏码"')
		expect(html).toContain('max-width:min(100%, 300px)')
		expect(html).not.toContain('&lt;a href=')
	})

	it('renders headings, TOC, tables, highlighted code blocks, and escapes raw HTML safely', () => {
		const md = [
			'# 标题 <script>alert(1)</script>',
			'',
			'[![npm](https://img.shields.io/npm/v/@dimina/compiler)](https://www.npmjs.com/package/@dimina/compiler)',
			'',
			'## 快速开始',
			'',
			'查看 [能力参考](./API-Reference.md) 与 `wx.request`。',
			'',
			'| 平台 | 引擎 |',
			'| --- | --- |',
			'| Web | Web Worker |',
			'',
			'```js',
			'const app = "dimina"',
			'```',
		].join('\n')

		const { html, toc } = renderMarkdown(md, {
			currentRepoPath: 'docs/README.md',
			resolveHref: resolveDocHref,
			resolveImage: resolveDocImage,
		})

		expect(html).not.toContain('<script>')
		expect(html).not.toContain('>undefined<')
		expect(html).toContain('<img src="https://img.shields.io/npm/v/@dimina/compiler" alt="npm"')
		expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
		expect(html).toContain('data-doc-slug="api-reference"')
		expect(html).toContain('<div class="docs-table-wrap"><table>')
		expect(html).toContain('class="docs-code__copy"')
		expect(html).toContain('class="token keyword"')
		expect(html).toContain('class="docs-heading-anchor" href="#快速开始"')
		expect(toc).toEqual([{ level: 2, text: '快速开始', id: '快速开始' }])
	})

	it('emits dedicated mermaid figure containers for mermaid fenced blocks', () => {
		const md = [
			'```mermaid',
			'flowchart LR',
			'    A["源码"] --> B["DMCC"]',
			'```',
		].join('\n')

		const { html } = renderMarkdown(md, {
			currentRepoPath: 'docs/Architecture-Diagram.md',
			resolveHref: resolveDocHref,
			resolveImage: resolveDocImage,
		})

		expect(html).toContain('<figure class="docs-mermaid"')
		expect(html).toContain('data-mermaid-source="flowchart LR')
		expect(html).toContain('class="docs-mermaid__canvas"')
		expect(html).not.toContain('class="docs-code__copy"')
	})

	it('replaces raw relative .md path link labels with human-readable doc titles', () => {
		const md = [
			'查看 [`../../docs/Flutter-Integration.md`](https://didi.github.io/dimina/docs.html?doc=flutter) 与 [./API-Reference.md](./API-Reference.md) 以及 [能力参考指南](./API-Reference.md)。',
		].join('\n')

		const { html } = renderMarkdown(md, {
			currentRepoPath: 'docs/README.md',
			resolveHref: resolveDocHref,
			resolveImage: resolveDocImage,
		})

		expect(html).not.toContain('../../docs/Flutter-Integration.md')
		expect(html).not.toContain('./API-Reference.md')
		expect(html).toContain('>Flutter 宿主接入</a>')
		expect(html).toContain('>能力参考</a>')
		expect(html).toContain('>能力参考指南</a>')
	})

	it('falls back to overview for unknown doc slugs and registers every core platform doc', () => {
		expect(getDocBySlug('non-existent').slug).toBe('overview')
		const slugs = new Set(ALL_DOCS.map(doc => doc.slug))
		for (const required of ['overview', 'integration', 'api-reference', 'architecture', 'web-sdk', 'android', 'ios', 'harmony', 'desktop', 'changelog', 'contributing', 'fe-workspace', 'compiler']) {
			expect(slugs.has(required)).toBe(true)
		}
	})

	it('resolves every docs page link used across repository READMEs to a registered doc slug', () => {
		const repoRoot = resolve(process.cwd(), '../../..')
		const readmes = [
			'README.md',
			'README_EN.md',
			'docs/README.md',
			'android/README.md',
			'iOS/README.md',
			'harmony/dimina/README.md',
			'harmony/map_amap/README.md',
			'desktop/README.md',
			'desktop/sdk/README.md',
			'desktop/sdk/dotnet/README.md',
			'desktop/sdk/tauri/README.md',
			'fe/README.md',
			'fe/packages/compiler/README.md',
			'fe/packages/container-sdk/README.md',
			'examples/flutter/README.md',
			'native/wasm/README.md',
		]
		const docsUrlRe = /https:\/\/didi\.github\.io\/dimina\/docs\.html\?doc=([a-z0-9-]+)(?:#[^\s)"'>]*)?/gi
		let totalChecked = 0
		for (const relPath of readmes) {
			const content = fs.readFileSync(resolve(repoRoot, relPath), 'utf8')
			for (const match of content.matchAll(docsUrlRe)) {
				totalChecked++
				const resolved = resolveDocHref(match[0], relPath)
				expect(resolved.type, `${relPath} -> ${match[0]}`).toBe('doc')
				expect(resolved.slug, `${relPath} -> ${match[0]}`).toBe(match[1])
			}
		}
		expect(totalChecked).toBeGreaterThanOrEqual(100)
	})
})
