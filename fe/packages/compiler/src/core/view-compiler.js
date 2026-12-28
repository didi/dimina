import fs from 'node:fs'
import path from 'node:path'
import { isMainThread, parentPort } from 'node:worker_threads'
import { parseSync } from 'oxc-parser'
import { walk } from 'oxc-walker'
import MagicString from 'magic-string'
import { compileTemplate } from '@vue/compiler-sfc'
import * as cheerio from 'cheerio'
import { transform } from 'esbuild'
import * as htmlparser2 from 'htmlparser2'
import { checkTemplateDomCompatibility, collectCompatibilityReferences, getTemplateDirectiveName, resetCompatibilityDiagnostics, takeCompatibilityReferences, takeCompatibilityWarnings } from '../common/compatibility.js'
import { toMiniProgramModuleId } from '../common/path-utils.js'
import { collectAssets, getAbsolutePath, isCollectableImageAsset, resetAssetCache, resolveAssetSourcePath, tagWhiteList, uuid } from '../common/utils.js'
import { getAppConfigInfo, getAppId, getComponent, getContentByPath, getDependencyGraph, getPageConfigInfo, getTargetPath, getTemplateDirectivePrefixSet, getTemplateExts, getTemplateExtStripRegex, getViewScriptExts, getViewScriptExtStripRegex, getViewScriptTags, getViewScriptTagSet, getWorkPath, resetStoreInfo } from '../env.js'
import { extractDependencies, parseBindings } from '../common/expression-parser.js'
import { concatSourcemap, createLineSourcemap, mergeSourcemap, remapSourcemap } from './sourcemap.js'
import { createWxsRuntime, createWxsScopeTracker, decodeWxsString, transformWxs, WXS_RUNTIME_MODULE } from './wxs-runtime.js'

const tagWhiteListSet = new Set(tagWhiteList)
const EVENT_BINDING_ATTR_PATTERN = /^(?:capture-)?(?:mut-)?(?:bind|catch)(?::)?.+/
const SLOT_PROP_PATTERN = /^:?slot(?:=|$)/
const MAX_VIEW_MINIFY_CONCURRENCY = 16

/**
 * 移除视图脚本文件路径末尾的扩展名，支持 .wxs 和自定义扩展名
 */
function stripViewScriptExt(p) {
	return p.replace(getViewScriptExtStripRegex(), '')
}

/**
 * 解析 JavaScript 代码
 * @param {string} code
 * @param {string} filename
 * @param {'module'|'script'} sourceType
 * @returns {*} Oxc Program AST
 */
function parseJs(code, filename = 'view-compiler.js', sourceType = 'module') {
	return parseSync(filename, code, {
		sourceType,
		lang: 'js',
	}).program
}

/**
 * 如果顶层是单个表达式语句，则只返回表达式源码
 * @param {string} code
 * @param {*} ast - Oxc Program AST
 * @returns {string} Program code or the source of the single top-level expression.
 */
function getProgramCode(code, ast) {
	const statement = ast.body?.[0]
	if (ast.body?.length === 1 && statement?.type === 'ExpressionStatement') {
		return code.slice(statement.expression.start, statement.expression.end)
	}
	return code
}

function getSource(code, node) {
	return code.slice(node.start, node.end)
}

function applyCodeReplacements(source, replacements) {
	if (replacements.length === 0) {
		return source
	}

	const selected = []
	const byLargestRange = [...replacements].sort((a, b) => {
		const lengthDiff = (b.end - b.start) - (a.end - a.start)
		return lengthDiff || b.start - a.start
	})

	for (const replacement of byLargestRange) {
		const overlaps = selected.some(item =>
			replacement.start < item.end && item.start < replacement.end
		)
		if (!overlaps) {
			selected.push(replacement)
		}
	}

	const s = new MagicString(source)
	for (const replacement of selected.sort((a, b) => b.start - a.start)) {
		if (replacement.type === 'insert') {
			s.appendLeft(replacement.start, replacement.value)
		}
		else {
			s.overwrite(replacement.start, replacement.end, replacement.value)
		}
	}

	return s.toString()
}

/**
 * 处理模板表达式中的 this 引用，并为成员访问补充空值保护。
 * 例如: stickyProps.zIndex -> stickyProps?.zIndex
 * @param {string} expression
 * @returns {string} 添加了可选链操作符的表达式字符串
 */
// addOptionalChaining 是纯函数（输出只由表达式字符串决定），共享模板（如 Taro 的 base.wxml）
// 被每个页面各 import 一次时，同一批表达式会被重复解析/重写，用字符串 key 缓存结果去重。
const optionalChainingCache = new Map()
const TEMPLATE_CONTEXT_ALIAS = '__dimina_reserved_this'

function addOptionalChaining(expression) {
	if (!expression || typeof expression !== 'string') {
		return expression
	}

	// Expressions without '.' or '[' cannot contain any MemberExpression.
	if (!expression.includes('.') && !expression.includes('[')) {
		return expression
	}

	const cached = optionalChainingCache.get(expression)
	if (cached !== undefined) {
		return cached
	}

	try {
		const code = `(${expression})`
		const ast = parseJs(code)
		const replacements = []

		walk(ast, {
			enter(node) {
				if (node.type !== 'MemberExpression') return
				// Vue can mark this?.name and this['name'] as constant. Use an identifier
				// until Vue has generated update flags, leaving strings and property keys intact.
				if (node.object.type === 'ThisExpression') {
					replacements.push({ start: node.object.start, end: node.object.end, value: TEMPLATE_CONTEXT_ALIAS })
					return
				}
				if (node.optional) return

				if (node.computed) {
					const bracketIndex = code.lastIndexOf('[', node.property.start)
					if (bracketIndex >= 0) {
						replacements.push({
							type: 'insert',
							start: bracketIndex,
							end: bracketIndex,
							value: '?.',
						})
					}
				}
				else {
					const dotIndex = code.lastIndexOf('.', node.property.start)
					if (dotIndex >= 0) {
						replacements.push({
							type: 'insert',
							start: dotIndex,
							end: dotIndex,
							value: '?',
						})
					}
				}
			}
		})

		const result = applyCodeReplacements(code, replacements).slice(1, -1)
		optionalChainingCache.set(expression, result)
		return result
	} catch (error) {
		optionalChainingCache.set(expression, expression)
		return expression
	}
}

function parseSafeBraceExp(exp) {
	return addOptionalChaining(parseBraceExp(exp))
}

function transformTextInterpolation(text) {
	if (!text || typeof text !== 'string' || !isWrappedByBraces(text)) {
		return text
	}

	let output = ''
	let staticStart = 0
	let i = 0

	while (i < text.length) {
		if (text[i] === '{' && text[i + 1] === '{') {
			const closeIndex = findClosingMustache(text, i)
			if (closeIndex !== -1) {
				if (i > staticStart) {
					output += text.slice(staticStart, i)
				}
				output += `{{${addOptionalChaining(text.slice(i + 2, closeIndex).trim())}}}`
				i = closeIndex + 2
				staticStart = i
				continue
			}
		}
		i++
	}

	if (staticStart < text.length) {
		output += text.slice(staticStart)
	}

	return output
}

const TEMPLATE_SCOPE_PROP = 'dimina-template-scope'
const TEMPLATE_SCOPE_MODULE_PREFIX = 'template-scope:'

// 页面文件编译内容缓存
const compileResCache = new Map()

// 共享模板模块（如被多个页面 import 的同一份模板文件）的 render 编译结果缓存。
// codegen 固定为 mode:'function'（见 getTemplateCompilerOptions），@vue/compiler-core
// 只在 module 模式下把 scopeId 写进产物，因此 id/scoped 与页面无关、不入缓存 key；
// 模板所属文件的 WXS 决定注入的 require 声明与 _ctx 成员重写，必须入 key。
const templateRenderCache = new Map()

// wxs 模块注册表，用于记录确定的 wxs 模块
const wxsModuleRegistry = new Set()

// wxs 文件路径映射表，用于快速查找模块对应的文件路径
const wxsFilePathMap = new Map()

// 视图源码和路径查找缓存（单次构建内有效）
const viewContentCache = new Map()
const viewPathCache = new Map()
const warnedMissingImports = new Set()
const wxsDependencyCache = new Map()

let enableSourcemap = false

function clearViewCaches() {
	compileResCache.clear()
	templateRenderCache.clear()
	wxsModuleRegistry.clear()
	wxsFilePathMap.clear()
	optionalChainingCache.clear()
	viewContentCache.clear()
	viewPathCache.clear()
	warnedMissingImports.clear()
	wxsDependencyCache.clear()
}

function readViewContent(filePath) {
	if (viewContentCache.has(filePath)) {
		return viewContentCache.get(filePath)
	}
	const content = getContentByPath(filePath)
	viewContentCache.set(filePath, content)
	return content
}

if (!isMainThread) {
	parentPort.on('message', async ({ pages, storeInfo, sourcemap, compatibilityReport }) => {
		try {
			resetAssetCache(storeInfo.imageAssets)
			resetCompatibilityDiagnostics()
			clearViewCaches()
			if (compatibilityReport) collectCompatibilityReferences()
			resetStoreInfo(storeInfo)
			enableSourcemap = !!sourcemap
			initWxsFilePathMap(getWorkPath())

			const progress = {
				_completedTasks: 0,
				get completedTasks() {
					return this._completedTasks
				},
				set completedTasks(value) {
					this._completedTasks = value

					parentPort.postMessage({ completedTasks: this._completedTasks })
				},
			}

			await compileML(pages.mainPages, null, progress, { preserveCache: true })

			for (const [root, subPages] of Object.entries(pages.subPages)) {
				await compileML(subPages.info, root, progress, { preserveCache: true })
			}

			// Worker 任务完成后清理所有缓存，释放内存
			clearViewCaches()
			enableSourcemap = false

			parentPort.postMessage({
				success: true,
				compatibilityWarnings: takeCompatibilityWarnings(),
				compatibilityReferences: takeCompatibilityReferences(),
				dependencyGraph: getDependencyGraph().toJSON(),
			})
		}
		catch (error) {
			// 错误时也清理缓存
			clearViewCaches()
			enableSourcemap = false

			parentPort.postMessage({
				success: false,
				error: {
					message: error.message,
					stack: error.stack,
					name: error.name
				}
			})
		}
	})
}

async function minifyAndWriteViewPage(outputDir, filename, bundleSource, moduleRanges, progress) {
	let mergeRender = ''
	try {
		const { code: minifiedCode } = await transform(bundleSource, {
			minify: true,
			target: ['es2020'],
			platform: 'browser',
		})
		mergeRender = minifiedCode
	}
	catch (error) {
		const location = error.errors?.[0]?.location
		const sourceLines = bundleSource.split('\n')
		const sourceHint = location?.line
			? sourceLines
				.slice(Math.max(0, location.line - 3), location.line + 2)
				.map((line, index) => `${Math.max(1, location.line - 2) + index}: ${line.trim()}`)
				.join('\n')
			: ''
		const failedModule = moduleRanges.find(range =>
			location?.line >= range.startLine && location.line <= range.endLine)
		error.message = `视图模块 ${failedModule?.key || 'bundle'} 转换失败: ${error.message}${sourceHint ? `\n${sourceHint}` : ''}`
		throw error
	}
	if (fs.promises?.writeFile) {
		await fs.promises.writeFile(`${outputDir}/${filename}.js`, mergeRender)
	}
	else {
		fs.writeFileSync(`${outputDir}/${filename}.js`, mergeRender)
	}
	progress.completedTasks++
}

/**
 * 编译页面视图文件
 */
