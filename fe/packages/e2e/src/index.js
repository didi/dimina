import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { chromium } from 'playwright'
import { build, preview } from 'vite'
import { onVConsoleBuildWarning } from '../../../scripts/vconsole-build-warning.mjs'

const hostRoot = fileURLToPath(new URL('../host/', import.meta.url))
const activeFrame = [
	'.dimina-native-view:not(.dimina-native-view--slide-out)',
	':not(.dimina-native-view--before-enter):not(.dimina-native-view--enter-anima)',
	' > .dimina-native-webview .dimina-native-webview__window:visible',
].join('')

async function compileProject(projectRoot, outputDir) {
	// DMCC supports a staging-directory environment override. Keep it inside this test's temp directory.
	const worker = new Worker(new URL('./compile.js', import.meta.url), {
		env: { ...process.env, TARGET_PATH: outputDir },
		execArgv: [],
		workerData: { projectRoot, outputDir },
	})
	try {
		return await new Promise((resolve, reject) => {
			worker.once('message', resolve)
			worker.once('error', reject)
			worker.once('exit', code => reject(new Error(`DMCC worker exited without a result (${code})`)))
		})
	}
	finally {
		await worker.terminate()
	}
}

/** Compile and open a mini program in an isolated browser for the duration of a test. */
export async function withMiniProgram({
	projectRoot,
	pagePath,
	preparePage,
	browserLaunchOptions,
	contextOptions,
	timeout = 20_000,
}, run) {
	const workDir = await mkdtemp(join(tmpdir(), 'dimina-e2e-'))
	const publicDir = join(workDir, 'public')
	const compiledDir = join(workDir, 'compiled')
	const outDir = join(workDir, 'host')
	const errors = []
	let result
	let server
	let browser
	try {
		const { appId, path: entryPath } = await compileProject(resolve(projectRoot), compiledDir)
		if (typeof appId !== 'string' || !/^[\w.-]+$/.test(appId) || appId === '.' || appId === '..') {
			throw new Error('project.config.json must provide a valid appid for Web E2E')
		}
		await mkdir(publicDir)
		await rename(compiledDir, join(publicDir, appId))
		const viteConfig = { root: hostRoot, configFile: false, appType: 'mpa', logLevel: 'warn' }
		await build({
			...viteConfig,
			publicDir,
			build: {
				outDir,
				minify: false,
				emptyOutDir: false,
				rollupOptions: {
					input: [join(hostRoot, 'index.html'), join(hostRoot, 'pageFrame.html')],
					onwarn: onVConsoleBuildWarning,
				},
			},
		})
		server = await preview({
			...viteConfig,
			build: { outDir },
			preview: { host: '127.0.0.1', port: 0 },
		})
		browser = await chromium.launch({ headless: true, ...browserLaunchOptions })
		const context = await browser.newContext({ viewport: { width: 390, height: 844 }, ...contextOptions })
		const page = await context.newPage()
		page.setDefaultTimeout(timeout)
		page.on('pageerror', error => errors.push(error))
		await preparePage?.(page)

		const url = new URL(server.resolvedUrls.local[0])
		url.searchParams.set('appId', appId)
		url.searchParams.set('path', pagePath ?? entryPath)
		await page.goto(url.href)
		const startup = page.locator('#mount[data-startup]')
		if (await startup.getAttribute('data-startup') === 'failed') {
			throw new Error(await startup.getAttribute('data-error'))
		}

		const currentPage = () => page.frameLocator(activeFrame).last()
		result = await run({ page, currentPage })
	}
	catch (error) {
		errors.unshift(error)
	}
	finally {
		await browser?.close().catch(error => errors.push(error))
		await server?.close().catch(error => errors.push(error))
		await rm(workDir, { recursive: true, force: true }).catch(error => errors.push(error))
	}
	if (errors.length === 1) throw errors[0]
	if (errors.length > 1) throw new AggregateError(errors, 'Mini program browser test failed')
	return result
}
