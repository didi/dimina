import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { Listr, PRESET_TIMER } from 'listr2'
import { formatCompileProgress } from './common/compile-progress.js'
import { createCompatibilityReport } from './common/compatibility.js'
import { DependencyGraph } from './common/dependency-graph.js'
import { createDist, publishToDist } from './common/publish.js'
import { artCode, resetAssetCache } from './common/utils.js'
import { workerPool } from './common/worker-pool.js'
import { NpmBuilder } from './common/npm-builder.js'
import { compileConfig } from './core/index.js'
import { getAppConfigInfo, getAppId, getAppName, getAppStyleScopeId, getPages, getTargetPath, getWorkPath, isMiniGame, runWithCompilerContext, storeInfo } from './env.js'

let isPrinted = false
const previousCompatibilityWarnings = new Map()
// 按阶段耗时降序排列，即使在 2-worker 环境下也优先并发执行最重的 view 与 style。
const COMPILE_STAGE_ORDER = ['view', 'style', 'logic']
const MAX_WARNING_PROJECTS = 32
const COMPILER_DIR = path.dirname(fileURLToPath(import.meta.url))

function getCompilerWorkerPath(script) {
	return path.join(COMPILER_DIR, `core/${script}-compiler.js`)
}

function prewarmCompileWorkers(workPath, enabledStages) {
	if (!workPath || !fs.existsSync(workPath)) {
		return
	}
	const looksLikeMiniGame = !fs.existsSync(path.join(workPath, 'app.json'))
		&& fs.existsSync(path.join(workPath, 'game.json'))
	const stagesToPrewarm = COMPILE_STAGE_ORDER
		.filter(stage => enabledStages.has(stage) && (!looksLikeMiniGame || stage === 'logic'))
		.map(getCompilerWorkerPath)
	workerPool.prewarm(stagesToPrewarm)
}

/**
 * 构建命令入口
 * @param {string} targetPath 编译产物目标路径
 * @param {string} workPath 编译工作目录
 * @param {boolean} useAppIdDir 产物根目录是否包含 appId
 * @param {object} [options] 构建选项
 * @param {boolean} [options.sourcemap] 是否生成 sourcemap
 * @param {boolean} [options.compatibilityReport] 是否在产物根目录写入完整的静态兼容报告
 * @param {{ template?: string[], style?: string[], viewScript?: string[] }} [options.fileTypes]
 *   自定义文件类型，在内置 wx/dd 类型基础上追加；template 为模板扩展名，style 为样式扩展名，
 *   viewScript 为视图脚本扩展名和内联标签名
 * @param {string[]} [options.affectedEntries] 仅重编这些页面的视图和样式；逻辑仍按包重建
 * @param {string} [options.seedPath] 增量构建前用于保留未受影响产物的已发布目录
 * @param {object} [options.dependencyGraph] 上一次构建的依赖图快照
 * @param {Array<'view'|'logic'|'style'>} [options.stages] 仅运行指定编译阶段
 * @param {boolean} [options.prepareConfig] 是否重新生成配置产物
 * @param {boolean} [options.prepareNpm] 是否重新复制 miniprogram_npm 产物
 */
export default function build(targetPath, workPath, useAppIdDir = true, options = {}) {
	return runWithCompilerContext(() => runBuild(targetPath, workPath, useAppIdDir, options))
}

