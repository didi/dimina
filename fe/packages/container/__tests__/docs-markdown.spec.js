import { describe, expect, it } from 'vitest'
import { ALL_DOCS, getDocBySlug, resolveDocHref, resolveDocImage } from '../src/docsRegistry.js'
import { renderMarkdown } from '../src/markdownRenderer.js'

describe('docs registry and markdown renderer', () => {
	it('resolves relative markdown links to internal doc sub-pages and keeps external links intact', () => {
		expect(resolveDocHref('./API-Reference.md#wxrequest', 'docs/README.md')).toEqual({
			type: 'doc',
			slug: 'api-reference',
			hash: '#wxrequest',
			url: './docs.html?doc=api-reference#wxrequest',
		})

		expect(resolveDocHref('../android/README.md', 'docs/README.md')).toEqual({
			type: 'doc',
			slug: 'android',
			hash: '',
			url: './docs.html?doc=android',
		})

		expect(resolveDocHref('../fe/packages/container-sdk/README.md', 'docs/README.md')).toEqual({
			type: 'doc',
			slug: 'web-sdk',
			hash: '',
			url: './docs.html?doc=web-sdk',
		})

		expect(resolveDocHref('../CONTRIBUTING.md', 'docs/README.md')).toEqual({
			type: 'external',
			url: 'https://github.com/didi/dimina/blob/HEAD/CONTRIBUTING.md',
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

		expect(resolveDocImage('../static/android.jpg', 'docs/README.md')).toBe(
			'https://raw.githubusercontent.com/didi/dimina/HEAD/static/android.jpg',
		)
	})

	it('renders headings, TOC, tables, highlighted code blocks, and escapes raw HTML safely', () => {
		const md = [
			'# 标题 <script>alert(1)</script>',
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
		expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
		expect(html).toContain('data-doc-slug="api-reference"')
		expect(html).toContain('<div class="docs-table-wrap"><table>')
		expect(html).toContain('class="docs-code__copy"')
		expect(html).toContain('class="token keyword"')
		expect(toc).toEqual([{ level: 2, text: '快速开始', id: '快速开始' }])
	})

	it('falls back to overview for unknown doc slugs and registers every core platform doc', () => {
		expect(getDocBySlug('non-existent').slug).toBe('overview')
		const slugs = new Set(ALL_DOCS.map(doc => doc.slug))
		for (const required of ['overview', 'integration', 'api-reference', 'architecture', 'web-sdk', 'android', 'ios', 'harmony', 'desktop', 'changelog']) {
			expect(slugs.has(required)).toBe(true)
		}
	})
})