async function compileML(pages, root, progress, options = {}) {
	const workPath = getWorkPath()

	// Caches belong to one compilation call. Reuse them across its pages, but
	// never reuse WXML/WXS factories after sources change at the same workPath.
	if (!options.preserveCache) {
		clearViewCaches()
		initWxsFilePathMap(workPath)
	}

	const outputDir = root
		? `${getTargetPath()}/${root}`
		: `${getTargetPath()}/main`
	if (pages.length > 0 && !fs.existsSync(outputDir)) {
		fs.mkdirSync(outputDir, { recursive: true })
	}

	const inFlightWrites = new Set()
	const pendingPromises = []

	for (const page of pages) {
		const scriptRes = new Map()
		const sourceMapRes = new Map()
		buildCompileView(page, false, scriptRes, new Set(), sourceMapRes)
		const filename = `${page.path.replace(/\//g, '_')}`

		if (enableSourcemap) {
			const compileRes = [...scriptRes.entries()].map(([modulePath, code]) => ({
				path: modulePath,
				code,
				map: sourceMapRes.get(modulePath),
			}))
			const sourcemapFileName = `${filename}.js.map`
			const { bundleCode, sourcemap } = mergeSourcemap(compileRes, `${filename}.js`)
			fs.writeFileSync(`${outputDir}/${filename}.js`, `${bundleCode}//# sourceMappingURL=${sourcemapFileName}\n`)
			fs.writeFileSync(`${outputDir}/${sourcemapFileName}`, sourcemap)
			progress.completedTasks++
		}
		else {
			const moduleRanges = []
			const bundleParts = []
			let nextLine = 1
			for (const [key, value] of scriptRes.entries()) {
				const amdFormat = `modDefine('${key}', function(require, module, exports) {\n\t\t\t${value}\n\t\t\t});\n`
				let lineCount = 1
				for (let idx = amdFormat.indexOf('\n'); idx !== -1; idx = amdFormat.indexOf('\n', idx + 1)) {
					lineCount++
				}
				moduleRanges.push({ key, startLine: nextLine, endLine: nextLine + lineCount - 2 })
				bundleParts.push(amdFormat)
				nextLine += lineCount - 1
			}
			const bundleSource = bundleParts.join('')

			const taskPromise = minifyAndWriteViewPage(outputDir, filename, bundleSource, moduleRanges, progress)
			const trackedPromise = taskPromise.finally(() => {
				inFlightWrites.delete(trackedPromise)
			})
			trackedPromise.catch(() => {})
			pendingPromises.push(taskPromise)
			inFlightWrites.add(trackedPromise)
			if (inFlightWrites.size >= MAX_VIEW_MINIFY_CONCURRENCY) {
				await Promise.race(inFlightWrites).catch(() => {})
			}
		}

		// 单个页面编译完成后清理缓存，释放内存
		scriptRes.clear()
		sourceMapRes.clear()
	}

	if (pendingPromises.length > 0) {
		await Promise.all(pendingPromises)
	}
}

/**
 * 初始化 wxs 文件路径映射
 * @param {string} workPath - 工作路径
 */
function initWxsFilePathMap(workPath) {
	// 清空现有映射
	wxsFilePathMap.clear()

	// 扫描 miniprogram_npm 目录下的所有 wxs 文件
	const npmDir = path.join(workPath, 'miniprogram_npm')
	if (fs.existsSync(npmDir)) {
		scanWxsFiles(npmDir, workPath, getViewScriptExts())
	}
}

/**
 * 递归扫描目录下的所有 wxs 文件
 * @param {string} dir - 目录路径
 * @param {string} workPath - 工作路径
 */
function scanWxsFiles(dir, workPath, viewScriptExts = getViewScriptExts()) {
	try {
		const items = fs.readdirSync(dir, { withFileTypes: true })

		for (const item of items) {
			const fullPath = path.join(dir, item.name)

			if (item.isDirectory()) {
				// 递归扫描子目录
				scanWxsFiles(fullPath, workPath, viewScriptExts)
			} else if (item.isFile() && viewScriptExts.some(ext => item.name.endsWith(ext))) {
				// 处理 wxs 文件
				const relativePath = stripViewScriptExt(fullPath.replace(workPath, ''))
				const moduleName = relativePath.replace(/[\/\\@\-]/g, '_').replace(/^_/, '')

				// 建立模块名到文件路径的映射
				wxsFilePathMap.set(moduleName, fullPath)
			}
		}
	} catch (error) {
		// 忽略无法读取的目录
	}
}

/**
 * 注册 wxs 模块
 * @param {string} modulePath - 模块路径
 */
function registerWxsModule(modulePath) {
	wxsModuleRegistry.add(modulePath)
}

function getTemplateCompilerOptions(scopeId) {
	return {
		// https://template-explorer.vuejs.org/
		prefixIdentifiers: true,
		hoistStatic: false,
		cacheHandlers: true,
		scopeId,
		mode: 'function',
		inline: true,
		// transTag has already rewritten registered built-ins and custom
		// components to the reserved dd-* namespace. Every remaining unknown WXML
		// tag follows glass-easel's unused-native-node fallback instead of Vue's
		// component resolution.
		isCustomElement: tag => !tag.startsWith('dd-'),
	}
}

function compileRender(tpl, filename, moduleId, sourceInfo, localModules, templateScopes) {
	const scopeBindings = new Map()
	const scopeDeclarations = []
	let nextScopeBinding = 0
	const scopeId = `data-v-${moduleId}`
	const compilerOptions = getTemplateCompilerOptions(scopeId)
	if (templateScopes.size > 0) {
		compilerOptions.nodeTransforms = [(node, context) => {
			if (node.tag !== 'dd-template') return
			const expression = node.props.find(prop =>
				prop.name === 'bind' && prop.arg?.isStatic && prop.arg.content === TEMPLATE_SCOPE_PROP
			)?.exp
			const modulePath = expression?.content?.slice(1, -1)
			if (!templateScopes.has(modulePath) || expression.content !== `'${modulePath}'`) return

			if (!scopeBindings.has(modulePath)) scopeBindings.set(modulePath, [])
			const aliases = scopeBindings.get(modulePath)
			let alias = aliases.find(name => !context.identifiers[name])
			if (!alias) {
				do {
					alias = `__diminaTemplateScope${nextScopeBinding++}`
				} while (context.identifiers[alias])
				aliases.push(alias)
				scopeDeclarations.push(`const ${alias} = require(${JSON.stringify(modulePath)});\n`)
			}
			// Vue has processed the expression and entered the active v-for/v-slot scopes.
			// Keep the prop constant and let Vue map this reference during code generation.
			expression.content = alias
		}]
	}
	const compiled = compileTemplate({
		source: tpl,
		filename,
		id: scopeId,
		scoped: true,
		inMap: enableSourcemap && sourceInfo
			? createLineSourcemap(tpl, sourceInfo.path, sourceInfo.content, sourceInfo.startLine)
			: undefined,
		compilerOptions,
	})
	return {
		scopeDeclarations: scopeDeclarations.join(''),
		render: transformRender(compiled.code, localModules, filename, compiled.map),
	}
}

/**
 * 编译单个模板模块（<template name>）的 render 结果，并跨页面复用。
 * 转换后的模板及其 WXS 绑定一致时，可以复用渲染函数。
 * 各页面和组件仍在自己的 tplComponents 中注册该函数。
 * moduleId 不入 key：function 模式下 scopeId 不进入产物（见 templateRenderCache 处说明）。
 */
function compileTemplateModuleRender(tm, moduleId, scriptModule, templateScopes) {
	const localModules = getLocalWxsModules(scriptModule, tm.templatePath)
	const scriptSig = localModules.map(sm => `${sm.path}\u0000${sm.originalName ?? ''}`).join('\u0001')
	// sourceInfo.content 是 sourceInfo.path 对应文件的原文，在同一个 worker 任务内该文件
	// 不会被改写（与 compileResCache 直接按 module.path 做键的既有假设一致），path 已经
	// 唯一决定 content，不必把可能上百 KB 的原文本身也塞进 key（那样会随具名模板数线性放大）。
	const sourceSig = tm.sourceInfo
		? `${tm.sourceInfo.path}\u0000${tm.sourceInfo.startLine ?? ''}`
		: ''
	const cacheKey = `${tm.path}\u0002${sourceSig}\u0002${scriptSig}\u0002${tm.tpl}`
	const cached = templateRenderCache.get(cacheKey)
	if (cached) return cached
	const { scopeDeclarations, render } = compileRender(tm.tpl, tm.path, moduleId, tm.sourceInfo, localModules, templateScopes)
	const { code, sourcemap } = concatSourcemap([scopeDeclarations, 'module.exports = ', render, ';'], tm.path)
	const result = { path: `template-render:${uuid(cacheKey)}`, code, map: sourcemap }
	templateRenderCache.set(cacheKey, result)
	return result
}

/**
 * 检查是否为已注册的 wxs 模块
 * @param {string} modulePath - 模块路径
 * @returns {boolean} wxs 模块是否已注册
 */
function isRegisteredWxsModule(modulePath) {
	return wxsModuleRegistry.has(modulePath)
}

function buildCompileView(module, isComponent, scriptRes, activePaths, sourceMapRes) {
	const currentPath = module.path

	// Recursive component declarations are valid. Stop only the duplicate edge
	// on the current traversal path; the runtime keeps the recursive mapping.
	if (activePaths.has(currentPath)) {
		return
	}
	activePaths.add(currentPath)

	const current = compileModule(module, isComponent, scriptRes, sourceMapRes)
	const allScriptModules = [...(current?.scriptModule || [])]

	if (module.usingComponents || module.componentGenerics) {
		const graphDependencies = getDependencyGraph().getDirectDependencies(module.path, 'component')
		const fallbackDependencies = [
			...Object.values(module.usingComponents || {}),
			...Object.values(module.componentGenerics || {}).map(g => g?.default).filter(Boolean),
		]
		const componentDependencies = graphDependencies.length > 0
			? graphDependencies
			: fallbackDependencies
		for (const componentInfo of componentDependencies) {
			const componentModule = getComponent(componentInfo)
			if (!componentModule) {
				continue
			}
			// 检查自依赖：当前模块已经完成本轮编译，只跳过重复编译；
			// render runtime 仍会保留该递归组件映射。
			if (componentModule.path === module.path) {
				continue
			}
			// 递归编译组件，并收集其 wxs 模块
			const componentInstruction = buildCompileView(componentModule, true, scriptRes, activePaths, sourceMapRes)
			if (componentInstruction && componentInstruction.scriptModule) {
				// 将组件的 wxs 模块添加到当前模块的 wxs 模块列表中
				for (const sm of componentInstruction.scriptModule) {
					// 避免重复添加相同的模块
					if (!allScriptModules.find(existing => existing.path === sm.path)) {
						allScriptModules.push(sm)
					}
				}
			}
		}
	}

	// 子组件可能带来额外的 WXS 模块。复用已转换的 WXML 生成最终页面。
	if (!isComponent && current && allScriptModules.length > current.scriptModule.length) {
		const compiled = compileViewModule(module, false, current.template, allScriptModules)
		writeViewModule(module.path, compiled, allScriptModules, scriptRes, sourceMapRes)
	}

	activePaths.delete(currentPath)
	return { scriptModule: allScriptModules }
}

/**
 * 编译页面及自定义组件。缓存和依赖记录只在本次 compileML 中复用。
 */
function compileModule(module, isComponent, scriptRes, sourceMapRes) {
	let cached = compileResCache.get(module.path)
	if (!cached) {
		const template = toCompileTemplate(
			isComponent,
			module.path,
			module.usingComponents,
			module.componentPlaceholder,
			new Set(),
			module.virtualHost === true,
			module.componentGenerics || {},
		)
		// A file containing only imports or declarations still needs a render module.
		if (template.tpl === undefined) return null
		const compiled = compileViewModule(module, isComponent, template, template.scriptModule)
		cached = { template, compiled }
		compileResCache.set(module.path, cached)
	}
	const { template, compiled } = cached
	writeViewModule(module.path, compiled, template.scriptModule, scriptRes, sourceMapRes)

	const scriptModule = [...template.scriptModule]
	if (scriptModule.length > 0) {
		const localWxsMap = new Map(scriptModule.map(wxs => [wxs.path, wxs.code]))
		for (const wxs of collectAllWxsModules(localWxsMap, new Set(), scriptModule, scriptRes)) {
			if (!scriptModule.some(existing => existing.path === wxs.path)) scriptModule.push(wxs)
		}
	}
	return { template, scriptModule }
}

function writeViewModule(modulePath, compiled, scriptModule, scriptRes, sourceMapRes) {
	for (const dependency of [...scriptModule, ...compiled.dependencies]) {
		if (!scriptRes.has(dependency.path)) {
			scriptRes.set(dependency.path, dependency.code)
			if (enableSourcemap && dependency.map) sourceMapRes.set(dependency.path, dependency.map)
		}
	}
	scriptRes.set(modulePath, compiled.code)
	if (enableSourcemap) sourceMapRes.set(modulePath, compiled.map)
}

