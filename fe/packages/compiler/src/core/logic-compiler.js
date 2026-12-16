import fs from 'node:fs'
import { extname, relative, resolve, sep } from 'node:path'
import { isMainThread, parentPort } from 'node:worker_threads'
import { parseSync } from 'oxc-parser'
import { walk } from 'oxc-walker'
import MagicString from 'magic-string'
import { transform } from 'esbuild'
import { collectCompatibilityReferences, getWxMemberName, resetCompatibilityDiagnostics, takeCompatibilityReferences, takeCompatibilityWarnings, warnUnsupportedWxApi } from '../common/compatibility.js'
import { collectAssets, hasCompileInfo, isCollectableImageAsset, resetAssetCache, resolveAssetSourcePath } from '../common/utils.js'
import { getAppConfigInfo, getAppId, getComponent, getContentByPath, getDependencyGraph, getNpmResolver, getTargetPath, getWorkPath, isMiniGame, resetStoreInfo, resolveAppAlias } from '../env.js'
import { mergeSourcemap, remapSourcemap } from './sourcemap.js'

// 用于缓存已处理的模块
const processedModules = new Set()
const resolvedModuleIdCache = new Map()
const jsAbsolutePathCache = new Map()
const logicContentCache = new Map()

// 是否生成 sourcemap
let enableSourcemap = false
let sourcemapTargetPath = null
let logicCacheEnabled = false

function clearLogicCaches() {
	processedModules.clear()
	resolvedModuleIdCache.clear()
	jsAbsolutePathCache.clear()
	logicContentCache.clear()
}

function readLogicContent(modulePath) {
	if (logicCacheEnabled && logicContentCache.has(modulePath)) {
		return logicContentCache.get(modulePath)
	}
	const content = getContentByPath(modulePath)
	if (logicCacheEnabled) {
		logicContentCache.set(modulePath, content)
	}
	return content
}

