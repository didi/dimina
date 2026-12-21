import fs from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('device stage markup', () => {
	it('renders the Wi-Fi status icon with theme-aware concentric filled bands', () => {
		const markup = fs.readFileSync(resolve(process.cwd(), 'src/pages/device/device.html'), 'utf8')
		const deviceStyles = fs.readFileSync(resolve(process.cwd(), 'src/pages/device/device.scss'), 'utf8')
		const wifiMarkup = markup.match(/<svg class="status-bar__wifi"[^>]*>[\s\S]*?<\/svg>/)?.[0]

		expect(wifiMarkup).toBeDefined()
		expect(wifiMarkup).toContain('viewBox="0 0 18 14"')
		expect(wifiMarkup).toContain('fill="currentColor"')
		expect(wifiMarkup).toContain('aria-hidden="true"')
		expect(wifiMarkup?.match(/<path\s+d="[^"]+"\s*\/>/g)).toHaveLength(3)
		expect(wifiMarkup).not.toContain('<circle')
		expect(wifiMarkup).not.toContain('fill-rule=')
		expect(deviceStyles).toMatch(/\.status-bar__wifi\s*{[^}]*width:\s*18px;[^}]*height:\s*14px;/s)
		expect(deviceStyles).not.toMatch(/\.status-bar__wifi\s*{\s*fill:\s*#(?:fff|000);\s*stroke:\s*#(?:fff|000);/s)
	})

	it('keeps the solid hairline showcase layout, simulator shell, docs links, and theme tokens', () => {
		const markup = fs.readFileSync(resolve(process.cwd(), 'src/pages/device/device.html'), 'utf8')
		const stageStyles = fs.readFileSync(resolve(process.cwd(), 'src/pages/device/device-stage.scss'), 'utf8')
		const deviceStyles = fs.readFileSync(resolve(process.cwd(), 'src/pages/device/device.scss'), 'utf8')
		const tokens = fs.readFileSync(resolve(process.cwd(), 'tokens.css'), 'utf8')

		expect(markup).toContain('device-stage__nav')
		expect(markup).toContain('device-stage__statement')
		expect(markup).toContain('<h1 id="stage-headline">一份小程序，<br>运行于<span>五个平台</span></h1>')
		expect(markup).toContain('aria-label="小程序实时预览"')
		expect(markup).toContain('class="device-stage__device"')
		expect(markup).toContain('href="./docs.html"')
		expect(markup).toContain('href="./docs.html?doc=architecture"')
		expect(markup).toContain('href="./docs.html?doc=integration"')
		expect(markup).toContain('href="./docs.html?doc=api-reference"')
		expect(markup).toContain('href="./docs.html?doc=changelog"')
		expect(markup).toMatch(/doc=web-sdk[\s\S]*doc=android[\s\S]*doc=ios[\s\S]*doc=harmony[\s\S]*doc=desktop/)
		expect(markup).toContain('data-theme-toggle')
		expect(markup).not.toContain('device-stage__orbit')
		expect(markup).not.toContain('device-stage__preview-status')
		expect(stageStyles).not.toContain('radial-gradient')
		expect(stageStyles).not.toContain('backdrop-filter')
		expect(stageStyles).toMatch(/html,\s*body\s*{\s*overflow-x:\s*clip;/)
		expect(stageStyles).toMatch(/\.device-stage\s*{[^}]*font-family:\s*var\(--font-body\);/s)
		expect(tokens).toContain('color-scheme: light;')
		expect(tokens).toContain(':root[data-theme="dark"]')
		expect(tokens).toContain('--color-accent: oklch(52% 0.185 252);')
		expect(tokens).toContain('--color-accent: oklch(70% 0.155 248);')
		expect(deviceStyles).not.toContain('device-stage__statement')
		expect(deviceStyles).toContain('font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", system-ui, sans-serif;')
	})
})