function compileViewModule(module, isComponent, template, scriptModule) {
	const { tpl, sourceInfo, templateModule, templateScopes } = template
	const pageConfig = {}
	if (!isComponent) {
		const globalWindow = getAppConfigInfo().window || {}
		const pageWindow = getPageConfigInfo()[module.path] || {}
		for (const key of ['enablePullDownRefresh', 'onReachBottomDistance', 'backgroundColor', 'backgroundTextStyle']) {
			const value = pageWindow[key] ?? globalWindow[key]
			if (value !== undefined) pageConfig[key] = value
		}
	}
	const { scopeDeclarations, render } = compileRender(tpl, module.path, module.id,
		sourceInfo, getLocalWxsModules(scriptModule, module.path), templateScopes)

	const dependencies = [...templateScopes.values()]

	// 通过 component 字段标记该页面 以 Component 形式进行渲染或着以 Page 形式进行渲染
	// https://developers.weixin.qq.com/miniprogram/dev/framework/app-service/page.html
	// https://developers.weixin.qq.com/miniprogram/dev/framework/custom-component/component.html
	const moduleChunks = [scopeDeclarations, `Module({
		path: '${module.path}',
		id: '${module.id}',
		appStyleScopeId: ${JSON.stringify(module.appStyleScopeId || null)},
		sharedStyleScopeIds: ${JSON.stringify(module.sharedStyleScopeIds || [])},
		styleIsolation: ${JSON.stringify(module.styleIsolation || 'isolated')},
		virtualHost: ${JSON.stringify(module.virtualHost === true)},
		render: `, render, `,
		usingComponents: ${JSON.stringify(module.usingComponents)},
		componentPlaceholder: ${JSON.stringify(module.componentPlaceholder || {})},
		componentGenerics: ${JSON.stringify(module.componentGenerics || {})},
		customTabBar: ${JSON.stringify(module.customTabBar || null)},
		pageConfig: ${JSON.stringify(pageConfig)},
		tplComponents: {`]
	for (const tm of templateModule) {
		const namedRender = compileTemplateModuleRender(tm, module.id, scriptModule, templateScopes)
		dependencies.push(namedRender)
		moduleChunks.push(`${JSON.stringify(tm.path)}:require(${JSON.stringify(namedRender.path)}),`)
	}
	moduleChunks.push('},\n\t\t});')
	// 加载默认实现但不将其注册成同名静态标签，保留 generic:* 的逐实例选择。
	for (const definition of Object.values(module.componentGenerics || {})) {
		if (definition?.default && getComponent(definition.default)) {
			moduleChunks.push(`require(${JSON.stringify(definition.default)});`)
		}
	}
	const { code, sourcemap } = concatSourcemap(moduleChunks, module.path)
	return { code, map: sourcemap, dependencies }
}

/**
 * 处理 WXS 的词法全局环境、类型成员、字符串转义和模块依赖
 * @param {string} wxsContent - wxs 代码内容
 * @param {string} wxsFilePath - wxs 文件路径（用于处理 require）
 * @param {Array} scriptModule - 脚本模块数组
 * @param {string} workPath - 工作路径
 * @param {string} filePath - 当前处理的文件路径
 * @returns {string} 处理后的 wxs 代码
 */
function processWxsContent(wxsContent, wxsFilePath, scriptModule, workPath, filePath, graphOwnerPath = filePath) {
	if (wxsFilePath && graphOwnerPath) {
		getDependencyGraph().addFile(graphOwnerPath, wxsFilePath, 'view')
	}
	let wxsAst
	try {
		wxsAst = parseJs(wxsContent, wxsFilePath || 'inline.wxs', 'script')
	} catch (error) {
		console.error(`[view] 解析 wxs 文件失败: ${wxsFilePath}`, error.message)
		return wxsContent // 返回原始内容
	}

	const replacements = []
	const wxsImporterPath = wxsFilePath || (filePath && workPath ? path.join(workPath, filePath) : null)

	// Resolve only the module loader supplied by the WXS host. Local bindings
	// named require are ordinary functions, just like shadowed getDate factories.
	const tracker = createWxsScopeTracker(wxsAst)
	walk(wxsAst, {
		scopeTracker: tracker,
		enter(node) {
			if (node.type !== 'CallExpression' || node.callee?.name !== 'require'
				|| tracker.isDeclared('require') || !wxsImporterPath || typeof node.arguments[0]?.value !== 'string') return
			const requirePath = decodeWxsString(getSource(wxsContent, node.arguments[0]))
			const resolvedWxsPath = path.resolve(path.dirname(wxsImporterPath), requirePath)
			const relativePath = stripViewScriptExt(resolvedWxsPath.replace(workPath, ''))
			const moduleName = relativePath.replace(/[\/\\@\-]/g, '_').replace(/^_/, '')
			processWxsDependency(resolvedWxsPath, moduleName, scriptModule, workPath, filePath, graphOwnerPath)
			replacements.push({ start: node.arguments[0].start, end: node.arguments[0].end, value: JSON.stringify(moduleName) })
		},
	})
	const resolved = applyCodeReplacements(wxsContent, replacements)
	const result = transformWxs(resolved, parseJs(resolved, wxsFilePath || 'inline.wxs', 'script'))
	if (result !== resolved && !scriptModule.some(item => item.path === WXS_RUNTIME_MODULE)) {
		registerWxsModule(WXS_RUNTIME_MODULE)
		scriptModule.push({ path: WXS_RUNTIME_MODULE, code: `module.exports=(${createWxsRuntime.toString()})();` })
	}
	return result
}

/**
 * 通过代码内容判断是否为 wxs 模块
 * @param {string} moduleCode - 模块代码
 * @param {string} modulePath - 模块路径（可选，用于路径判断）
 * @returns {boolean} 是否为 wxs 模块
 */
function isWxsModuleByContent(moduleCode, modulePath = '') {
	if (!moduleCode || typeof moduleCode !== 'string') {
		return false
	}

	if (modulePath && isRegisteredWxsModule(modulePath)) {
		return true
	}
	return false
}

// 递归处理 wxs 依赖
function processWxsDependency(wxsFilePath, moduleName, scriptModule, workPath, filePath, graphOwnerPath = filePath) {
	if (!fs.existsSync(wxsFilePath)) {
		console.warn(`[view] wxs 依赖文件不存在: ${wxsFilePath}`)
		return
	}

	// 检查是否已经处理过这个模块
	if (scriptModule.find(sm => sm.path === moduleName)) {
		return
	}

	const wxsContent = getContentByPath(wxsFilePath).trim()
	if (!wxsContent) {
		return
	}

	// 使用公共的处理函数
	const wxsCode = processWxsContent(wxsContent, wxsFilePath, scriptModule, workPath, filePath, graphOwnerPath)

	// 注册为 wxs 模块（因为这是 wxs 依赖，一定是 wxs 脚本）
	registerWxsModule(moduleName)

	scriptModule.push({
		path: moduleName,
		code: wxsCode,
	})
}

/**
 * 处理 include 节点的条件属性，并返回处理后的内容
 * @param {Object} $ - cheerio 实例
 * @param {Object} elem - include 元素
 * @param {string} includeContent - 要包含的内容
 * @returns {string} 处理后的 HTML 字符串
 */
function processIncludeConditionalAttrs($, elem, includeContent) {
	// 检查 include 元素是否有条件属性（:if, :elif, :else）
	const allAttrs = $(elem).attr()
	const conditionAttrs = {}
	let hasCondition = false

	// 遍历所有属性，查找以 :if, :elif, :else 结尾的属性
	for (const attrName in allAttrs) {
		if (['if', 'elif', 'else'].includes(getTemplateDirectiveName(attrName))) {
			conditionAttrs[attrName] = allAttrs[attrName]
			hasCondition = true
		}
	}

	if (hasCondition) {
		// 如果有条件属性，用 block 包裹内容并保留条件属性
		let blockAttrs = ''
		for (const attrName in conditionAttrs) {
			const attrValue = conditionAttrs[attrName]
			if (attrValue !== undefined && attrValue !== '') {
				blockAttrs += ` ${attrName}="${attrValue}"`
			} else {
				// 处理 :else 这种没有值的属性
				blockAttrs += ` ${attrName}`
			}
		}

		return `<block${blockAttrs}>${includeContent}</block>`
	} else {
		// 如果没有条件属性，直接返回内容（保持原有行为）
		return includeContent
	}
}

/**
 * 递归处理被引入文件中的组件 wxs 依赖
 * @param {Set<string>} componentTags 被引入文件中使用的组件标签
 * @param {*} includePath 被引入文件的路径
 * @param {*} scriptModule 用于收集 wxs 模块的数组
 * @param {*} components 当前可用的组件映射
 * @param {Set} processedPaths 已处理的路径集合，防止循环引用和栈溢出
 */
function processIncludedFileWxsDependencies(componentTags, includePath, scriptModule, components, processedPaths = new Set()) {
	// 如果当前路径已经处理过，直接返回避免循环引用
	if (processedPaths.has(includePath)) {
		return
	}

	// 将当前路径添加到已处理集合中
	processedPaths.add(includePath)

	// 对每个组件，直接处理其 wxs 依赖（避免递归调用 buildCompileView）
	for (const tagName of componentTags) {
		const componentPath = components[tagName]
		const componentModule = getComponent(componentPath)
		if (componentModule) {
			// 检查组件路径是否已经处理过，避免循环引用
			if (processedPaths.has(componentModule.path)) {
				continue
			}

			// 直接获取组件的模板和 wxs 依赖，避免递归调用
			const componentTemplate = toCompileTemplate(true, componentModule.path, componentModule.usingComponents, componentModule.componentPlaceholder, processedPaths)

			if (componentTemplate.scriptModule) {
				// 将组件的 wxs 模块添加到当前的 scriptModule 中
				for (const sm of componentTemplate.scriptModule) {
					// 避免重复添加相同的模块
					if (!scriptModule.find(existing => existing.path === sm.path)) {
						scriptModule.push(sm)
					}
				}
			}
		}
	}
}

function collectIncludedComponentTags($, components) {
	const componentTags = new Set()
	if (!components) {
		return componentTags
	}

	$('*').each((_, elem) => {
		if (components[elem.tagName]) {
			componentTags.add(elem.tagName)
		}
	})
	return componentTags
}

function collectDomStats(rootNode, viewScriptTagSet) {
	const stats = {
		namedTemplates: [],
		importIncludeNodes: [],
		hasNamedTemplate: false,
		hasWxs: false,
		hasImport: false,
		hasTemplateCall: false,
		hasImage: false,
		hasInclude: false,
	}
	const visit = (node) => {
		if (!node) return
		if (node.type === 'tag' || node.type === 'script' || node.type === 'style') {
			const name = node.name
			const attribs = node.attribs
			if (name === 'template') {
				if (attribs && Object.hasOwn(attribs, 'name')) {
					stats.hasNamedTemplate = true
					stats.namedTemplates.push(node)
				}
				if (attribs && Object.hasOwn(attribs, 'is')) {
					stats.hasTemplateCall = true
				}
			}
			else if (name === 'import') {
				stats.hasImport = true
				stats.importIncludeNodes.push(node)
			}
			else if (name === 'include') {
				stats.hasInclude = true
				stats.importIncludeNodes.push(node)
			}
			else if (name === 'image') {
				stats.hasImage = true
			}
			else if (viewScriptTagSet.has(name)) {
				stats.hasWxs = true
			}
		}
		const children = node.children
		if (children) {
			for (let i = 0; i < children.length; i++) {
				visit(children[i])
			}
		}
	}
	visit(rootNode)
	return stats
}

/**
 * 转换成底层框架模板
 * @param {*} isComponent
 * @param {*} path
 * @param {*} components
 * @param {*} componentPlaceholder
 * @param {Set} processedPaths 已处理的路径集合,防止循环引用和栈溢出
 */