async function runBuild(targetPath, workPath, useAppIdDir = true, options = {}) {
	const {
		sourcemap = false,
		compatibilityReport = false,
		fileTypes,
		affectedEntries,
		seedPath,
		dependencyGraph,
		stages,
		prepareConfig = true,
		prepareNpm = true,
	} = options
	if (compatibilityReport && (affectedEntries !== undefined || seedPath !== undefined || stages !== undefined)) {
		throw new Error('Compatibility reports require a full build')
	}
	if (stages !== undefined
		&& (!Array.isArray(stages) || stages.some(stage => !COMPILE_STAGE_ORDER.includes(stage)))) {
		throw new TypeError(`Invalid compiler stages: ${JSON.stringify(stages)}`)
	}
	const enabledStages = new Set(stages === undefined
		? COMPILE_STAGE_ORDER
		: COMPILE_STAGE_ORDER.filter(stage => stages.includes(stage)))
	const shouldPrepareConfig = !seedPath || prepareConfig
	const shouldPrepareNpm = !seedPath || prepareNpm
	resetAssetCache()
	// 在主线程读取配置和复制 npm 包的同时预热编译 Worker，隐藏冷启动 ESM 加载耗时。
	prewarmCompileWorkers(workPath, enabledStages)
	if (!isPrinted) {
		artCode()
		isPrinted = true
	}
	const tasks = new Listr(
		[
			{
				title: '初始化项目',
				task: (_, task) =>
					task.newListr(
						[
							{
								title: '收集配置信息',
								task: (ctx) => {
									ctx.storeInfo = storeInfo(workPath, { fileTypes, dependencyGraph })
									ctx.dependencyGraph = new DependencyGraph(ctx.storeInfo.dependencyGraph)
									ctx.resourceIgnoredPaths = [
										getTargetPath(),
										targetPath,
										path.resolve(targetPath, useAppIdDir ? getAppId() : '.'),
										seedPath,
									].filter(directory => directory && path.resolve(directory) !== path.resolve(getWorkPath()))
								},
							},
							{
								title: '准备产物目录',
								task: () => {
									createDist(seedPath)
								},
							},
							...(shouldPrepareConfig ? [{
								title: '编译配置信息',
								task: (ctx) => {
									ctx.storeInfo.imageAssets = compileConfig(ctx.dependencyGraph, { ignoredPaths: ctx.resourceIgnoredPaths })
								},
							}] : []),
						],
						{ concurrent: false },
					),
			},
			{
				title: `编译项目 · ${path.basename(path.resolve(workPath))}`,
				task: (ctx, task) => {
					const allPages = getPages()
					const miniGame = isMiniGame()
					ctx.allPages = allPages
					ctx.pages = filterPagesByEntries(allPages, affectedEntries)
					ctx.compatibilityWarnings = new Set()
					const compileTasks = []

					if (shouldPrepareNpm) {
						compileTasks.push({
							title: '构建 npm 包',
							task: async (ctx) => {
								const npmBuilder = new NpmBuilder(getWorkPath(), getTargetPath(), ctx.dependencyGraph, {
									ignoredPaths: ctx.resourceIgnoredPaths,
									owner: miniGame ? getAppConfigInfo().entryPagePath : 'app',
								})
								await npmBuilder.buildNpmPackages()
							},
						})
					}

					if (enabledStages.has('view') && !miniGame) {
						compileTasks.push({
							title: '编译视图',
							rendererOptions: { outputBar: true, persistentOutput: false },
							task: async (ctx, task) => {
								// ddml, wxml
								return runCompileInWorker('view', ctx, task, { sourcemap, compatibilityReport })
							},
						})
					}
					if (enabledStages.has('style') && !miniGame) {
						compileTasks.push({
							title: '编译样式',
							rendererOptions: { outputBar: true, persistentOutput: false },
							task: async (ctx, task) => {
								// ddss, wxss
								// 主包添加 app 样式
								const stylePages = {
									...ctx.pages,
									mainPages: [
										{ path: 'app', id: getAppStyleScopeId() },
										...ctx.pages.mainPages,
									],
								}
								return runCompileInWorker('style', ctx, task, { sourcemap, pages: stylePages })
							},
						})
					}
					if (enabledStages.has('logic')) {
						compileTasks.push({
							title: '编译逻辑',
							rendererOptions: { outputBar: true, persistentOutput: false },
							task: async (ctx, task) => {
								const sourcemapTargetPath = path.resolve(
									process.cwd(),
									targetPath,
									useAppIdDir ? getAppId() : '',
								)
								return runCompileInWorker('logic', ctx, task, {
									sourcemap,
									pages: ctx.allPages,
									sourcemapTargetPath,
									compatibilityReport,
								})
							},
						})
					}

					if (compileTasks.length > 0) {
						return task.newListr(compileTasks, { concurrent: true })
					}
				},
			},
			{
				title: '写入编译产物',
				task: (ctx) => {
					if (compatibilityReport) {
						const report = createCompatibilityReport(ctx.compatibilityWarnings, ctx.compatibilityReferences ?? [])
						fs.writeFileSync(path.join(getTargetPath(), 'dimina-compatibility-report.json'), JSON.stringify({ ...report, appId: getAppId() }, null, 2) + '\n')
					}
					publishToDist(targetPath, useAppIdDir)
				},
			},
		],
		{
			concurrent: false,
			rendererOptions: {
				collapseSubtasks: true,
				formatOutput: 'truncate',
				timer: PRESET_TIMER,
			},
			fallbackRendererOptions: { timer: PRESET_TIMER },
		},
	)

	const context = await tasks.run()
	printCompatibilityWarnings(workPath, context.compatibilityWarnings)
	return {
		appId: getAppId(),
		name: getAppName(),
		path: getAppConfigInfo().entryPagePath || context.allPages.mainPages[0].path,
		dependencyGraph: context.dependencyGraph.toJSON(),
	}
}