if (!isMainThread) {
	parentPort.on('message', async ({ pages, storeInfo, sourcemap, sourcemapTargetPath: targetPath, compatibilityReport }) => {
		try {
			resetAssetCache(storeInfo.imageAssets)
			resetCompatibilityDiagnostics()
			clearLogicCaches()
			if (compatibilityReport) collectCompatibilityReferences()
			resetStoreInfo(storeInfo)
			enableSourcemap = !!sourcemap
			sourcemapTargetPath = targetPath || getTargetPath()

			const progress = {
				_completedTasks: 0,
				get completedTasks() {
					return this._completedTasks
				},
				set completedTasks(value) {
					this._completedTasks = value
					parentPort.postMessage({ completedTasks: this.completedTasks })
				},
			}

			const compileOptions = { preserveCache: true, skipPlainCjsTransform: !enableSourcemap }
			const mainCompileRes = await compileJS(pages.mainPages, null, null, progress, compileOptions)
			const subPackagesToWrite = []
			for (const [root, subPages] of Object.entries(pages.subPages)) {
				try {
					// 独立分包: https://developers.weixin.qq.com/miniprogram/dev/framework/subpackages/independent.html
					const subCompileRes = await compileJS(
						subPages.info,
						root,
						subPages.independent ? [] : mainCompileRes,
						progress,
						compileOptions,
					)
					subPackagesToWrite.push({ root, compileRes: subCompileRes })
				}
				catch (error) {
					throw new Error(`Error processing subpackage ${root}: ${error.message}\n${error.stack}`)
				}
			}
			await Promise.all([
				...subPackagesToWrite.map(({ root, compileRes: subCompileRes }) => (
					writeCompileRes(subCompileRes, root).catch((error) => {
						throw new Error(`Error processing subpackage ${root}: ${error.message}\n${error.stack}`)
					})
				)),
				writeCompileRes(mainCompileRes, null),
			])

			// Worker 任务完成后清理缓存，释放内存
			clearLogicCaches()
			enableSourcemap = false
			sourcemapTargetPath = null

			parentPort.postMessage({
				success: true,
				compatibilityWarnings: takeCompatibilityWarnings(),
				compatibilityReferences: takeCompatibilityReferences(),
				dependencyGraph: getDependencyGraph().toJSON(),
			})
		}
		catch (error) {
			// 错误时也清理缓存
			clearLogicCaches()
			enableSourcemap = false
			sourcemapTargetPath = null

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

async function writeCompileRes(compileRes, root) {
	const outputDir = root
		? `${getTargetPath()}/${root}`
		: `${getTargetPath()}/main`

	if (!fs.existsSync(outputDir)) {
		fs.mkdirSync(outputDir, { recursive: true })
	}

	/*
	 * sourcemap 模式跳过 minify：
	 * 当前 mergeSourcemap 只做单层行偏移拼接，
	 * 若再对 bundle 整体 minify 则需用 remapping 串联两份 map，暂未实现
	 */
	if (enableSourcemap) {
		const finalOutputDir = root
			? resolve(sourcemapTargetPath, root)
			: resolve(sourcemapTargetPath, 'main')
		const rebasedCompileRes = compileRes.map((module) => {
			if (!module.map) return module
			const moduleMap = JSON.parse(module.map)
			moduleMap.sources = moduleMap.sources.map((source) => {
				const sourcePath = source.replace(/^[/\\]+/, '')
				return relative(finalOutputDir, resolve(getWorkPath(), sourcePath)).split(sep).join('/')
			})
			return { ...module, map: JSON.stringify(moduleMap) }
		})
		const { bundleCode, sourcemap } = mergeSourcemap(rebasedCompileRes)
		const sourcemapFileName = 'logic.js.map'
		fs.writeFileSync(`${outputDir}/logic.js`, `${bundleCode}//# sourceMappingURL=${sourcemapFileName}\n`)
		fs.writeFileSync(`${outputDir}/${sourcemapFileName}`, sourcemap)
	}
	else {
		let mergeCode = ''
		if (compileRes.length > 0) {
			const bundleSource = compileRes.map(module => (
				`modDefine('${module.path}', function(require, module, exports) {\n${module.code}\n});\n`
			)).join('')
			try {
				//TODO: 替换成 https://oxc.rs/docs/guide/usage/minifier.html
				const { code: minifiedCode } = await transform(bundleSource, {
					minify: true,
					// 与单模块转换保持一致，确保跳过首轮转换的纯 CJS 文件同样降级到 es2020
					target: ['es2020'],
					platform: 'neutral',
				})
				mergeCode = minifiedCode
			}
			catch {
				const chunks = await Promise.all(compileRes.map(async (module) => {
					const amdFormat = `modDefine('${module.path}', function(require, module, exports) {\n${module.code}\n});`
					const { code: minifiedCode } = await transform(amdFormat, {
						minify: true,
						target: ['es2020'],
						platform: 'neutral',
					})
					return minifiedCode
				}))
				mergeCode = chunks.join('')
			}
		}
		fs.writeFileSync(`${outputDir}/logic.js`, mergeCode)
	}
}

/**
 * 编译 js 文件
 */
async function compileJS(pages, root, mainCompileRes, progress, options = {}) {
	const prevCacheEnabled = logicCacheEnabled
	if (!options.preserveCache) {
		resolvedModuleIdCache.clear()
		jsAbsolutePathCache.clear()
		logicContentCache.clear()
	}
	logicCacheEnabled = true
	try {
		const compileRes = []
		const compiledPaths = new Set()
		if (Array.isArray(mainCompileRes)) {
			for (const item of mainCompileRes) {
				compiledPaths.add(item.path)
			}
		}
		const state = {
			compiledPaths,
			entryPaths: new Map(pages.filter(page => page.path).map(({ path }) => [normalizeModuleId(path), path])),
			pendingTransforms: [],
			skipPlainCjsTransform: !!options.skipPlainCjsTransform,
		}
		if (!root && !isMiniGame()) {
			state.entryPaths.set('/app', 'app')
			await buildJSByPath(root, { path: 'app' }, compileRes, mainCompileRes, false, new Set(), false, state)
		}

		for (const page of pages) {
			await buildJSByPath(root, page, compileRes, mainCompileRes, true, new Set(), false, state)
			progress.completedTasks++
		}

		if (state.pendingTransforms.length > 0) {
			await Promise.all(state.pendingTransforms)
		}

		return compileRes
	}
	finally {
		if (!options.preserveCache) {
			resolvedModuleIdCache.clear()
			jsAbsolutePathCache.clear()
			logicContentCache.clear()
		}
		logicCacheEnabled = prevCacheEnabled
	}
}

async function buildJSByPath(packageName, module, compileRes, mainCompileRes, addExtra, activePaths = new Set(), putMain = false, state = null) {
	const currentPath = module.path

	if (!currentPath) {
		// 业务逻辑不存在
		return
	}
	// Module cycles are valid dependency graphs. Stop only a back edge on the
	// current traversal path, without truncating a finite deep dependency chain.
	if (activePaths.has(currentPath)) {
		return
	}
	// 防止添加相同的 js
	if (state ? state.compiledPaths.has(module.path) : hasCompileInfo(module.path, compileRes, mainCompileRes)) {
		return
	}
	const compileInfo = {
		path: module.path,
		code: '',
		sourceFile: null,
	}

	const src = module.path.startsWith('/') ? module.path : `/${module.path}`
	const modulePath = getJSAbsolutePath(src)
	if (!modulePath) {
		console.warn('[logic]', `找不到模块文件: ${src}`)
		return
	}
	getDependencyGraph().addFile(currentPath, modulePath, 'logic')
	const diagnosticSource = modulePath.startsWith(getWorkPath())
		? modulePath.slice(getWorkPath().length)
		: src
	
	const sourceCode = state ? readLogicContent(modulePath) : getContentByPath(modulePath)
	const isTypeScript = modulePath.endsWith('.ts')

	// 记录源文件路径，用于 sourcemap
	if (enableSourcemap) {
		const workPath = getWorkPath()
		compileInfo.sourceFile = modulePath.startsWith(workPath)
			? modulePath.slice(workPath.length)
			: src
	}

	// 使用 oxc-parser 解析代码
	const parseResult = parseSync(modulePath, sourceCode, {
		sourceType: 'module',
		lang: isTypeScript ? 'ts' : 'js'
	})
	const ast = parseResult.program
	
	// 使用 MagicString 进行代码修改
	const s = new MagicString(sourceCode)

	// 构建 extraInfo 对象（使用 JSON 而不是 AST）
	const extraInfo = {
		path: module.path,
		configuredStyleIsolation: module.configuredStyleIsolation,
	}
	activePaths.add(currentPath)

	// https://developers.weixin.qq.com/miniprogram/dev/framework/custom-component/
	// 将 component 字段设为 true 可将这一组文件设为自定义组件
	if (module.component) {
		extraInfo.component = true
	}
	if (typeof module.pureDataPattern === 'string') {
		extraInfo.pureDataPattern = module.pureDataPattern
	}

	if (module.usingComponents) {
		const componentsObj = {}
		const allSubPackages = getAppConfigInfo().subPackages
		const graphDependencies = getDependencyGraph().getDirectDependencies(module.path, 'component')
		const componentDependencies = graphDependencies.length > 0
			? new Set(graphDependencies)
			: null

		for (const [name, path] of Object.entries(module.usingComponents)) {
			if (componentDependencies && !componentDependencies.has(path)) {
				continue
			}
			let toMainSubPackage = true
			if (packageName) {
				// 如果依赖的组件不在当前的分包，则跳过该组件的编译逻辑，保证分包代码的独立性
				// 考虑到路径可能是 'test/src' 这样的格式，使用前缀匹配而不是分割比较
				const normalizedPath = path.startsWith('/') ? path.substring(1) : path

				// 如果不属于任意分包则将逻辑移动到主包
				for (const subPackage of allSubPackages) {
					if (normalizedPath.startsWith(`${subPackage.root}/`)) {
						toMainSubPackage = false
						break
					}
				}
			}
			else {
				toMainSubPackage = false
			}

			const componentModule = getComponent(path)
			if (!componentModule) {
				continue
			}

			await buildJSByPath(packageName, componentModule, compileRes, mainCompileRes, true, activePaths, putMain || toMainSubPackage, state)

			componentsObj[name] = path
		}
		extraInfo.usingComponents = componentsObj
	}

	if (module.componentGenerics) {
		for (const genericDef of Object.values(module.componentGenerics)) {
			if (!genericDef?.default) continue
			const componentModule = getComponent(genericDef.default)
			if (!componentModule) continue
			await buildJSByPath(packageName, componentModule, compileRes, mainCompileRes, true, activePaths, putMain, state)
		}
	}

	// 如果需要添加 extraInfo，在代码开头注入
	if (addExtra) {
		const extraInfoCode = `globalThis.__extraInfo = ${JSON.stringify(extraInfo)};\n`
		if (enableSourcemap) {
			// 存到 compileInfo，在 modDefine header 中注入，避免影响 sourcemap 行号
			compileInfo.extraInfoCode = extraInfoCode
		} else {
			s.prepend(extraInfoCode)
		}
	}

	if (putMain) {
		mainCompileRes.push(compileInfo)
	}
	else {
		compileRes.push(compileInfo)
	}
	if (state) {
		state.compiledPaths.add(compileInfo.path)
	}

	// 收集需要修改的路径信息和依赖模块
	const pathReplacements = []
	const dynamicImports = []
	const dependenciesToProcess = []
	let hasEsmSyntax = false

	walk(ast, {
		enter(node, parent) {
			if (
				!hasEsmSyntax
				&& (
					node.type === 'ImportDeclaration'
					|| node.type === 'ExportNamedDeclaration'
					|| node.type === 'ExportDefaultDeclaration'
					|| node.type === 'ExportAllDeclaration'
					|| node.type === 'TSImportEqualsDeclaration'
					|| node.type === 'ImportExpression'
					|| node.type === 'MetaProperty'
				)
			) {
				hasEsmSyntax = true
			}

			if (node.type === 'ImportExpression') {
				const target = resolveDynamicImport(node, modulePath, currentPath, state?.entryPaths)
				if (target) {
					dynamicImports.push({ node, id: target.id })
					getDependencyGraph().addDependency(currentPath, target.id, 'logic')
					if (target.shouldProcess && !processedModules.has(packageName + target.id)) {
						dependenciesToProcess.push(target.id)
					}
					this.skip()
					return
				}
			}

			const wxMemberName = getWxMemberName(node)
			if (wxMemberName) {
				warnUnsupportedWxApi(
					wxMemberName,
					compileInfo.sourceFile || diagnosticSource,
					node.loc?.start?.line || getLineByIndex(sourceCode, node.start),
				)
			}

			if ((node.type === 'StringLiteral' || node.type === 'Literal') && isLocalAssetString(node.value)) {
				getDependencyGraph().addFile(
					currentPath,
					resolveAssetSourcePath(getWorkPath(), modulePath, node.value),
					'logic',
				)
				pathReplacements.push({
					start: node.start,
					end: node.end,
					newValue: collectAssets(getWorkPath(), modulePath, node.value, getTargetPath(), getAppId()),
				})
			}

			// 处理 require() 调用
			if (node.type === 'CallExpression') {
				// 检查是否是 require() 调用
				const isRequire = node.callee.type === 'Identifier' && node.callee.name === 'require'
				const isRequireProperty = node.callee.type === 'MemberExpression'
					&& node.callee.object?.type === 'Identifier'
					&& node.callee.object?.name === 'require'

				if (
					(isRequire || isRequireProperty)
					&& node.arguments.length > 0
					&& (node.arguments[0].type === 'StringLiteral' || node.arguments[0].type === 'Literal')
				) {
					const arg = node.arguments[0]
					const requirePath = arg.value

					if (requirePath) {
						const { id, shouldProcess } = resolveDependencyId(requirePath, modulePath, false)

						if (shouldProcess) {
							getDependencyGraph().addDependency(currentPath, id, 'logic')
							pathReplacements.push({
								start: arg.start,
								end: arg.end,
								newValue: id,
							})

							if (!processedModules.has(packageName + id)) {
								dependenciesToProcess.push(id)
							}
						}
					}
				}
			}

			// 处理 ES6 import 语句
			if (node.type === 'ImportDeclaration') {
				const importPath = node.source.value
				if (importPath) {
					const { id, shouldProcess } = resolveDependencyId(importPath, modulePath, true)

					if (shouldProcess) {
						getDependencyGraph().addDependency(currentPath, id, 'logic')
						pathReplacements.push({
							start: node.source.start,
							end: node.source.end,
							newValue: id,
						})

						if (!processedModules.has(packageName + id)) {
							dependenciesToProcess.push(id)
						}
					}
				}
			}

			// 处理 TypeScript import equals，如 import helper = require('./helper')
			if (
				node.type === 'TSImportEqualsDeclaration'
				&& node.moduleReference?.type === 'TSExternalModuleReference'
			) {
				const importPathNode = node.moduleReference.expression
				const importPath = importPathNode?.value
				if (importPath) {
					const { id, shouldProcess } = resolveDependencyId(importPath, modulePath, false)

					if (shouldProcess) {
						getDependencyGraph().addDependency(currentPath, id, 'logic')
						pathReplacements.push({
							start: importPathNode.start,
							end: importPathNode.end,
							newValue: id,
						})

						if (!processedModules.has(packageName + id)) {
							dependenciesToProcess.push(id)
						}
					}
				}
			}

			// 处理 re-export 语句，如 export * from './foo'
			// 这类语句不会出现在运行时 require 中，必须在这里提前收集依赖。
			if (
				(node.type === 'ExportAllDeclaration' || node.type === 'ExportNamedDeclaration')
				&& node.source
			) {
				const exportPath = node.source.value
				if (exportPath) {
					const { id, shouldProcess } = resolveDependencyId(exportPath, modulePath, true)

					if (shouldProcess) {
						getDependencyGraph().addDependency(currentPath, id, 'logic')
						pathReplacements.push({
							start: node.source.start,
							end: node.source.end,
							newValue: id,
						})

						if (!processedModules.has(packageName + id)) {
							dependenciesToProcess.push(id)
						}
					}
				}
			}
		}
	})

	// 处理所有依赖模块（异步）
	for (const depId of dependenciesToProcess) {
		await buildJSByPath(packageName, { path: depId }, compileRes, mainCompileRes, false, activePaths, putMain, state)
	}

	// 反向遍历修改，避免位置偏移
	for (const replacement of pathReplacements.reverse()) {
		s.overwrite(replacement.start, replacement.end, JSON.stringify(replacement.newValue))
	}

	const importLoader = dynamicImports.length > 0 ? getImportLoaderName(ast) : null
	for (const { node, id } of dynamicImports) {
		s.overwrite(node.start, node.end, `${importLoader}(${JSON.stringify(id)})`)
	}

	const modifiedCode = s.toString()
	const canSkipEsbuildTransform = Boolean(
		state?.skipPlainCjsTransform
		&& !isTypeScript
		&& !hasEsmSyntax
		&& !enableSourcemap
		&& !(parseResult.errors && parseResult.errors.length > 0),
	)

	if (canSkipEsbuildTransform) {
		compileInfo.code = modifiedCode
	}
	else {
		let preEsbuildMap = null
		if (enableSourcemap && compileInfo.sourceFile) {
			const generatedMap = JSON.parse(s.generateMap({
				file: compileInfo.sourceFile,
				source: compileInfo.sourceFile,
				includeContent: true,
				hires: true,
			}).toString())
			generatedMap.file = compileInfo.sourceFile
			generatedMap.sources = [compileInfo.sourceFile]
			generatedMap.sourcesContent = [sourceCode]
			preEsbuildMap = JSON.stringify(generatedMap)
		}

		// 使用 esbuild 进行 CommonJS / TS 转换（多个模块并发提交给 esbuild）
		const esbuildOpts = {
			format: 'cjs',
			target: 'es2020',
			platform: 'neutral',
			loader: isTypeScript ? 'ts' : 'js',
		}
		if (importLoader) {
			// The banner binds the factory's loader before any business code runs.
			// Preserve the directive prologue before adding the generated declaration.
			const directives = []
			for (const statement of ast.body) {
				if (statement.directive === undefined) break
				directives.push(`${statement.expression.raw};`)
			}
			if (compileInfo.extraInfoCode) {
				// In mapped bundles this line normally lives before module.code. Move
				// it behind the directives so it does not disable strict mode.
				directives.push(compileInfo.extraInfoCode.trimEnd())
				delete compileInfo.extraInfoCode
			}
			esbuildOpts.banner = [...directives, `const ${importLoader} = require.import;`].join('\n')
		}
		/*
		 * 当前 sourcemap 会串联 MagicString 和 esbuild 两步 map：
		 * - JS / TS 都先经过 MagicString 路径重写，再交给 esbuild 生成 map
		 * - 这样可避免 TS 先被 transpile 成 JS 后再伪装为 .ts 输出 sourcemap
		 * - bundle 阶段只做 modDefine 包裹和模块拼接，因此 sourcemap 模式会跳过最终 minify
		 */
		if (enableSourcemap && compileInfo.sourceFile) {
			esbuildOpts.sourcemap = true
			esbuildOpts.sourcefile = compileInfo.sourceFile
			esbuildOpts.sourcesContent = true
		}

		const runTransform = async () => {
			try {
				const esbuildResult = await transform(modifiedCode, esbuildOpts)
				if (enableSourcemap && esbuildResult.map) {
					compileInfo.map = preEsbuildMap
						? remapSourcemap(esbuildResult.map, preEsbuildMap)
						: esbuildResult.map
				}
				compileInfo.code = esbuildResult.code
			}
			catch (error) {
				if (importLoader) throw error
				console.error(`[logic] esbuild 转换失败 ${modulePath}:`, error.message)
				// 如果 esbuild 转换失败，使用路径改写后的源码
				compileInfo.code = modifiedCode
			}
		}

		if (state) {
			state.pendingTransforms.push(runTransform())
		}
		else {
			await runTransform()
		}
	}
	
	// 将当前模块标记为已处理
	processedModules.add(packageName + currentPath)
	activePaths.delete(currentPath)
}

function isLocalAssetString(value) {
	return typeof value === 'string'
		&& !value.startsWith('http')
		&& !value.startsWith('//')
		&& (value.startsWith('/') || value.startsWith('./') || value.startsWith('../'))
		&& isCollectableImageAsset(value)
}

function getImportLoaderName(ast) {
	const identifiers = new Set()
	walk(ast, {
		enter(node) {
			if (node.type === 'Identifier') identifiers.add(node.name)
		},
	})
	let name = '__diminaImport'
	while (identifiers.has(name)) name += '_'
	return name
}

function getSubpackageRoot(id) {
	const path = id.replace(/^\/+/, '')
	let matched = ''
	for (const { root } of getAppConfigInfo().subPackages || []) {
		const prefix = `${root.replace(/^\/+|\/+$/g, '')}/`
		if (prefix.length > matched.length && path.startsWith(prefix)) matched = prefix
	}
	return matched
}

function resolveDynamicImport(node, modulePath, importer, entryPaths) {
	if (node.phase || node.options) return null
	const { source } = node
	const specifier = source.type === 'TemplateLiteral' && source.expressions.length === 0
		? source.quasis[0].value.cooked
		: source.value
	if (typeof specifier !== 'string' || /[?#]/.test(specifier)) return null
	const isRelative = specifier.startsWith('./') || specifier.startsWith('../')
	const isProjectAbsolute = specifier.startsWith('/') && !specifier.startsWith('//')
	if (!isRelative && !isProjectAbsolute) return null

	const workPath = getWorkPath()
	const absolutePath = isRelative ? resolve(modulePath, '..', specifier) : resolve(workPath, `.${specifier}`)
	const relativePath = relative(workPath, absolutePath)
	if (relativePath === '..' || relativePath.startsWith(`..${sep}`)) return null
	const candidate = normalizeModuleId(relativePath)
	const existing = resolveModuleIdToExistingPath(candidate)
	const extension = extname(specifier)
	// Leave host URLs and other asset types to the platform. A missing relative
	// JS/TS module still follows the Dimina loader's asynchronous rejection path.
	if (!existing && (!isRelative || (extension && extension !== '.js' && extension !== '.ts'))) return null
	const entry = existing && (entryPaths?.get(candidate) || entryPaths?.get(existing))
	const id = entry || existing || candidate
	if (getSubpackageRoot(id) !== getSubpackageRoot(importer)) {
		throw new Error(`[logic] ${importer}: import(${JSON.stringify(specifier)}) 跨分包动态导入暂不支持`)
	}
	// Entry factories are compiled with their Page/App metadata by their
	// own build path. Do not register a second factory under a utility ID.
	return { id, shouldProcess: Boolean(existing && !entry) }
}

function getLineByIndex(content, index) {
	if (typeof index !== 'number' || index < 0) {
		return null
	}

	let line = 1
	for (let i = 0; i < index; i++) {
		if (content.charCodeAt(i) === 10) {
			line++
		}
	}
	return line
}

/**
 * 获取 JavaScript 或 TypeScript 文件的绝对路径
 * @param {string} modulePath - 模块路径
 * @returns {string|null} - 文件的绝对路径，如果找不到则返回 null
 */
function getJSAbsolutePath(modulePath) {
	const workPath = getWorkPath()
	const cacheKey = `${workPath}\0${modulePath}`
	if (logicCacheEnabled && jsAbsolutePathCache.has(cacheKey)) {
		return jsAbsolutePathCache.get(cacheKey)
	}
	const resolvedModuleId = resolveModuleIdToExistingPath(modulePath)
	if (!resolvedModuleId) {
		if (logicCacheEnabled) jsAbsolutePathCache.set(cacheKey, null)
		return null
	}

	const fileTypes = ['.js', '.ts']
	for (const ext of fileTypes) {
		const fullPath = `${workPath}${resolvedModuleId}${ext}`
		if (fs.existsSync(fullPath)) {
			if (logicCacheEnabled) jsAbsolutePathCache.set(cacheKey, fullPath)
			return fullPath
		}
	}

	if (logicCacheEnabled) jsAbsolutePathCache.set(cacheKey, null)
	return null
}

function resolveDependencyId(specifier, modulePath, allowAbsolute) {
	if (!specifier) {
		return { id: specifier, shouldProcess: false }
	}

	if (specifier.startsWith('miniprogram_npm/')) {
		return resolveLocalDependency(normalizeModuleId(`/${specifier}`))
	}

	if (specifier.startsWith('./') || specifier.startsWith('../')) {
		return resolveLocalDependency(resolveRelativeModuleId(specifier, modulePath))
	}

	if (specifier.startsWith('/')) {
		const id = allowAbsolute ? normalizeModuleId(specifier) : resolveRelativeModuleId(specifier, modulePath)
		return resolveLocalDependency(id)
	}

	const aliasResolved = resolveAppAlias(specifier)
	if (aliasResolved) {
		return resolveLocalDependency(normalizeModuleId(aliasResolved))
	}

	if (specifier.startsWith('@') || isBareModuleSpecifier(specifier)) {
		const npmModuleId = resolveNpmModuleId(specifier, modulePath)
		if (npmModuleId) {
			return {
				id: npmModuleId,
				shouldProcess: true,
			}
		}

		const siblingModuleId = resolveBareSiblingModuleId(specifier, modulePath)
		return {
			id: siblingModuleId || specifier,
			shouldProcess: Boolean(siblingModuleId),
		}
	}

	return { id: specifier, shouldProcess: false }
}

function resolveLocalDependency(id) {
	return { id: resolveModuleIdToExistingPath(id) || id, shouldProcess: true }
}

function isBareModuleSpecifier(specifier) {
	return !specifier.startsWith('.') && !specifier.startsWith('/')
}

function resolveRelativeModuleId(specifier, modulePath) {
	const requireFullPath = resolve(modulePath, `../${specifier}`)
	const relativeId = requireFullPath.split(`${getWorkPath()}${sep}`)[1]
	return normalizeModuleId(relativeId)
}

function resolveBareSiblingModuleId(specifier, modulePath) {
	const siblingModuleId = resolveRelativeModuleId(`./${specifier}`, modulePath)
	return resolveModuleIdToExistingPath(siblingModuleId)
}

function normalizeModuleId(moduleId) {
	let normalized = moduleId.replace(/\.(js|ts)$/, '').replace(/\\/g, '/')
	if (!normalized.startsWith('/')) {
		normalized = `/${normalized}`
	}
	return normalized
}

function resolveNpmModuleId(specifier, modulePath) {
	const npmResolver = getNpmResolver()
	if (!npmResolver) {
		return null
	}
	return npmResolver.resolveScriptModule(specifier, modulePath, resolveModuleIdToExistingPath)
}

function resolveModuleIdToExistingPath(moduleId) {
	const normalizedModuleId = normalizeModuleId(moduleId)
	const workPath = getWorkPath()
	const cacheKey = `${workPath}\0${normalizedModuleId}`
	if (logicCacheEnabled && resolvedModuleIdCache.has(cacheKey)) {
		return resolvedModuleIdCache.get(cacheKey)
	}

	for (const ext of ['.js', '.ts']) {
		if (fs.existsSync(`${workPath}${normalizedModuleId}${ext}`)) {
			if (logicCacheEnabled) resolvedModuleIdCache.set(cacheKey, normalizedModuleId)
			return normalizedModuleId
		}
	}

	for (const ext of ['.js', '.ts']) {
		if (fs.existsSync(`${workPath}${normalizedModuleId}/index${ext}`)) {
			const resolved = `${normalizedModuleId}/index`
			if (logicCacheEnabled) resolvedModuleIdCache.set(cacheKey, resolved)
			return resolved
		}
	}

	const packageJsonPath = `${workPath}${normalizedModuleId}/package.json`
	if (fs.existsSync(packageJsonPath)) {
		try {
			const packageInfo = JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8'))
			for (const entryField of ['miniprogram', 'main']) {
				if (typeof packageInfo[entryField] === 'string' && packageInfo[entryField]) {
					const entryModuleId = normalizeModuleId(resolve(normalizedModuleId, packageInfo[entryField]))
					const resolvedEntry = resolveModuleIdToExistingPath(entryModuleId)
					if (resolvedEntry) {
						if (logicCacheEnabled) resolvedModuleIdCache.set(cacheKey, resolvedEntry)
						return resolvedEntry
					}
				}
			}
		}
		catch (error) {
			console.warn('[logic]', `解析 package.json 失败: ${packageJsonPath}`, error.message)
		}
	}

	if (logicCacheEnabled) resolvedModuleIdCache.set(cacheKey, null)
	return null
}

export { compileJS, buildJSByPath }