function toCompileTemplate(isComponent, modulePath, components, componentPlaceholder, processedPaths = new Set(), virtualHost = false, componentGenerics = {}) {
	const workPath = getWorkPath()
	const fullPath = getViewPath(workPath, modulePath)
	if (!fullPath) return { tpl: undefined }
	const records = new Map()
	const parserOptions = {
		xmlMode: true, decodeEntities: false, _useHtmlParser2: true,
		lowerCaseTags: false, lowerCaseAttributeNames: false,
		withStartIndices: true, withEndIndices: true,
	}
	const knownComponents = componentGenerics && Object.keys(componentGenerics).length > 0
		? { ...(components || {}), ...componentGenerics }
		: components
	const templateExtStripRegex = getTemplateExtStripRegex()
	const viewScriptTagSet = getViewScriptTagSet()
	const viewScriptSelector = getViewScriptTags().join(',')
	const loadFile = (filePath, isImport = false) => {
		if (records.has(filePath)) return records.get(filePath)
		// Missing imports also need a fingerprint so restoring a symlink invalidates the cache.
		getDependencyGraph().addFile(modulePath, filePath, 'view')
		let content
		try {
			content = readViewContent(filePath)
		}
		catch (error) {
			// Only the import itself is optional. Errors in its dependencies must propagate.
			if (isImport && error.code === 'ENOENT') return null
			throw error
		}
		const diagnosticSource = toMiniProgramModuleId(filePath, workPath)
		const sourcePath = diagnosticSource.replace(templateExtStripRegex, '')
		const dom = cheerio.load(content, parserOptions)
		const rootNode = dom.root()[0]
		checkTemplateDomCompatibility(rootNode, content, diagnosticSource, knownComponents)
		const stats = collectDomStats(rootNode, viewScriptTagSet)
		const record = {
			filePath,
			sourcePath,
			content,
			diagnosticSource,
			dom,
			stats,
			edges: [],
			templates: new Map(),
			rootCount: dom.root().children().length,
		}
		// Register declarations before walking edges so import cycles retain local definitions.
		records.set(filePath, record)
		for (const node of stats.namedTemplates) {
			const name = node.attribs.name
			record.templates.set(name, `tpl-${name.replace(/[^A-Za-z0-9_-]/g, '-')}-${uuid(`${sourcePath}\u0000${name}`)}`)
		}
		for (const node of stats.importIncludeNodes) {
			const src = node.attribs?.src
			if (!src) continue
			const targetPath = resolveTemplateDependencyPath(workPath, sourcePath, src, modulePath)
			const target = loadFile(targetPath, node.tagName === 'import')
			if (target) {
				record.edges.push({ type: node.tagName, target })
			}
			else {
				// Shared templates are visited once per page. Report each source location once per build.
				const location = `${filePath}:${node.startIndex}`
				if (warnedMissingImports.has(location)) continue
				warnedMissingImports.add(location)
				const line = getSourceLine(record, node.startIndex)
				console.warn(`[view] ${diagnosticSource}:${line} 跳过 <import src="${src}">，文件不存在`)
			}
		}
		return record
	}
	const entry = loadFile(fullPath)
	const importedFiles = (record, active = new Set()) => {
		if (active.has(record.filePath)) return []
		active.add(record.filePath)
		const imports = record.edges.flatMap(edge => edge.type === 'import'
			? [edge.target]
			: importedFiles(edge.target, active))
		active.delete(record.filePath)
		return imports
	}
	const templateScopes = new Map()
	const registerTemplateScope = (record) => {
		if (record.scopeId) return record.scopeId
		const bindings = new Map()
		// Includes contribute their imports, but never re-export their named templates.
		// An import exposes only declarations in its target file, not that file's imports.
		for (const imported of importedFiles(record)) {
			for (const [name, id] of imported.templates) bindings.set(name, id)
		}
		for (const [name, id] of record.templates) bindings.set(name, id)
		// Each page bundle carries one copy of a scope shared by its template calls.
		const code = 'module.exports = {' + [...bindings].map(([name, id]) =>
			`[${JSON.stringify(name)}]:${JSON.stringify(id)}`).join(',') + '};'
		const id = `${TEMPLATE_SCOPE_MODULE_PREFIX}${uuid(code)}`
		record.scopeId = id
		templateScopes.set(id, { path: id, code })
		return id
	}

	const materialize = (record, sourceRoot = record.dom.root(), activeIncludes = new Set()) => {
		const dom = record.dom
		const stats = record.stats
		const root = sourceRoot.clone()
		if (stats.hasNamedTemplate) root.find('template[name]').remove()
		if (stats.hasWxs) root.find(viewScriptSelector).remove()
		if (stats.hasImport) root.find('import').remove()
		// Template names are lexical to the declaring WXML file, including calls in
		// included markup. WXS stays bound by the enclosing render function instead.
		if (stats.hasTemplateCall) {
			const calls = root.find('template[is]')
			if (calls.length) calls.attr(TEMPLATE_SCOPE_PROP, registerTemplateScope(record))
		}
		if (stats.hasImage) {
			transformImageSources(dom, root.find('image'), record.sourcePath, modulePath)
		}
		if (stats.hasInclude) {
			root.find('include').each((_, node) => {
				const src = dom(node).attr('src')
				if (!src) { dom(node).remove(); return }
				const targetPath = resolveTemplateDependencyPath(workPath, record.sourcePath, src)
				if (activeIncludes.has(targetPath)) {
					console.warn('[view] Circular include skipped: ' + targetPath)
					dom(node).remove()
					return
				}
				activeIncludes.add(targetPath)
				const target = records.get(targetPath) || loadFile(targetPath)
				const included = materialize(target, target.dom.root(), activeIncludes)
				dom(node).replaceWith(processIncludeConditionalAttrs(dom, node, included.html()))
				activeIncludes.delete(targetPath)
			})
		}
		return root
	}
	const templateModule = []
	const scriptModule = []
	for (const record of records.values()) {
		// Extract WXS independently from visual inclusion; named templates in included
		// files still execute with their own WXS declarations.
		if (record.stats.hasWxs) {
			transTagWxs(record.dom, scriptModule, record.sourcePath, modulePath)
		}
		if (record !== entry) {
			processIncludedFileWxsDependencies(collectIncludedComponentTags(record.dom, components),
				record.sourcePath, scriptModule, components, processedPaths)
		}
		if (record.stats.hasNamedTemplate) {
			for (const node of record.stats.namedTemplates) {
				const name = node.attribs.name
				const root = materialize(record, record.dom(node))
				const output = []
				normalizeTemplateDom(record.dom, root, components)
				transHtmlTag(root.html(), output, components, componentPlaceholder, `${record.sourcePath}#${name}`, componentGenerics)
				templateModule.push({
					path: record.templates.get(name), templatePath: record.sourcePath, tpl: output.join(''),
					sourceInfo: { path: record.diagnosticSource, content: record.content,
						startLine: getSourceLine(record, node.children?.[0]?.startIndex ?? node.startIndex) },
				})
			}
		}
	}
	const root = materialize(entry)
	if (!entry.content.trim()) root.append(entry.dom('<block></block>'))
	else if ((isComponent && !virtualHost) || (!isComponent && entry.rootCount > 1)) {
		const wrapper = entry.dom(isComponent ? `<component-host name="${modulePath}"></component-host>` : '<view></view>')
		wrapper.append(root.contents())
		root.append(wrapper)
	}
	const output = []
	normalizeTemplateDom(entry.dom, root, components)
	transHtmlTag(root.html(), output, components, componentPlaceholder, modulePath, componentGenerics)
	return {
		tpl: output.join(''), sourceInfo: { path: entry.diagnosticSource, content: entry.content },
		templateModule, scriptModule, templateScopes,
	}
}

function collectNewlineOffsets(content) {
	const offsets = []
	for (let i = 0; i < content.length; i++) {
		if (content.charCodeAt(i) === 10) {
			offsets.push(i)
		}
	}
	return offsets
}

function getSourceLine(record, index = 0) {
	record.newlineOffsets ??= collectNewlineOffsets(record.content)
	const { newlineOffsets } = record
	const target = Math.max(0, index)
	let lo = 0
	let hi = newlineOffsets.length
	while (lo < hi) {
		const mid = (lo + hi) >>> 1
		if (newlineOffsets[mid] < target) {
			lo = mid + 1
		}
		else {
			hi = mid
		}
	}
	return lo + 1
}