function filterPagesByEntries(pages, affectedEntries) {
	if (!Array.isArray(affectedEntries)) {
		return pages
	}
	const selected = new Set(affectedEntries)
	return {
		mainPages: pages.mainPages.filter(page => selected.has(page.path)),
		subPages: Object.fromEntries(
			Object.entries(pages.subPages)
				.map(([root, subPackage]) => [root, {
					...subPackage,
					info: subPackage.info.filter(page => selected.has(page.path)),
				}])
				.filter(([, subPackage]) => subPackage.info.length > 0),
		),
	}
}

function runCompileInWorker(script, ctx, task, options = {}) {
	const scriptPath = getCompilerWorkerPath(script)
	return workerPool.runTask(scriptPath, worker => new Promise((resolve, reject) => {
		const pages = options.pages || ctx.pages
		const totalTasks = Object.keys(pages.mainPages).length
			+ Object.values(pages.subPages).reduce((sum, item) => sum + item.info.length, 0)

		let isResolved = false
		let workerError = null

		const cleanupListeners = () => {
			worker.off('message', onMessage)
			worker.off('error', onError)
			worker.off('exit', onExit)
		}

		// 统一的错误处理函数，防止重复 reject
		const handleError = (error) => {
			if (isResolved) return
			isResolved = true
			cleanupListeners()
			reject(error)
		}

		const onMessage = (message) => {
			try {
				for (const warning of message.compatibilityWarnings || []) {
					ctx.compatibilityWarnings.add(warning)
				}

				if (process.stdout.isTTY && message.completedTasks !== undefined) {
					task.output = formatCompileProgress(message.completedTasks, totalTasks)
				}

				if (message.success) {
					if (isResolved) return
					if (message.compatibilityReferences) {
						ctx.compatibilityReferences = (ctx.compatibilityReferences ?? []).concat(message.compatibilityReferences)
					}
					if (process.stdout.isTTY && totalTasks > 0) {
						task.output = formatCompileProgress(totalTasks, totalTasks)
					}
					ctx.dependencyGraph.merge(message.dependencyGraph)
					isResolved = true
					cleanupListeners()
					resolve()
				}
				else if (message.error) {
					const error = new Error(message.error.message || message.error)
					if (message.error.name)
						error.name = message.error.name
					if (message.error.stack)
						error.stack = message.error.stack
					if (message.error.file)
						error.file = message.error.file
					if (message.error.line != null)
						error.line = message.error.line
					if (message.error.column != null)
						error.column = message.error.column
					if (message.error.stage)
						error.stage = message.error.stage
					handleError(error)
				}
			}
			catch (err) {
				handleError(new Error(`Error processing worker message: ${err.message}\n${err.stack}`))
			}
		}

		const onError = (err) => {
			workerError = err
			handleError(err)
		}

		const onExit = (code) => {
			if (code !== 0 && !isResolved) {
				const error = workerError || new Error(
					code === 1
						? 'Worker terminated due to reaching memory limit: JS heap out of memory'
						: `Worker stopped with exit code ${code}`
				)
				handleError(error)
			}
		}

		worker.on('message', onMessage)
		worker.on('error', onError)
		worker.on('exit', onExit)

		worker.postMessage({
			pages,
			storeInfo: ctx.storeInfo,
			sourcemap: !!options.sourcemap,
			sourcemapTargetPath: options.sourcemapTargetPath,
			compatibilityReport: options.compatibilityReport,
		})
	}))
}

function printCompatibilityWarnings(workPath, warnings = new Set()) {
	const projectPath = path.resolve(workPath)
	const hasPreviousResult = previousCompatibilityWarnings.has(projectPath)
	const previousWarnings = previousCompatibilityWarnings.get(projectPath) || new Set()
	const currentWarnings = new Set(warnings)
	const newWarnings = [...currentWarnings].filter(warning => !previousWarnings.has(warning))
	previousCompatibilityWarnings.delete(projectPath)
	previousCompatibilityWarnings.set(projectPath, currentWarnings)
	if (previousCompatibilityWarnings.size > MAX_WARNING_PROJECTS) {
		previousCompatibilityWarnings.delete(previousCompatibilityWarnings.keys().next().value)
	}

	if (newWarnings.length === 0) {
		return
	}

	const qualifier = hasPreviousResult ? ' new' : ''
	const suffix = newWarnings.length === 1 ? '' : 's'
	console.warn(`\n[compat] ${newWarnings.length}${qualifier} compatibility warning${suffix}`)
	for (const warning of newWarnings) {
		console.warn(`  - ${warning.replace(/^\[compat\]\s*/, '')}`)
	}
}
