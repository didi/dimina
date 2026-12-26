import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { build, preview } from 'vite'

const root = fileURLToPath(new URL('../../container/', import.meta.url))
const markdown = [
	'flowchart LR\n A["<strong>源码</strong>"] --> B["DMCC"]',
	'not-a-diagram',
	'sequenceDiagram\n 框架->>容器: 发送消息',
].map(source => ['```mermaid', source, '```'].join('\n')).join('\n\n')

test('docs mount Mermaid HTML labels, isolate invalid diagrams and redraw on theme changes', async (t) => {
	const outDir = await mkdtemp(join(tmpdir(), 'dimina-docs-'))
	t.after(() => rm(outDir, { recursive: true, force: true }))
	await build({
		root, base: '/', logLevel: 'error',
		plugins: [{
			name: 'docs-diagram-fixture',
			transform(_, id) {
				if (id.endsWith('/docs/README.md?raw')) return `export default ${JSON.stringify(markdown)}`
			},
		}],
		build: { outDir, rollupOptions: { input: join(root, 'docs.html') } },
	})
	const server = await preview({ root, configFile: false, build: { outDir }, preview: { host: '127.0.0.1', port: 0 } })
	t.after(() => server.close())
	const browser = await chromium.launch({ headless: true, executablePath: process.env.DIMINA_CHROME_PATH })
	t.after(() => browser.close())
	const page = await browser.newPage()
	const errors = []
	page.on('pageerror', error => errors.push(error))
	await page.route('https://fonts.googleapis.com/**', route => route.abort())
	await page.goto(new URL('docs.html', server.resolvedUrls.local[0]).href)
	const diagrams = page.locator('.docs-mermaid')
	const flow = diagrams.nth(0).locator('svg')
	await flow.waitFor()
	assert.equal(await flow.locator('foreignObject strong').count(), 1)
	assert.equal(await flow.locator('foreignObject strong').textContent(), '源码')
	await diagrams.nth(2).locator('svg').waitFor()
	assert.match(await diagrams.nth(2).textContent(), /发送消息/)
	assert.equal(await diagrams.nth(1).getAttribute('data-state'), 'error')
	assert.equal(await diagrams.nth(1).locator('code').textContent(), 'not-a-diagram')

	const firstRender = await flow.elementHandle()
	await page.locator('[data-theme-toggle]').click()
	await firstRender.waitForElementState('hidden')
	assert.equal(await flow.locator('foreignObject strong').textContent(), '源码')
	assert.match(await flow.getAttribute('style'), /#13161b/i)
	assert.deepEqual(errors, [])
})