function transformImageSources($, imageNodes, sourcePath, graphOwnerPath) {
	const externalTemplate = sourcePath.replace(/^\//, '') !== graphOwnerPath.replace(/^\//, '')
	imageNodes.each((_, elem) => {
		const image = $(elem)
		const rawSrc = image.attr('src')
		const imgSrc = rawSrc?.trim()
		if (imgSrc !== rawSrc) image.attr('src', imgSrc)
		if (!imgSrc) return
		// Bindings in the query or fragment do not affect which file is copied.
		const pathname = imgSrc.split(/[?#]/, 1)[0]
		if (pathname.includes('{{')) {
			// Included/imported markup resolves relative paths from the declaring WXML.
			if (externalTemplate) image.attr('dimina-image-source', sourcePath)
			return
		}
		if (!isCollectableImageAsset(imgSrc)) return
		getDependencyGraph().addFile(graphOwnerPath, resolveAssetSourcePath(getWorkPath(), sourcePath, imgSrc), 'view')
		image.attr('src', collectAssets(getWorkPath(), sourcePath, imgSrc, getTargetPath(), getAppId()))
	})
}

const DIMINA_SLOT_GROUP_TAG = 'dimina-slot-group'
const DIMINA_FOR_SCOPE_TAG = 'dimina-for-scope'

const FOR_SCOPE_DIRECTIVE_SET = new Set(['for', 'for-items', 'for-item', 'for-index', 'key'])

function getDirectiveAttributeNames(attrs, directiveSet, prefixSet = getTemplateDirectivePrefixSet()) {
	if (!attrs) return []
	const matched = []
	for (const name in attrs) {
		const directive = getTemplateDirectiveName(name, prefixSet)
		if (directive && directiveSet.has(directive)) {
			matched.push(name)
		}
	}
	return matched
}

function hasForAndIf(attrs, prefixSet = getTemplateDirectivePrefixSet()) {
	if (!attrs) return false
	let hasFor = false
	let hasIf = false
	for (const name in attrs) {
		const directive = getTemplateDirectiveName(name, prefixSet)
		if (directive === 'for' || directive === 'for-items') {
			hasFor = true
			if (hasIf) return true
		}
		else if (directive === 'if') {
			hasIf = true
			if (hasFor) return true
		}
	}
	return false
}

function collectElementsInOrder(root) {
	const elements = []
	const visit = (node) => {
		const children = node?.children
		if (!children) return
		for (let i = 0; i < children.length; i++) {
			const child = children[i]
			if (child.type === 'tag' || child.type === 'script' || child.type === 'style') {
				elements.push(child)
			}
			if (child.children && child.children.length > 0) {
				visit(child)
			}
		}
	}
	for (let i = 0; i < root.length; i++) {
		visit(root[i])
	}
	return elements
}

function normalizeTemplateDom($, root, components) {
	const prefixSet = getTemplateDirectivePrefixSet()
	const elements = collectElementsInOrder(root)
	if (elements.length === 0) return

	for (let i = 0; i < elements.length; i++) {
		const host = elements[i]
		const tag = host.tagName
		if (tag !== 'component' && !components?.[tag]) {
			continue
		}

		const childElements = []
		const children = host.children || []
		for (let c = 0; c < children.length; c++) {
			const child = children[c]
			if (child.type === 'tag' || child.type === 'script' || child.type === 'style') {
				// Vue evaluates named slots in insertion order. WXML's light-tree
				// childNodes retain declaration order even when slots are reordered.
				child.attribs ||= {}
				child.attribs['dimina-slot-order'] = String(childElements.length)
				childElements.push(child)
			}
		}

		if (childElements.length === 0) continue

		const groups = new Map()
		for (let c = 0; c < childElements.length; c++) {
			const child = childElements[c]
			const slotName = child.attribs?.slot
			if (!slotName) continue
			let group = groups.get(slotName)
			if (!group) {
				group = []
				groups.set(slotName, group)
			}
			group.push(child)
		}

		for (const [slotName, nodes] of groups) {
			// 单个普通插槽继续使用原转换，保留既有 v-if/fallback 行为。
			if (nodes.length === 1 && !hasForAndIf(nodes[0].attribs, prefixSet)) {
				continue
			}

			const wrapper = $(`<${DIMINA_SLOT_GROUP_TAG}></${DIMINA_SLOT_GROUP_TAG}>`)
			wrapper.attr('name', slotName)
			$(nodes[0]).before(wrapper)
			for (const node of nodes) {
				$(node).removeAttr('slot')
				wrapper.append(node)
			}
		}
	}

	for (let i = 0; i < elements.length; i++) {
		const node = elements[i]
		if (node.tagName === DIMINA_FOR_SCOPE_TAG || !hasForAndIf(node.attribs, prefixSet)) {
			continue
		}

		const attrsToMove = getDirectiveAttributeNames(node.attribs, FOR_SCOPE_DIRECTIVE_SET, prefixSet)
		const wrapper = $(`<${DIMINA_FOR_SCOPE_TAG}></${DIMINA_FOR_SCOPE_TAG}>`)
		for (const name of attrsToMove) {
			wrapper.attr(name, node.attribs[name])
			$(node).removeAttr(name)
		}
		$(node).before(wrapper)
		wrapper.append(node)
	}
}

function normalizeTemplateSyntax(html, components) {
	const $ = cheerio.load(html, {
		xmlMode: true,
		decodeEntities: false,
		_useHtmlParser2: true,
		lowerCaseTags: false,
		lowerCaseAttributeNames: false,
	})
	normalizeTemplateDom($, $.root(), components)
	return $.html()
}

function transHtmlTag(html, res, components, componentPlaceholder, templateId, componentGenerics = {}) {
	const tagStack = []
	const scopes = []
	const tokens = []
	let loopId = 0
	const parser = new htmlparser2.Parser(
		{
			onopentag(tag, attrs) {
				const scope = getBindingLoopScope(attrs, scopes)
				tagStack.push({ attrs, scope })
				if (scope) {
					scope.id = loopId++
					scope.group = `${templateId}:${scope.id}`
					for (const outer of scopes) {
						if (scope.item === outer.index || scope.index === outer.index) {
							outer.captureIndex = `__diminaForIndex${outer.id}`
						}
					}
					scopes.push(scope)
				}
				tokens.push({ isStart: true, tag, attrs, components, componentPlaceholder, componentGenerics, scopes: [...scopes], scope })
			},
			ontext(text) {
				tokens.push(transformTextInterpolation(text))
			},
			onclosetag(tag) {
				const { attrs, scope } = tagStack.pop()
				if (scope) scopes.pop()
				tokens.push({ tag, attrs, components, componentGenerics })
			},
			onerror(error) {
				console.error(error)
			},
		},
		{ xmlMode: true },
	)

	parser.write(html)
	parser.end()
	for (const token of tokens) res.push(typeof token === 'string' ? token : transTag(token))
}

/**
 * 处理组件标签
 * @param {*} opts
 */
function transTag(opts) {
	const { isStart, tag, attrs, components, componentGenerics } = opts
	let res
	if (tag === DIMINA_SLOT_GROUP_TAG) {
		if (isStart) {
			return `<template ${generateSlotDirective(attrs.name)}>`
		}
		return '</template>'
	}
	else if (tag === DIMINA_FOR_SCOPE_TAG) {
		res = 'template'
	}
	else if (tag === 'slot') {
		// https://cn.vuejs.org/guide/components/slots.html#slots
		// 保留插槽节点和自定义组件节点
		res = tag
	}
	else if ((components && components[tag]) || (componentGenerics && Object.hasOwn(componentGenerics, tag))) {
		res = `dd-${tag}`
	}
	else if (tag === 'component') {
		// 动态组件
		res = tag
	}
	else if (tagWhiteListSet.has(tag)) {
		res = `dd-${tag}`
	}
	else {
		// glass-easel: local/global usingComponents resolution wins; an
		// undeclared tag is kept as an unused native node with its original name.
		res = tag
	}

	let tagRes
	const propsAry = isStart ? getProps(attrs, tag, components, opts.scopes, opts.scope, componentGenerics) : []
	// 多 slot 支持，目前在组件定义时的选项中 multipleSlots 未生效
	const multipleSlots = attrs?.slot
	if (attrs?.slot) {
		// 检查是否为动态插槽（slot 属性值被 {{}} 包裹）
		const isDynamicSlot = isWrappedByBraces(multipleSlots)

		if (isStart) {
			// 如果存在 if/else 属性，则需要转移到 template 中
			const withVIf = []
			const withoutVIf = []

			for (let i = 0; i < propsAry.length; i++) {
				const prop = propsAry[i]
				if (prop.includes('v-if') || prop.includes('v-else-if') || prop.includes('v-else')) {
					withVIf.push(prop)
				}
				else if (!SLOT_PROP_PATTERN.test(prop)) {
					withoutVIf.push(prop)
				}
			}
			const vIfProps = withVIf.length > 0 ? `${withVIf.join(' ')} ` : ''
			const vOtherProps = withoutVIf.length > 0 ? ` ${withoutVIf.join(' ')}` : ''

			// 构建共同的 template 内容
			const templateContent = `<template ${vIfProps}${generateSlotDirective(multipleSlots)}><${res}${vOtherProps}>`

			if (isDynamicSlot) {
				// 动态插槽无法正常编译，添加 dd-block 包装器。
				// Error: Codegen node is missing for element/if/for node. Apply appropriate transforms first.
				tagRes = `<dd-block>${templateContent}`
			} else {
				tagRes = templateContent
			}
		}
		else {
			if (isDynamicSlot) {
				tagRes = `</${res}></template></dd-block>`
			} else {
				tagRes = `</${res}></template>`
			}
		}
	}
	else {
		if (isStart) {
			const props = propsAry.join(' ')
			tagRes = props ? `<${res} ${props}>` : `<${res}>`
		}
		else {
			tagRes = `</${res}>`
		}
	}

	return tagRes
}

/**
 * 处理动态slot指令生成，比如 slot="{{xxx}}"
 *
 * @param {string} slotValue - slot属性值
 * @returns {string} 生成的slot指令
 */
function generateSlotDirective(slotValue) {
	if (isWrappedByBraces(slotValue)) {
		// 动态 slot 值，使用 v-slot 指令
		const slotExpression = parseBraceExp(slotValue)
		return `#[${slotExpression}]`
	} else {
		// 静态 slot 值，使用命名插槽语法
		return `#${slotValue}`
	}
}

/**
 * 转换语法
 * @param {*} attrs
 * @param {*} tag
 * @param {*} components - 组件映射，用于判断是否为自定义组件
 */
function getProps(attrs, tag, components, scopes, scope, componentGenerics = {}) {
	const attrsList = []
	const isCustomComponent = Boolean((components && components[tag]) || (componentGenerics && Object.hasOwn(componentGenerics, tag)))
	// 用于记录属性绑定关系：{ 子组件属性名: 父组件数据路径 }
	const propBindings = {}
	const genericBindings = {}
	const wxsChangeObservers = []
	const directivePrefixSet = getTemplateDirectivePrefixSet()
	const hasEventBindings = Object.keys(attrs).some(name => EVENT_BINDING_ATTR_PATTERN.test(name))

	// PageMeta can update rem once rpx no longer depends on the root font size.
	if (tag === 'page-meta') {
		attrsList.push({
			name: 'dimina-rpx-unit',
			value: 'vw',
		})
	}

	if (hasEventBindings) {
		// exparser 的自定义事件沿 WXML 节点树派发，而 Vue 没有对应的
		// ShadowRoot/slot 路径。在真实 DOM 节点上保留事件绑定和节点类型，
		// render 层才能为 service 层重建 composed/capture 路径。
		attrsList.push({
			name: 'v-c-event-node',
			value: isCustomComponent ? "'component'" : "'node'",
		})
	}

	Object.entries(attrs).forEach(([name, value]) => {
		if (name.startsWith('change:') && name.length > 7) {
			const propName = name.slice(7)
			const handlerExpr = parseSafeBraceExp(value)
			const valueExpr = Object.hasOwn(attrs, propName)
				? (isWrappedByBraces(attrs[propName]) ? parseSafeBraceExp(attrs[propName]) : serializeSingleQuotedString(attrs[propName]))
				: 'undefined'
			wxsChangeObservers.push({ propName, handlerExpr, valueExpr })
			return
		}
		if (name.startsWith('generic:') && name.length > 8) {
			const genericName = name.slice(8)
			const targetName = typeof value === 'string' ? value.trim() : ''
			if (targetName) {
				if (components && components[targetName]) {
					genericBindings[genericName] = components[targetName]
				}
				else if (componentGenerics && Object.hasOwn(componentGenerics, targetName)) {
					genericBindings[genericName] = `generic:${targetName}`
				}
				else if (tagWhiteListSet.has(targetName)) {
					genericBindings[genericName] = `builtin:${targetName}`
				}
				else {
					genericBindings[genericName] = targetName
				}
			}
			return
		}
		const templateDirective = getTemplateDirectiveName(name, directivePrefixSet)
		if (templateDirective === 'if') {
			attrsList.push({
				name: 'v-if',
				value: parseSafeBraceExp(value),
			})
		}
		else if (templateDirective === 'elif') {
			attrsList.push({
				name: 'v-else-if',
				value: parseSafeBraceExp(value),
			})
		}
		else if (templateDirective === 'else') {
			attrsList.push({
				name: 'v-else',
				value: '',
			})
		}
		else if (templateDirective === 'for' || templateDirective === 'for-items') {
			attrsList.push({
				name: 'v-for',
				value: parseForExp(value, attrs, scope?.captureIndex),
			})
		}
		else if (templateDirective === 'for-item' || templateDirective === 'for-index') {
			// do noting
		}
		else if (templateDirective === 'key') {
			const tranValue = addOptionalChaining(parseKeyExpression(value, getForItemName(attrs), getForIndexName(attrs)))
			attrsList.push({
				name: ':key',
				value: tranValue,
			})
		}
		else if (name === 'style') {
			const parsedStyle = parseSafeBraceExp(value)
			// 静态和动态内联样式都由 Render 按逻辑视口宽度换算 rpx。
			attrsList.push({
				name: 'v-c-style',
				value: parsedStyle,
			})
			// style 是小程序自定义组件可声明的 property，同时也会作用于
			// 组件宿主。Vue 会把 style 规范化为 DOM 样式对象，因此通过内部
			// transport prop 保留原始字符串，render 层再映射回 style property。
			if (isCustomComponent) {
				attrsList.push({
					name: ':dimina-wxml-style',
					value: parsedStyle,
				})
				if (isWrappedByBraces(value) && parsedStyle) {
					propBindings.style = parsedStyle
				}
			}
		}
		else if (name === 'class') {
			if (isWrappedByBraces(value)) {
				attrsList.push({
					name: ':class',
					value: parseClassRules(value),
				})
			}
			else {
				attrsList.push({
					name: 'class',
					value,
				})
			}
			// 使用自定义指令处理可能的外部样式类 https://developers.weixin.qq.com/miniprogram/dev/framework/custom-component/wxml-wxss.html#外部样式类
			attrsList.push({
				name: 'v-c-class',
				value: '',
			})
		}
		else if (name === 'is' && tag === 'component') {
			attrsList.push({
				name: ':is',
				value: '\'dd-\'+' + `${parseSafeBraceExp(value)}`,
			})
		}
		else if (tag === 'template' && Object.hasOwn(attrs, 'is') && name === TEMPLATE_SCOPE_PROP
			&& value.startsWith(TEMPLATE_SCOPE_MODULE_PREFIX)) {
			attrsList.push({ name: `:${name}`, value: `'${value}'` })
		}
		else if (name === 'animation' && (tag !== 'movable-view' && tagWhiteListSet.has(tag))) {
			// movable-view 有自己的 animation 属性
			// 自定义组件的属性有可能是 animation，所以只在普通组件节点生效
			attrsList.push({
				name: 'v-c-animation',
				value: parseSafeBraceExp(value),
			})
		}
		else if (name.startsWith('model:') && name.length > 6) {
			const propName = name.slice(6)
			if (!isWrappedByBraces(value)) {
				attrsList.push({
					name: propName,
					value,
				})
			}
			else {
				const parsedValue = parseSafeBraceExp(value)
				if (isCustomComponent && parsedValue && typeof parsedValue === 'string') {
					propBindings[propName] = parsedValue
				}
				attrsList.push({
					name: `:${propName}`,
					value: parsedValue,
				})
				const rawExpr = extractSingleMustacheExpression(value)
				const safeUpdate = rawExpr ? buildSafeAssignableUpdate(rawExpr) : null
				if (safeUpdate) {
					attrsList.push({
						name: `@update:${propName}`,
						value: `${safeUpdate}; $syncModel?.(${serializeSingleQuotedString(rawExpr)}, $event)`,
					})
				}
			}
		}
		else if ((name === 'value' && (tag === 'input' || tag === 'textarea'))
			|| ((name === 'x' || name === 'y') && tag === 'movable-view')
		) {
			if (!isWrappedByBraces(value)) {
				attrsList.push({
					name,
					value,
				})
			}
			else {
				const parsedValue = parseSafeBraceExp(value)
				const rawExpr = extractSingleMustacheExpression(value)
				if (rawExpr && isAssignableIdentifier(rawExpr)) {
					attrsList.push({
						name: `v-model:${name}`,
						value: rawExpr,
					})
				}
				else {
					const safeMemberUpdate = rawExpr ? buildSafeAssignableUpdate(rawExpr) : null
					const conditionExp = safeMemberUpdate || generateVModelTemplate(parsedValue)
					attrsList.push({
						name: `:${name}`,
						value: parsedValue,
					})
					if (conditionExp) {
						attrsList.push({
							name: `@update:${name}`,
							value: conditionExp,
						})
					}
				}
			}
		}
		else if (name.startsWith('data-')) {
			if (isWrappedByBraces(value)) {
				attrsList.push({
					name: 'v-c-data',
					value: '',
				})

				attrsList.push({
					name: `:${name}`,
					value: parseSafeBraceExp(value),
				})
			}
			else {
				attrsList.push({
					name,
					value,
				})
			}
		}
		else if (isWrappedByBraces(value)) {
			const pVal = tag === 'template' && name === 'data'
				? parseTemplateDataExp(value)
				: parseSafeBraceExp(value)
			if (tag === 'template' && name === 'data' && !isCustomComponent) {
				attrsList.push({ name: ':dimina-template-paths', value: JSON.stringify(templateDataPaths(pVal, scopes)) })
			}

			// 如果是自定义组件的属性绑定，记录绑定关系
			if (isCustomComponent) {
				// 记录：子组件属性名 -> 父组件数据表达式
				// 例如：count2="{{count}}" => propBindings['count2'] = 'count'
				//       value="{{item.name}}" => propBindings['value'] = 'item.name'
				//       total="{{count + defaultValue}}" => propBindings['total'] = 'count + defaultValue'
				// 确保 pVal 是有效的字符串值
				if (pVal && typeof pVal === 'string') {
					propBindings[name] = pVal
				}
			}

			// 转换 {{}}，绑定属性
			attrsList.push({
				name: `:${name}`,
				value: pVal,
			})
		}
		else if (name !== 'slot') {
			attrsList.push({
				name,
				value,
			})
		}
	})

	if (Object.keys(genericBindings).length > 0) {
		attrsList.push({
			name: ':dimina-generics',
			value: JSON.stringify(genericBindings),
		})
	}

	if (wxsChangeObservers.length > 0) {
		const observerExpr = `[${wxsChangeObservers.map(({ propName, handlerExpr, valueExpr }) => (
			`{prop:${serializeSingleQuotedString(propName)},handler:${handlerExpr},value:${valueExpr}}`
		)).join(',')}]`
		attrsList.push({
			name: 'v-c-wxs-change',
			value: observerExpr,
		})
	}

	const propsRes = []
	attrsList.forEach((attr) => {
		const { name, value } = attr
		if (value === '') {
			propsRes.push(`${name}`)
		}
		else {
			// {{...}} bindings were handled above. Literal ${...} must stay plain text.
			propsRes.push(`${name}="${escapeQuotes(value)}"`)
		}
	})

	// 如果是自定义组件且有属性绑定，添加绑定信息
	if (isCustomComponent && Object.keys(propBindings).length > 0) {
		// 解析绑定表达式，提取依赖信息
		try {
			// 过滤掉无效值，确保所有值都是可序列化的字符串
			const validBindings = {}
			for (const [key, value] of Object.entries(propBindings)) {
				if (typeof value !== 'string') continue
				const source = dataBindingExpression(value, scopes)
				if (source) validBindings[key] = source
			}

			if (Object.keys(validBindings).length > 0) {
				const parsedBindings = parseBindings(validBindings)
				const bindingsJson = serializePropertyBindings(parsedBindings, scopes)
				propsRes.push(`v-c-prop-bindings="${escapeQuotes(bindingsJson)}"`)
			}
		} catch (error) {
			console.warn('[compiler] 序列化 propBindings 失败:', error.message, '标签:', tag, '绑定数据:', propBindings)
		}
	}

	return propsRes
}

const FOR_DIRECTIVE_SET = new Set(['for', 'for-items'])
const KEY_DIRECTIVE_SET = new Set(['key'])

// The render alias is not a data key. Track static this.field references against
// the owner, leaving computed keys and shadowed names to Vue's normal updates.
function dataBindingExpression(expression, scopes = []) {
	if (!expression.includes(TEMPLATE_CONTEXT_ALIAS)) return expression
	const code = `(${expression})`
	const replacements = []
	let supported = true
	walk(parseJs(code), {
		enter(node) {
			if (node.type !== 'MemberExpression' || node.object.name !== TEMPLATE_CONTEXT_ALIAS) return
			const key = node.computed ? node.property.value : node.property.name
			if (!isAssignableIdentifier(key) || scopes.some(scope => scope.item === key || scope.index === key)) {
				supported = false
				return
			}
			replacements.push({ start: node.start, end: node.end, value: key })
		},
	})
	return supported ? applyCodeReplacements(code, replacements).slice(1, -1) : ''
}

function getBindingLoopScope(attrs, scopes) {
	const prefixSet = getTemplateDirectivePrefixSet()
	const forAttr = getDirectiveAttributeNames(attrs, FOR_DIRECTIVE_SET, prefixSet)[0]
	if (!forAttr) return
	const source = dataBindingExpression(parseSafeBraceExp(attrs[forAttr]), scopes)
		.trim().replace(/\?\.(?=\[)/g, '').replace(/\?\./g, '.')
	const keyAttr = getDirectiveAttributeNames(attrs, KEY_DIRECTIVE_SET, prefixSet)[0]
	const key = attrs[keyAttr]
	return {
		item: getForItemName(attrs),
		index: getForIndexName(attrs),
		source: /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*|\[\d+\])*$/.test(source) ? source.match(/[\w$]+/g) : null,
		key: /^[A-Za-z_$][\w$]*$/.test(key) || key === '*this' ? key : undefined,
	}
}

function serializePropertyBindings(bindings, scopes = []) {
	const names = [...new Set(scopes.flatMap(({ item, index }) => [item, index]))]
	const supportedScope = scopes.every(scope => scope.source)
	const aliasRoots = new Map()
	if (supportedScope) {
		for (const scope of scopes) {
			const root = scope.source[0]
			const ownerRoot = aliasRoots.get(root) || root
			aliasRoots.set(scope.item, ownerRoot)
			aliasRoots.set(scope.index, ownerRoot)
		}
	}
	return '{' + Object.entries(bindings).map(([name, binding]) => {
		const usesAlias = binding.dependencies.some(dep => names.includes(dep))
		if (usesAlias && !supportedScope) {
			return `${JSON.stringify(name)}:${JSON.stringify({ ...binding, renderOnly: true })}`
		}

		const scopedBinding = scopes.length > 0 && supportedScope
		if (!scopedBinding && binding.isSimple) return `${JSON.stringify(name)}:${JSON.stringify(binding)}`
		const paths = extractDependencies(binding.expression, 'runtime')
		const dynamic = paths.some(path => path.some(part => !/^("(?:[^"\\]|\\.)*"|\d+)$/.test(part)))
		const renderOnly = scopedBinding || dynamic
		const metadata = renderOnly
			? { ...binding, renderOnly, renderRoots: [...new Set(binding.dependencies.map(dep => aliasRoots.get(dep) || dep))] }
			: binding
		const params = scopedBinding ? names.join(',') : ''
		const scoped = scopedBinding ? scopes.map((scope, position) => {
			const { item, index, source, key, group, captureIndex } = scope
			const shadowed = scopes.slice(position + 1).some(inner => inner.item === item || inner.index === item)
			const keyValue = key === '*this' ? item : key ? `${item}?.[${JSON.stringify(key)}]` : 'undefined'
			const descriptor = { item, indexName: index, source, group, key, readKey: Boolean(key && shadowed) }
			return `{...${JSON.stringify(descriptor)},index:${captureIndex || index},keyValue:${shadowed ? 'undefined' : keyValue}}`
		}) : []
		return `${JSON.stringify(name)}:{...${JSON.stringify(metadata)}, scopes:[${scoped.join(',')}],scopeNames:${JSON.stringify(scopedBinding ? names : [])},`
			+ `read:(${params})=>(${binding.expression}), resolvePaths:(${params})=>[${paths.map(path => `[${path.join(',')}]`).join(',')}]}`
	}).join(',') + '}'
}

const NON_ASSIGNABLE_IDENTIFIERS = new Set([
	'true',
	'false',
	'null',
	'undefined',
	'NaN',
	'Infinity',
	'this',
	'arguments',
])

function isAssignableIdentifier(expr) {
	return typeof expr === 'string'
		&& /^[A-Za-z_$][\w$]*$/.test(expr)
		&& !NON_ASSIGNABLE_IDENTIFIERS.has(expr)
}

function isAssignableTarget(expr) {
	if (typeof expr !== 'string') return false
	const trimmed = expr.trim()
	if (isAssignableIdentifier(trimmed)) return true
	if (/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/.test(trimmed)) {
		return isAssignableIdentifier(trimmed.split('.')[0])
	}
	return false
}

function extractSingleMustacheExpression(value) {
	if (typeof value !== 'string') return null
	const trimmed = value.trim()
	if (!trimmed.startsWith('{{')) return null
	const closeIdx = findClosingMustache(trimmed, 0)
	if (closeIdx !== trimmed.length - 2) return null
	return trimmed.slice(2, closeIdx).trim()
}

function buildSafeAssignableUpdate(rawExpr) {
	const trimmed = typeof rawExpr === 'string' ? rawExpr.trim() : ''
	if (isAssignableIdentifier(trimmed)) {
		return `${trimmed} = $event`
	}
	if (/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/.test(trimmed)) {
		const parts = trimmed.split('.')
		if (!isAssignableIdentifier(parts[0])) return null
		const parentGuard = parts.slice(0, -1).join('?.')
		return `(${parentGuard} && (${trimmed} = $event))`
	}
	return null
}

function generateVModelTemplate(expression) {
	if (typeof expression !== 'string') return false
	let var1, var2, updateExpression

	if (expression.includes('&&')) {
		// 处理 "x && y"
		const parts = expression.split('&&').map(v => v.trim())
		if (parts.length !== 2) return false
		;[var1, var2] = parts
		if (!isAssignableTarget(var1) || !isAssignableTarget(var2)) return false
		// 对于 x && y，x 为真时更新 y，x 为假时更新 x
		updateExpression = `${var1} ? (${var2} = $event) : (${var1} = $event)`
	}
	else if (expression.includes('||')) {
		// 处理 "x || y"
		const parts = expression.split('||').map(v => v.trim())
		if (parts.length !== 2) return false
		;[var1, var2] = parts
		if (!isAssignableTarget(var1) || !isAssignableTarget(var2)) return false
		// 对于 x || y，x 为真时更新 x，x 为假时更新 y
		updateExpression = `${var1} ? (${var1} = $event) : (${var2} = $event)`
	}
	else if (expression.includes('?') && expression.includes(':')) {
		// 处理 "cond ? a : b"
		const parts = expression.split(/[?:]/).map(v => v.trim())
		if (parts.length !== 3) return false
		const [cond, truthyTarget, falsyTarget] = parts
		if (!isAssignableTarget(truthyTarget) || !isAssignableTarget(falsyTarget)) return false
		updateExpression = `${cond} ? (${truthyTarget} = $event) : (${falsyTarget} = $event)`
	}
	else {
		return false
	}
	return updateExpression
}

/**
 * 兼容 :key="{{ index }}" 或 :key="{{ item.index }}"的情况
 */
function parseKeyExpression(exp, itemName = 'item', indexName = 'index') {
	// 去除首尾空格
	exp = exp.trim()

	// https://developers.weixin.qq.com/miniprogram/dev/reference/wxml/list.html#wx:key
	// 保留关键字 *this 代表在 for 循环中的 item 本身，这种表示需要 item 本身是一个唯一的字符串或者数字
	if (exp === '*this' || exp === '*item') {
		return itemName
	}

	// 处理简单无表达式的情况
	if (!exp.includes('{{')) {
		// 检查是否为纯数字（包括负数）
		if (/^-?\d+(\.\d+)?$/.test(exp)) {
			return exp
		}
		// A static key is an item property name, including names matching the loop
		// index alias or starting with the item alias (index, itemId, etc.).
		if (/^[A-Za-z_$][\w$]*$/.test(exp)) {
			return `${itemName}.${exp}`
		}
		return exp.startsWith(`${itemName}.`) ? exp : `${itemName}.${exp}`
	}

	// 处理 '{{xxx}}' 的情况
	if (exp.startsWith('{{') && exp.endsWith('}}')) {
		const content = exp.slice(2, -2).trim()
		if (content === 'this') {
			return itemName
		} else if (content === indexName) {
			// 特殊处理索引变量名 - 直接返回索引变量名
			return indexName
		} else {
			return content.startsWith(itemName) ? `${content}` : `${itemName}.${content}`
		}
	}

	// 处理 '1-{{xxx}}' 的情况
	const parts = exp.split(/(\{\{.*?\}\})/)
	const result = parts.map((part) => {
		if (part.startsWith('{{') && part.endsWith('}}')) {
			const content = part.slice(2, -2).trim()
			if (content === indexName) {
				return indexName
			}
			return content.startsWith(itemName) ? content : `${itemName}.${content}`
		}
		return `'${part}'`
	}).join('+')

	// 移除结果末尾的 +''（如果存在）
	return result.endsWith('+\'\'') ? result.slice(0, -3) : result
}

/**
 * 根据工作目录获取 ml 文件绝对路径
 * @param {string} workPath
 * @param {string} src
 * @returns 返回绝对路径
 */
function getViewPath(workPath, src) {
	const cacheKey = `${workPath}\0${src}`
	if (viewPathCache.has(cacheKey)) {
		return viewPathCache.get(cacheKey)
	}
	const aSrc = src.startsWith('/') ? src : `/${src}`
	for (const mlType of getTemplateExts()) {
		const mlFullPath = `${workPath}${aSrc}${mlType}`
		if (fs.existsSync(mlFullPath)) {
			viewPathCache.set(cacheKey, mlFullPath)
			return mlFullPath
		}

		const indexMlFullPath = `${workPath}${aSrc}/index${mlType}`
		if (fs.existsSync(indexMlFullPath)) {
			viewPathCache.set(cacheKey, indexMlFullPath)
			return indexMlFullPath
		}
	}
	viewPathCache.set(cacheKey, undefined)
	return undefined
}

/**
 * 解析 import/include 的模板文件路径。
 * 微信允许省略 .wxml；显式扩展名保持原样，无扩展名时按当前模板类型优先级补全。
 */
function resolveTemplateDependencyPath(workPath, ownerPath, src, graphOwnerPath) {
	const resolvedPath = getAbsolutePath(workPath, ownerPath, src)
	if (path.extname(resolvedPath)) return resolvedPath

	for (const ext of ['', ...getTemplateExts()]) {
		const candidate = resolvedPath + ext
		if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate
		// A missing candidate may later take precedence over the selected fallback.
		if (graphOwnerPath) getDependencyGraph().addFile(graphOwnerPath, candidate, 'view')
	}
	return resolvedPath
}

/**
 * 将 HTML 属性值内部的双引号转义为实体，避免破坏表达式内字符串字面量
 * @param {*} input
 */
function escapeQuotes(input) {
	return input.replace(/"/g, '&quot;')
}

/**
 * 判断字符串是不是包含 {{}} 表达式
 * @param {*} str
 */
function isWrappedByBraces(str) {
	return /\{\{[\s\S]*\}\}/.test(str)
}

function splitWithBraces(str) {
	const result = []
	let temp = ''
	let inBraces = false
	let braceDepth = 0
	let quote = null

	for (let i = 0; i < str.length; i++) {
		const char = str[i]

		if (inBraces) {
			if (quote) {
				if (char === '\\' && i + 1 < str.length) {
					temp += char + str[i + 1]
					i++
					continue
				}
				if (char === quote) {
					quote = null
				}
				temp += char
				continue
			}

			if (char === '\'' || char === '"' || char === '`') {
				quote = char
				temp += char
			}
			else if (char === '{') {
				braceDepth++
				temp += char
			}
			else if (char === '}' && braceDepth > 0) {
				braceDepth--
				temp += char
			}
			else if (char === '}' && braceDepth === 0 && i + 1 < str.length && str[i + 1] === '}') {
				inBraces = false
				temp += '}}'
				i++
			}
			else {
				temp += char
			}
		}
		else if (char === '{' && i + 1 < str.length && str[i + 1] === '{') {
			inBraces = true
			braceDepth = 0
			quote = null
			temp += '{{'
			i++
		}
		else if (/\s/.test(char)) {
			if (temp) {
				result.push(temp)
				temp = ''
			}
		}
		else {
			temp += char
		}
	}

	if (temp) {
		result.push(temp)
	}

	return result
}

function parseClassRules(cssRule) {
	let list = splitWithBraces(cssRule)
	list = list.map((item) => {
		return parseSafeBraceExp(item)
	})

	if (list.length === 1) {
		return list.pop()
	}
	return `[${list.join(',')}]`
}

/**
 * https://developers.weixin.qq.com/miniprogram/dev/reference/wxml/list.html#wx-for
 * 使用 :for-item 可以指定数组当前元素的变量名
 * @param {*} attrs
 */
function getForItemName(attrs) {
	for (const key in attrs) {
		if (getTemplateDirectiveName(key) === 'for-item') {
			return attrs[key]
		}
	}
	return 'item'
}

/**
 * 使用 :for-index 可以指定数组当前下标的变量名
 * @param {*} attrs
 */
function getForIndexName(attrs) {
	for (const key in attrs) {
		if (getTemplateDirectiveName(key) === 'for-index') {
			return attrs[key]
		}
	}
	return 'index'
}

/**
 * 解析 for 表达式的值
 * @param {*} exp
 * @param {*} attrs
 */
function parseForExp(exp, attrs, captureIndex) {
	const item = getForItemName(attrs)
	const index = getForIndexName(attrs)
	const listVariableName = parseSafeBraceExp(exp)
	return `(${item}, ${index}${captureIndex ? `, ${captureIndex}` : ''}) in ${listVariableName}`
}

const lineTerminatorRegex = /[\r\n\u2028\u2029]/

function serializeSingleQuotedString(str) {
	const escaped = str
		.replace(/\\/g, '\\\\')
		.replace(/'/g, '\\\'')
		.replace(/\r/g, '\\r')
		.replace(/\n/g, '\\n')
		.replace(/\t/g, '\\t')
		.replace(/\u2028/g, '\\u2028')
		.replace(/\u2029/g, '\\u2029')
	return `'${escaped}'`
}

function findClosingMustache(exp, openIndex) {
	let j = openIndex + 2
	let braceDepth = 0
	let quote = null

	while (j < exp.length) {
		const char = exp[j]
		if (quote) {
			if (char === '\\' && j + 1 < exp.length) {
				j += 2
				continue
			}
			if (char === quote) {
				quote = null
			}
			j++
			continue
		}

		if (char === '\'' || char === '"' || char === '`') {
			quote = char
		}
		else if (char === '{') {
			braceDepth++
		}
		else if (char === '}') {
			if (braceDepth === 0 && exp[j + 1] === '}') {
				return j
			}
			if (braceDepth > 0) {
				braceDepth--
			}
		}
		j++
	}

	return -1
}

// Preserve the old ternary grouping heuristic without restarting a regex
// search at every character of a long expression.
function hasTernaryPattern(statement) {
	let question = -1
	for (let i = statement.indexOf('?'); i !== -1 && i < statement.length; i++) {
		const char = statement[i]
		if (char === '?' && question === -1 && i > 0 && statement[i - 1] !== '?') {
			question = i
		}
		else if (char === ':' && question !== -1 && i > question + 1
			&& i + 1 < statement.length && !lineTerminatorRegex.test(statement[i + 1])) {
			return true
		}
		else if (lineTerminatorRegex.test(char)) {
			question = -1
		}
	}
	return false
}
const RESERVED_TEMPLATE_CONTEXT_ALIASES = new Map([
	['class', '__dimina_reserved_class'],
])
const RESERVED_TEMPLATE_CONTEXT_NAMES = new Map(
	[...RESERVED_TEMPLATE_CONTEXT_ALIASES].map(([name, alias]) => [alias, name]),
)
const simpleBindingPattern = /^(?:[\w$.]+|'[^'\\]*'|"[^"\\]*")$/

function encodeReservedTemplateContextIdentifier(expression) {
	return RESERVED_TEMPLATE_CONTEXT_ALIASES.get(expression) || expression
}

/**
 * 解析 {{}} 表达式的值
 * @param {*} exp
 */
function parseBraceExp(exp) {
	if (!exp) {
		return ''
	}

	const parts = []
	let staticStart = 0
	let i = 0

	while (i < exp.length) {
		if (exp[i] === '{' && exp[i + 1] === '{') {
			const closeIndex = findClosingMustache(exp, i)
			if (closeIndex !== -1) {
				if (i > staticStart) {
					parts.push(serializeSingleQuotedString(exp.slice(staticStart, i)))
				}
				const statement = encodeReservedTemplateContextIdentifier(exp.slice(i + 2, closeIndex).trim())
				if (statement) {
					// A single binding preserves its type. In a mixed value each
					// expression is evaluated before string concatenation.
					const mixed = i > 0 || closeIndex + 2 < exp.length
					if (i === 0 && exp.startsWith('{{', closeIndex + 2)) parts.push("''")
					const group = mixed ? !simpleBindingPattern.test(statement) : hasTernaryPattern(statement)
					parts.push(group ? `(${statement})` : statement)
				}
				i = closeIndex + 2
				staticStart = i
				continue
			}
		}
		i++
	}

	if (staticStart < exp.length) {
		parts.push(serializeSingleQuotedString(exp.slice(staticStart)))
	}

	return parts.join('+')
}

// 模板参数是独立作用域。只把能静态追溯到调用方数据的路径交给同步属性更新，
// 循环变量、展开覆盖和计算表达式仍由 Vue 使用本次模板数据求值。
function templateDataPaths(expression, scopes) {
	const source = `const data = ${expression}`
	const object = parseJs(source).body[0]?.declarations?.[0]?.init
	let paths = Object.create(null)
	for (const property of object?.properties || []) {
		if (property.type !== 'Property' || property.computed) {
			paths = Object.create(null)
			continue
		}
		const key = property.key.name ?? property.key.value
		const value = dataBindingExpression(getSource(source, property.value), scopes).replaceAll('?.', '.')
		const path = value.split('.')
		if (isAssignableTarget(value) && !scopes.some(scope => scope.item === path[0] || scope.index === path[0])) paths[key] = path
		else delete paths[key]
	}
	return paths
}

/**
 * 解析 template 的 data 对象表达式，保留对象字面量和内部三元表达式
 * @param {string} exp
 * @returns {string} 解析后的对象表达式字符串
 */
function parseTemplateDataExp(exp) {
	const matchResult = exp.trim().match(/^\{\{([\s\S]*)\}\}$/)
	if (matchResult) {
		return addOptionalChaining(`{${matchResult[1].trim()}}`)
	}
	return `{${parseSafeBraceExp(exp)}}`
}

function transTagWxs($, scriptModule, filePath, graphOwnerPath = filePath) {
	// 同时处理所有视图脚本标签（wxs、dds 及自定义标签），避免同一文件混用多种标签时漏编译。
	const wxsNodes = $(getViewScriptTags().join(','))

	wxsNodes.each((_, elem) => {
		const smName = $(elem).attr('module')

		if (smName) {
			let wxsContent
			// Inline WXS is a file-local module, even when another template uses the same alias.
			let uniqueModuleName = `wxs-inline:${filePath}#${smName}`
			let cacheKey = `${getWorkPath()}:${uniqueModuleName}`

			const src = $(elem).attr('src')
			let wxsFilePath = null
			const workPath = getWorkPath()

			if (src) {
				// 检查是否是 npm 组件路径
				if (filePath.includes('/miniprogram_npm/')) {
					// 对于 npm 组件，需要特殊处理相对路径
					// filePath 格式: /miniprogram_npm/@vant/weapp/radio-group/index
					// src 格式: ../wxs/utils.wxs 或 ./index.wxs

					// 获取组件所在目录的完整路径
					const componentDir = filePath.split('/').slice(0, -1).join('/')
					const componentFullPath = workPath + componentDir

					// 使用 Node.js path.resolve 来正确解析相对路径
					wxsFilePath = path.resolve(componentFullPath, src)
				} else {
					// 对于普通组件，使用原有逻辑
					wxsFilePath = getAbsolutePath(workPath, filePath, src)
				}

				if (wxsFilePath) {
					getDependencyGraph().addFile(graphOwnerPath, wxsFilePath, 'view')
					// 为外部 wxs 文件生成唯一的模块名和缓存键
					const relativePath = stripViewScriptExt(wxsFilePath.replace(workPath, ''))
					uniqueModuleName = relativePath.replace(/[\/\\@\-]/g, '_').replace(/^_/, '')
					cacheKey = wxsFilePath // 使用文件路径作为缓存键确保唯一性
				}
			}

			if (compileResCache.has(cacheKey)) {
				const cached = compileResCache.get(cacheKey)
				wxsContent = cached.code
				for (const dependency of cached.dependencies) {
					if (!scriptModule.some(sm => sm.path === dependency.path)) {
						scriptModule.push(dependency)
					}
				}
			}
			else {
				if (src && wxsFilePath) {
					if (fs.existsSync(wxsFilePath)) {
						wxsContent = getContentByPath(wxsFilePath).trim()
					} else {
						console.warn(`[view] wxs 文件不存在: ${wxsFilePath}`)
						return
					}
				}
				else {
					wxsContent = $(elem).html()
				}

				if (!wxsContent) {
					return
				}

				// 使用公共的处理函数
				wxsContent = processWxsContent(wxsContent, wxsFilePath, scriptModule, workPath, filePath, graphOwnerPath)

				const dependencies = []
				const visited = new Set()
				const pending = extractWxsDependencies(wxsContent)
				while (pending.length > 0) {
					const dependencyPath = pending.pop()
					if (visited.has(dependencyPath)) continue
					visited.add(dependencyPath)
					const dependency = scriptModule.find(sm => sm.path === dependencyPath)
					if (dependency) {
						dependencies.push(dependency)
						pending.push(...extractWxsDependencies(dependency.code))
					}
				}
				compileResCache.set(cacheKey, { code: wxsContent, dependencies })
			}
			if (wxsContent) {
				// 注册为 wxs 模块（因为这是从 wxs 节点加载的，一定是 wxs 脚本）
				registerWxsModule(uniqueModuleName)

				scriptModule.push({
					path: uniqueModuleName,
					code: wxsContent,
					originalName: smName, // 保存原始模块名用于模板中的引用
					templatePath: filePath,
				})
			}
		}
	})
	wxsNodes.remove()
}

/**
 * 递归收集 wxs 模块的所有依赖
 * @param {Map} scriptRes - 脚本资源映射
 * @param {Set} collectedPaths - 已收集的路径集合，避免重复处理
 * @param {Array} scriptModule - 用于收集新加载的 wxs 模块
 * @returns {Array} 所有 wxs 模块的数组
 */
function collectAllWxsModules(sourceMap, collectedPaths = new Set(), scriptModule = [], scriptRes = sourceMap) {
	const allWxsModules = []
	const workPath = getWorkPath()

	for (const [modulePath, moduleCode] of sourceMap.entries()) {
		// 避免重复处理
		if (collectedPaths.has(modulePath)) {
			continue
		}

		// 检查是否是 wxs 模块
		if (isWxsModuleByContent(moduleCode, modulePath)) {
			collectedPaths.add(modulePath)
			allWxsModules.push({
				path: modulePath,
				code: moduleCode
			})

			// 递归收集该模块的依赖
			const dependencies = extractWxsDependencies(moduleCode)
			for (const depPath of dependencies) {
				if (!collectedPaths.has(depPath)) {
					if (scriptRes.has(depPath)) {
						// 如果依赖已经在 scriptRes 中，递归处理
						const depModules = collectAllWxsModules(new Map([[depPath, scriptRes.get(depPath)]]), collectedPaths, scriptModule, scriptRes)
						allWxsModules.push(...depModules)
					} else {
						// 如果依赖不在 scriptRes 中，尝试从文件系统加载
						const loaded = loadWxsModule(depPath, workPath, scriptModule)
						if (loaded) {
							// 将加载的模块添加到 scriptRes 中
							scriptRes.set(depPath, loaded.code)
							allWxsModules.push(loaded)
							collectedPaths.add(depPath)

							// 递归处理新加载模块的依赖
							const depModules = collectAllWxsModules(new Map([[depPath, loaded.code]]), collectedPaths, scriptModule, scriptRes)
							allWxsModules.push(...depModules)
						}
					}
				}
			}
		}
	}

	return allWxsModules
}

/**
 * 尝试从文件系统加载 wxs 模块
 * @param {string} modulePath - 模块路径
 * @param {string} workPath - 工作路径
 * @param {Array} scriptModule - 脚本模块数组
 * @returns {Object|null} 加载的模块对象或 null
 */
function loadWxsModule(modulePath, workPath, scriptModule) {
	// wxsFilePathMap 记录 miniprogram_npm 下使用任意已配置扩展名的视图脚本文件，
	// 用于判断并定位模块。不能依赖 '_wxs_' 路径片段，否则会漏掉自定义扩展名
	// （如 .qds），以及路径中不含 wxs 目录的 .wxs 文件。
	const wxsFilePath = wxsFilePathMap.get(modulePath)

	if (!wxsFilePath) {
		return null
	}

	try {
		const wxsContent = getContentByPath(wxsFilePath).trim()
		if (!wxsContent) {
			return null
		}

		// 使用公共的处理函数
		const processedContent = processWxsContent(wxsContent, wxsFilePath, scriptModule, workPath, '')

		// 注册为 wxs 模块
		registerWxsModule(modulePath)

		return {
			path: modulePath,
			code: processedContent
		}
	} catch (error) {
		console.warn(`[view] 加载 wxs 模块失败: ${modulePath}`, error.message)
		return null
	}
}

/**
 * 从 wxs 模块代码中提取依赖的模块路径
 * @param {string} moduleCode - 模块代码
 * @returns {Array} 依赖的模块路径数组
 */
function extractWxsDependencies(moduleCode) {
	if (!moduleCode) return []
	const cached = wxsDependencyCache.get(moduleCode)
	if (cached) return cached

	const dependencies = []

	// 匹配 require("模块路径") 或 _("模块路径") 调用
	const requirePattern = /(?:require|_)\s*\(\s*["']([^"']+)["']\s*\)/g
	let match

	// eslint-disable-next-line no-cond-assign
	while ((match = requirePattern.exec(moduleCode)) !== null) {
		const depPath = match[1]
		if (depPath && !dependencies.includes(depPath)) {
			dependencies.push(depPath)
		}
	}

	wxsDependencyCache.set(moduleCode, dependencies)
	return dependencies
}

function getLocalWxsModules(scriptModule, templatePath) {
	const ownerPath = templatePath.startsWith('/') ? templatePath : `/${templatePath}`
	return scriptModule.filter(sm => sm.originalName && sm.templatePath === ownerPath)
}

function transformRender(code, localModules, filename, inputMap) {
	const needsContextRewrite = localModules.length > 0 || code.includes('__dimina_reserved_')
	// Vue compileTemplate({ mode: 'function', inline: true }) emits a single arrow
	// function expression. Skip oxc-parser when no bindings need rewriting.
	if (!needsContextRewrite && !code.includes('__diminaTemplateScope')) {
		const trimmed = code.trim()
		if (trimmed.startsWith('(_ctx, _cache) => {') && trimmed.endsWith('}')) {
			return { code: trimmed, map: inputMap }
		}
	}

	const ast = parseJs(code, filename)
	const statement = ast.body?.[0]
	const isSingleExpression = ast.body?.length === 1 && statement?.type === 'ExpressionStatement'
	const renderExpression = isSingleExpression ? statement.expression : null

	if (!needsContextRewrite) {
		return { code: getProgramCode(code, ast), map: inputMap }
	}

	const wxsBindings = new Map()
	const codeReplacements = []
	const renderBody = renderExpression?.body
	const declarations = []

	for (const [index, sm] of localModules.entries()) {
		// 使用原始模块名作为模板中的属性名，唯一模块名作为 require 的参数
		const templatePropertyName = sm.originalName || sm.path
		const requireModuleName = sm.path
		const localIdentifier = `__wxs_${index}`

		if (!wxsBindings.has(templatePropertyName)) {
			wxsBindings.set(templatePropertyName, localIdentifier)
		}

		declarations.push(`const ${localIdentifier} = require(${JSON.stringify(requireModuleName)});`)
	}

	walk(ast, {
		enter(node) {
			if (
				node.type === 'MemberExpression'
				&& node.object?.type === 'Identifier'
				&& node.object.name === '_ctx'
				&& !node.computed
				&& node.property?.type === 'Identifier'
			) {
				if (node.property.name === TEMPLATE_CONTEXT_ALIAS) {
					codeReplacements.push({ start: node.start, end: node.end, value: '_ctx' })
					return
				}
				const reservedName = RESERVED_TEMPLATE_CONTEXT_NAMES.get(node.property.name)
				if (reservedName) {
					codeReplacements.push({
						start: node.property.start,
						end: node.property.end,
						value: reservedName,
					})
					return
				}

				const localIdentifier = wxsBindings.get(node.property.name)
				if (localIdentifier) {
					codeReplacements.push({
						start: node.start,
						end: node.end,
						value: localIdentifier,
					})
				}
			}
		},
	})
	if (declarations.length > 0 && renderBody?.type === 'BlockStatement') {
		codeReplacements.push({
			type: 'insert',
			start: renderBody.start + 1,
			end: renderBody.start + 1,
			value: `\n${declarations.join('\n')}`,
		})
	}
	if (codeReplacements.length === 0) {
		return { code: getProgramCode(code, ast), map: inputMap }
	}

	const selected = []
	const byLargestRange = [...codeReplacements].sort((a, b) => {
		const lengthDiff = (b.end - b.start) - (a.end - a.start)
		return lengthDiff || b.start - a.start
	})
	for (const replacement of byLargestRange) {
		if (!selected.some(item => replacement.start < item.end && item.start < replacement.end)) {
			selected.push(replacement)
		}
	}

	const s = new MagicString(code)
	for (const replacement of selected.sort((a, b) => b.start - a.start)) {
		if (replacement.type === 'insert') {
			s.appendLeft(replacement.start, replacement.value)
		}
		else {
			s.overwrite(replacement.start, replacement.end, replacement.value)
		}
	}

	let map = inputMap
	if (enableSourcemap) {
		const wxsTransformMap = s.generateMap({
			file: filename,
			source: filename,
			includeContent: true,
			hires: true,
		}).toString()
		map = inputMap ? remapSourcemap(wxsTransformMap, inputMap) : wxsTransformMap
	}
	const outputCode = isSingleExpression
		? s.slice(statement.expression.start, statement.expression.end)
		: s.toString()
	return { code: outputCode, map }
}

export {
	compileML,
	generateVModelTemplate,
	generateSlotDirective,
	initWxsFilePathMap,
	loadWxsModule,
	parseBraceExp,
	parseClassRules,
	parseKeyExpression,
	parseTemplateDataExp,
	normalizeTemplateSyntax,
	processIncludeConditionalAttrs,
	processWxsContent,
	splitWithBraces,
}
