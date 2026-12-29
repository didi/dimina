import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isMainThread, parentPort } from 'node:worker_threads'
import { compileStyle } from '@vue/compiler-sfc'
import autoprefixer from 'autoprefixer'
import { transform } from 'esbuild'
import postcss from 'postcss'
import selectorParser from 'postcss-selector-parser'
import { SourceMapConsumer } from 'source-map-js'
import { decodeCssUrl, replaceCssUrlFunctions } from '../../../common/src/core/package-assets.js'
import { getRpxReferenceValues, replaceRpxLengths, APP_RPX_VALUES_PROPERTY, PAGE_RPX_VALUES_PROPERTY, rpxReference } from '../../../common/src/core/rpx.js'
import { collectAssets, isCollectableImageAsset, resetAssetCache, resolveAssetSourcePath, tagWhiteList } from '../common/utils.js'
import { getAppId, getComponent, getContentByPath, getDependencyGraph, getStyleExts, getTargetPath, getWorkPath, resetStoreInfo } from '../env.js'
import { concatSourcemap, createLineSourcemap, remapSourcemap } from './sourcemap.js'

const compileRes = new Map()
const scopedTemplateCache = new Map()
const stylePathCache = new Map()
const styleContentCache = new Map()
const builtInTagNames = new Set(tagWhiteList)
const autoprefixerPlugin = autoprefixer({ overrideBrowserslist: ['cover 99.5%'] })
const SCOPED_TEMPLATE_PLACEHOLDER = '__DIMINA_SCOPE_ID__'
const EXTERNAL_SCOPE_ATTRIBUTE = 'data-dd-external-class-scope'
const SIMPLE_ATTR_VALUE_PATTERN = /^[A-Za-z_-][\w-]*$/
const STYLE_IMPORT_PLACEHOLDER_PATTERN = /@dimina-style-import\s+(\d+)\s*;?/g
const MAX_STYLE_PAGE_CONCURRENCY = 16
let cssnanoLoader
let lessLoader
let sassLoader

function clearStyleCaches() {
	compileRes.clear()
	scopedTemplateCache.clear()
	stylePathCache.clear()
	styleContentCache.clear()
}

function readStyleContent(absolutePath) {
	if (styleContentCache.has(absolutePath)) {
		return styleContentCache.get(absolutePath)
	}
	const content = getContentByPath(absolutePath)
	styleContentCache.set(absolutePath, content)
	return content
}

function loadCssnano() {
	cssnanoLoader ||= import('cssnano').then(module => module.default)
	return cssnanoLoader
}

function loadLess() {
	lessLoader ||= import('less').then(module => module.default)
	return lessLoader
}

function loadSass() {
	sassLoader ||= import('sass')
	return sassLoader
}

// Sass 2 passes unknown functions through as CSS. Let Sass resolve user-defined
// functions first and report the original call site, including imported modules.
const sassMigrationFunctions = {
	'lighten($args...)'() {
		throw new Error('Sass 2 已移除 lighten()。请使用 @use "sass:color" 和 color.adjust($color, $lightness: $amount) 调亮颜色。')
	},
	'darken($args...)'() {
		throw new Error('Sass 2 已移除 darken()。请使用 @use "sass:color" 和 color.adjust($color, $lightness: -$amount) 调暗颜色。')
	},
}

// Check the evaluated declaration, where Sass 2 has turned division into a
// slash-separated list. Only check properties that cannot accept such lists.
const dimensionProperties = new Set([
	'width', 'height', 'min-width', 'min-height', 'max-width', 'max-height',
	'inline-size', 'block-size', 'min-inline-size', 'min-block-size', 'max-inline-size', 'max-block-size',
	'top', 'right', 'bottom', 'left', 'gap', 'row-gap', 'column-gap', 'flex-basis',
	'font-size', 'line-height', 'letter-spacing', 'word-spacing', 'text-indent',
])

function checkSassDivision(declaration, sourceMap, absolutePath) {
	const { prop, value } = declaration
	if (!value.includes('/')) return
	if (!dimensionProperties.has(prop.toLowerCase()) && !/^(?:margin|padding|inset)(?:-|$)/i.test(prop)) return
	// PostCSS ignores separators inside functions, quoted strings and comments.
	if (postcss.list.split(value, ['/'], false).length < 2) return

	const { line, column } = declaration.source.start
	const origin = new SourceMapConsumer(sourceMap).originalPositionFor({ line, column: column - 1 })
	const file = origin.source?.startsWith('file:') ? fileURLToPath(origin.source) : absolutePath
	throw createStyleCompileError('preprocess', file, {
		line: origin.line ?? line,
		column: origin.column == null ? column : origin.column + 1,
		message: `Sass 2 将 ${prop} 中的 / 解释为列表分隔符。编译时除法请使用 @use "sass:math" 和 math.div($a, $b)，CSS 计算请使用 calc()。`,
	})
}

if (!isMainThread) {
	parentPort.on('message', async ({ pages, storeInfo, sourcemap }) => {
		try {
			resetAssetCache(storeInfo.imageAssets)
			clearStyleCaches()
			resetStoreInfo(storeInfo)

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

			await compileSS(pages.mainPages, null, progress, { sourcemap, preserveCache: true })

			for (const [root, subPages] of Object.entries(pages.subPages)) {
				await compileSS(subPages.info, root, progress, { sourcemap, preserveCache: true })
			}

			// Worker 任务完成后清理缓存，释放内存
			clearStyleCaches()

			parentPort.postMessage({
				success: true,
				dependencyGraph: getDependencyGraph().toJSON(),
			})
		}
		catch (error) {
			// 错误时也清理缓存
			clearStyleCaches()

			parentPort.postMessage({
				success: false,
				error: {
					message: error.message,
					stack: error.stack,
					name: error.name,
					file: error.file,
					line: error.line,
					column: error.column,
					stage: error.stage,
				}
			})
		}
	})
}

/**
 *  编译样式文件
 */
async function compileSS(pages, root, progress, options = {}) {
	if (!options.preserveCache) {
		clearStyleCaches()
	}
	const outputDir = root
		? `${getTargetPath()}/${root}`
		: `${getTargetPath()}/main`
	if (pages.length > 0 && !fs.existsSync(outputDir)) {
		fs.mkdirSync(outputDir, { recursive: true })
	}
	// External CSS resolves URLs relative to its own file, including in nested
	// subpackages. A shared import can therefore compile differently per directory.
	const assetDir = path.relative(outputDir, path.join(getTargetPath(), 'main/static')).split(path.sep).join('/')
	const styleOptions = { ...options, assetDir }

	// Compile pages in bounded concurrent batches so esbuild CSS minification overlaps
	// with PostCSS work while keeping peak memory bounded on large projects.
	for (let offset = 0; offset < pages.length; offset += MAX_STYLE_PAGE_CONCURRENCY) {
		const batch = pages.slice(offset, offset + MAX_STYLE_PAGE_CONCURRENCY)
		const pageCompileJobs = batch.map(page => ({
			page,
			promise: buildCompileCss(page, new Set(), styleOptions),
		}))

		// Attach noop catch handlers while awaiting in order so an early failure in a
		// later page never causes an unhandled rejection before its await runs.
		for (const job of pageCompileJobs) {
			job.promise.catch(() => {})
		}

		for (const { page, promise } of pageCompileJobs) {
			const result = await promise
			const property = !root && page.path === 'app' ? APP_RPX_VALUES_PROPERTY : PAGE_RPX_VALUES_PROPERTY
			const values = ['enabled', ...getRpxReferenceValues(result.code)].join(' ')
			let code = `${result.code}\n:root{${property}:${values}}`
			const filename = `${page.path.replace(/\//g, '_')}`

			if (options.sourcemap) {
				const mapFileName = `${filename}.css.map`
				const map = JSON.parse(result.map)
				map.file = `${filename}.css`
				code += `\n/*# sourceMappingURL=${mapFileName} */\n`
				fs.writeFileSync(`${outputDir}/${mapFileName}`, JSON.stringify(map))
			}
			fs.writeFileSync(`${outputDir}/${filename}.css`, code)

			progress.completedTasks++
		}
	}
}

async function buildCompileCss(module, compiledPaths = new Set(), options = {}) {
	const orderedModules = []
	const pendingModules = [module]

	while (pendingModules.length > 0) {
		const currentModule = pendingModules.pop()
		const currentPath = currentModule.path || currentModule.absolutePath

		// A component stylesheet only needs to be emitted once per page traversal.
		// Mark it before visiting children so self and mutual references close
		// naturally without a fixed depth limit.
		if (compiledPaths.has(currentPath)) {
			continue
		}
		compiledPaths.add(currentPath)
		orderedModules.push(currentModule)

		// Preserve the original depth-first, declaration-order traversal while
		// using an explicit stack instead of the JavaScript call stack.
		const graphDependencies = getDependencyGraph().getDirectDependencies(currentPath, 'component')
		const componentPaths = graphDependencies.length > 0
			? graphDependencies
			: Object.values(currentModule.usingComponents || {})
		for (let index = componentPaths.length - 1; index >= 0; index--) {
			const componentModule = getComponent(componentPaths[index])
			if (componentModule) {
				pendingModules.push(componentModule)
			}
		}
	}

	const results = await Promise.all(orderedModules.map(currentModule => enhanceCSS(currentModule, options)))
	const chunks = results.filter(result => result.code)

	if (options.sourcemap) {
		const { code, sourcemap: map } = concatSourcemap(chunks)
		return { code, map }
	}
	return { code: chunks.map(chunk => chunk.code).join(''), map: null }
}

function createExternalScopeAttribute(scopeAttribute) {
	const attribute = selectorParser.attribute({ attribute: EXTERNAL_SCOPE_ATTRIBUTE, operator: '~=' })
	attribute.setValue(scopeAttribute, { quoteMark: SIMPLE_ATTR_VALUE_PATTERN.test(scopeAttribute) ? null : '"' })
	return attribute
}

function boostSimpleSelector(selector, scopeToken, externalToken) {
	// Simple selectors have no nested or escaped commas. Keep the common
	// class-only path free of selector parsing and AST cloning.
	const boostedParts = []
	for (const part of selector.split(',')) {
		const index = part.lastIndexOf(scopeToken)
		if (index === -1) continue
		const end = index + scopeToken.length
		boostedParts.push(part.slice(0, end) + externalToken + part.slice(end))
	}
	return boostedParts.length > 0 ? `${selector},${boostedParts.join(',')}` : selector
}

function tagResetScope(tag, scopeAttribute) {
	const scope = tag.next()
	if (scope?.type !== 'attribute' || scope.attribute !== scopeAttribute || scope.operator) return
	// Keep the usual scope weight on mixed selectors so .group button still beats .item.
	const tagOnly = tag.parent.nodes.every(node =>
		node === scope || node.type === 'tag' || node.type === 'combinator'
		|| node.type === 'universal' || selectorParser.isPseudoElement(node),
	)
	if (tagOnly) return scope
}

function transformScopedSelector(selector, scopeAttribute) {
	// Vue must scope the original tags first. Scoping :where() instead can
	// put [data-v-*] inside it or on an ancestor instead of the target.
	const tags = []
	const boostedParts = []
	const selectors = selectorParser().astSync(selector)
	selectors.each((part) => {
		let scope
		part.walkAttributes((attr) => {
			if (attr.attribute === scopeAttribute && !attr.operator) scope = attr
		})
		const target = scope?.prev()
		const bareTag = target?.type === 'tag' && builtInTagNames.has(target.value)
		part.walkTags((tag) => {
			if (!builtInTagNames.has(tag.value)) return
			tags.push({ tag, name: tag.value, scope: tagResetScope(tag, scopeAttribute) })
			tag.value = `.dd-${tag.value}`
		})
		// A tag reset must not outrank a component class on an external-class root.
		if (scope && !bareTag) boostedParts.push([part, scope])
	})

	function serialize() {
		const parts = [selectors.toString()]
		for (const [part, scope] of boostedParts) {
			const external = createExternalScopeAttribute(scopeAttribute)
			scope.parent.insertAfter(scope, external)
			parts.push(part.toString())
			external.remove()
		}
		return parts.join(',')
	}

	// Older WebViews discard a whole selector list containing :where() or :is().
	const fallback = tags.length ? serialize() : undefined
	// WebView 83 counts :-webkit-any() as one class regardless of its arguments.
	// Keep the original fallback for engines that don't implement the prefixed selector.
	let hasReset = false
	for (const { tag, scope } of tags) {
		if (!scope) continue
		tag.value = `:-webkit-any(${tag.value}${scope})`
		scope.remove()
		hasReset = true
	}
	const webkit = hasReset ? serialize() : undefined
	for (const { tag, name, scope } of tags) {
		// Match the scoped tag at zero weight and add one type selector's weight.
		tag.value = `:where(.dd-${name}${scope || ''}):is(*,${name})`
	}
	return { selector: serialize(), fallback, webkit }
}

function createExternalClassPlugin(moduleId) {
	const scopeAttribute = moduleId ? `data-v-${moduleId}` : ''
	const scopeToken = `[${scopeAttribute}]`
	const externalToken = moduleId ? createExternalScopeAttribute(scopeAttribute).toString() : ''
	const processedRules = new WeakSet()
	function fallbackRule(rule, selector) {
		const copy = rule.clone({ selector })
		processedRules.add(copy)
		return copy
	}
	const supports = params => postcss.atRule({ name: 'supports', params })
	return {
		postcssPlugin: 'dimina-external-class',
		Rule(rule) {
			// PostCSS visits clones through a proxy. Track the underlying node so the
			// legacy .dd-* fallback never gets boosted a second time as a user class.
			if (processedRules.has(rule.proxyOf)) return
			processedRules.add(rule.proxyOf)
			if (isPureNonTagSelector(rule.selector, scopeToken)) {
				if (moduleId && rule.selector.includes(scopeToken)) {
					rule.selector = boostSimpleSelector(rule.selector, scopeToken, externalToken)
				}
				return
			}
			const { selector, fallback, webkit } = transformScopedSelector(rule.selector, scopeAttribute)
			if (fallback) {
				const legacy = fallbackRule(rule, fallback)
				const block = supports('not selector(:where(*):is(*))')
				if (webkit) {
					block.append(supports('selector(:-webkit-any(*))').append(fallbackRule(rule, webkit)))
					block.append(supports('not selector(:-webkit-any(*))').append(legacy))
				}
				else block.append(legacy)
				rule.before(block)
			}
			rule.selector = selector
		},
	}
}

function boostExternalClassSelectors(cssCode, moduleId) {
	if (!moduleId || !cssCode) {
		return cssCode
	}

	return postcss([createExternalClassPlugin(moduleId)])
		.process(cssCode, { from: undefined }).css
}

function getStyleSourcePath(absolutePath) {
	const workPath = getWorkPath()
	if (absolutePath === workPath || absolutePath.startsWith(`${workPath}${path.sep}`)) {
		return `/${path.relative(workPath, absolutePath).split(path.sep).join('/')}`
	}
	return absolutePath.split(path.sep).join('/')
}

function createStyleCompileError(stage, absolutePath, cause) {
	if (cause?.name === 'StyleCompileError') {
		return cause
	}

	const start = cause?.postcssNode?.source?.start
	const line = cause?.line ?? start?.line ?? (Number.isInteger(cause?.span?.start?.line) ? cause.span.start.line + 1 : undefined)
	const column = cause?.column ?? start?.column ?? (Number.isInteger(cause?.span?.start?.column) ? cause.span.start.column + 1 : undefined)
	const file = getStyleSourcePath(absolutePath)
	const location = line == null
		? file
		: `${file}:${line}${column == null ? '' : `:${column}`}`
	const reason = cause?.reason || cause?.sassMessage || cause?.message || String(cause)
	const error = new Error(`[style:${stage}] ${location} ${reason}`, { cause })
	error.name = 'StyleCompileError'
	error.file = file
	error.line = line
	error.column = column
	error.stage = stage
	return error
}

function normalizePreprocessorMap(inputMap, absolutePath, inputCSS) {
	const map = typeof inputMap === 'string' ? JSON.parse(inputMap) : structuredClone(inputMap)
	const sourcePaths = map.sources.map((source) => {
		let resolvedPath = source
		if (source.startsWith('file:')) {
			resolvedPath = fileURLToPath(source)
		}
		else if (!path.isAbsolute(source)) {
			resolvedPath = path.resolve(path.dirname(absolutePath), source)
		}
		return resolvedPath
	})

	map.sources = sourcePaths.map(getStyleSourcePath)
	map.sourcesContent = map.sources.map((_, index) => {
		if (sourcePaths[index] === absolutePath) {
			return inputCSS
		}
		return map.sourcesContent?.[index] ?? null
	})
	return map
}

function getPostcssMapOptions(sourcemap, prev) {
	if (!sourcemap) {
		return false
	}
	return {
		inline: false,
		annotation: false,
		sourcesContent: true,
		prev,
	}
}

function isIdentStart(code) {
	return (code >= 65 && code <= 90)
		|| (code >= 97 && code <= 122)
		|| code === 95
		|| code === 45
}

function isIdentChar(code) {
	return isIdentStart(code) || (code >= 48 && code <= 57)
}

/**
 * Fast-path check for syntactically valid selectors containing only `.class`,
 * `#id`, the scope attribute, `:pseudo`/`::pseudo` (without arguments), and combinators
 * (` `, `>`, `+`, `~`, `,`). Such selectors cannot contain a built-in tag name
 * or trigger a selector syntax error, so postcss-selector-parser can be skipped.
 */
function isPureNonTagSelector(selector, scopeToken) {
	const len = selector.length
	let i = 0
	let expectCompound = true

	while (i < len) {
		const ch = selector.charCodeAt(i)
		if (ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 12) {
			i++
			continue
		}
		if (ch === 44 || ch === 62 || ch === 43 || ch === 126) {
			if (expectCompound) return false
			expectCompound = true
			i++
			continue
		}
		if (ch === 46 || ch === 35) {
			i++
			if (i >= len || !isIdentStart(selector.charCodeAt(i))) return false
			i++
			while (i < len && isIdentChar(selector.charCodeAt(i))) i++
			expectCompound = false
			continue
		}
		if (ch === 91 && selector.startsWith(scopeToken, i)) {
			i += scopeToken.length
			expectCompound = false
			continue
		}
		if (ch === 58) {
			i++
			if (i < len && selector.charCodeAt(i) === 58) i++
			if (i >= len || !isIdentStart(selector.charCodeAt(i))) return false
			i++
			while (i < len && isIdentChar(selector.charCodeAt(i))) i++
			expectCompound = false
			continue
		}
		return false
	}

	return !expectCompound
}

function createStyleTransformPlugin(module, absolutePath, importResults, options, sassSourceMap) {
	const processedNodes = new WeakSet()
	return {
		postcssPlugin: 'dimina-style-transform',
		Once(root) {
			if (sassSourceMap) {
				root.walkDecls(declaration => checkSassDivision(declaration, sassSourceMap, absolutePath))
			}
		},
		AtRule(node) {
			if (node.name !== 'import') {
				return
			}

			const importPath = node.params.replace(/^['"]|['"]$/g, '')
			const importFullPath = resolveStyleImportPath(absolutePath, importPath)
			// Keep an import placeholder in the rule stream until its compilation completes.
			// Hoisting every import would change WXSS cascade order.
			node.name = 'dimina-style-import'
			node.params = String(importResults.length)
			importResults.push(buildCompileCss({
				absolutePath: importFullPath,
				id: module.id,
				ownerPath: module.ownerPath || module.path,
				isImport: true,
			}, new Set(), options))
		},
		Rule(rule) {
			if (processedNodes.has(rule)) {
				return
			}
			processedNodes.add(rule)

			if (rule.selector.includes('::v-deep')) {
				rule.selector = rule.selector.replace(/::v-deep\s+(\S[^{]*)/g, ':deep($1)')
			}

			if (rule.selector.includes(':host')) {
				rule.selector = processHostSelector(rule.selector, module.id)
			}
		},
		Comment(comment) {
			comment.remove()
		},
		Declaration(declaration) {
			// PostCSS revisits changed declarations. A compiled URL is not another source file.
			if (/url\(/i.test(declaration.value) && !processedNodes.has(declaration)) {
				processedNodes.add(declaration)
				declaration.value = normalizeCssUrlValue(
					declaration.value,
					absolutePath,
					module.ownerPath || module.path,
					options.collectedFiles,
					options.assetDir,
				)
			}
			if (/rpx/i.test(declaration.value)) {
				declaration.value = replaceRpxLengths(declaration.value, rpxReference)
			}
		},
	}
}

function recordStyleFiles(graphOwnerPath, collectedFiles, parentCollectedFiles) {
	if (!collectedFiles) {
		return
	}
	const graph = graphOwnerPath ? getDependencyGraph() : null
	for (const file of collectedFiles) {
		if (graph) {
			graph.addFile(graphOwnerPath, file, 'style')
		}
		if (parentCollectedFiles) {
			parentCollectedFiles.add(file)
		}
	}
}

async function enhanceCSS(module, options = {}) {
	const absolutePath = module.absolutePath ? module.absolutePath : getAbsolutePath(module.path)
	if (!absolutePath) {
		// 样式文件不存在
		return { code: '', map: null }
	}
	const importPaths = options.importPaths || new Set()
	if (importPaths.has(absolutePath)) {
		throw createStyleCompileError('import', absolutePath, new Error('A WXSS file cannot import itself, directly or indirectly'))
	}
	const graphOwnerPath = module.ownerPath || module.path
	if (graphOwnerPath) {
		getDependencyGraph().addFile(graphOwnerPath, absolutePath, 'style')
	}
	if (options.collectedFiles) {
		options.collectedFiles.add(absolutePath)
	}

	const inputCSS = readStyleContent(absolutePath)
	if (!inputCSS) {
		return { code: '', map: null }
	}

	// Imported stylesheets (e.g. theme/common WXSS) are often shared by dozens of
	// components with different scope ids. In plain mode without `:host`, compile
	// once with a placeholder scope id and instantiate per caller via string replace.
	const canUseScopedTemplate = Boolean(
		module.isImport
		&& module.id
		&& !options.sourcemap
		&& !inputCSS.includes(':host')
		&& !inputCSS.includes(SCOPED_TEMPLATE_PLACEHOLDER),
	)
	const styleKey = `${options.assetDir}::${absolutePath}`
	if (canUseScopedTemplate) {
		let templatePromise = scopedTemplateCache.get(styleKey)
		if (!templatePromise) {
			const templateFiles = new Set([absolutePath])
			const templateModule = {
				...module,
				id: SCOPED_TEMPLATE_PLACEHOLDER,
				ownerPath: null,
			}
			const templateOptions = {
				...options,
				importPaths: new Set(importPaths).add(absolutePath),
				collectedFiles: templateFiles,
			}
			templatePromise = compileStyleFile(templateModule, absolutePath, inputCSS, templateOptions)
				.then(compiled => ({
					code: compiled.code,
					files: templateFiles,
					hasHost: compiled.code.includes('data-dd-style-host'),
				}))
			scopedTemplateCache.set(styleKey, templatePromise)
			templatePromise.catch(() => {
				if (scopedTemplateCache.get(styleKey) === templatePromise) {
					scopedTemplateCache.delete(styleKey)
				}
			})
		}
		const templateEntry = await templatePromise
		if (!templateEntry.hasHost) {
			recordStyleFiles(graphOwnerPath, templateEntry.files, options.collectedFiles)
			return {
				code: module.id === SCOPED_TEMPLATE_PLACEHOLDER
					? templateEntry.code
					: templateEntry.code.replaceAll(SCOPED_TEMPLATE_PLACEHOLDER, () => module.id),
				map: null,
			}
		}
	}

	const cacheKey = `${styleKey}::${module.id || ''}::${options.sourcemap ? 'map' : 'plain'}`
	let pending = compileRes.get(cacheKey)
	if (!pending) {
		const localFiles = new Set([absolutePath])
		const childOptions = {
			...options,
			importPaths: new Set(importPaths).add(absolutePath),
			collectedFiles: localFiles,
		}
		pending = compileStyleFile(module, absolutePath, inputCSS, childOptions)
			.then(compiled => ({ ...compiled, files: localFiles }))
		compileRes.set(cacheKey, pending)
		pending.catch(() => {
			if (compileRes.get(cacheKey) === pending) {
				compileRes.delete(cacheKey)
			}
		})
	}
	const entry = await pending
	recordStyleFiles(graphOwnerPath, entry.files, options.collectedFiles)
	return { code: entry.code, map: entry.map }
}

async function compileStyleFile(module, absolutePath, inputCSS, childOptions) {
	// 预处理器编译
	const ext = path.extname(absolutePath).toLowerCase()
	let processedCSS = ['.less', '.scss', '.sass'].includes(ext)
		? normalizeRootStyleImports(inputCSS)
		: inputCSS
	let processedMap = childOptions.sourcemap
		? createLineSourcemap(processedCSS, getStyleSourcePath(absolutePath), inputCSS)
		: null
	let sassSourceMap

	try {
		if (ext === '.less') {
			const less = await loadLess()
			const result = await less.render(processedCSS, {
				filename: absolutePath,
				paths: [path.dirname(absolutePath), getWorkPath()],
				sourceMap: childOptions.sourcemap
					? {
						outputSourceFiles: true,
						disableSourcemapAnnotation: true,
					}
					: undefined,
			})
			processedCSS = result.css
			if (childOptions.sourcemap) {
				processedMap = normalizePreprocessorMap(result.map, absolutePath, inputCSS)
			}
		}
		else if (ext === '.scss' || ext === '.sass') {
			const sass = await loadSass()
			const result = sass.compileString(processedCSS, {
				loadPaths: [path.dirname(absolutePath), getWorkPath()],
				syntax: ext === '.sass' ? 'indented' : 'scss',
				url: pathToFileURL(absolutePath),
				functions: sassMigrationFunctions,
				// Diagnostics need the original declaration even when no map is published.
				sourceMap: true,
				sourceMapIncludeSources: !!childOptions.sourcemap,
			})
			// Sass resolves @use and @forward before PostCSS sees the stylesheet.
			for (const url of result.loadedUrls) {
				if (url.protocol === 'file:') childOptions.collectedFiles.add(fileURLToPath(url))
			}
			processedCSS = result.css
			if (processedCSS.includes('/')) sassSourceMap = result.sourceMap
			if (childOptions.sourcemap) {
				processedMap = normalizePreprocessorMap(result.sourceMap, absolutePath, inputCSS)
			}
		}
	}
	catch (error) {
		const source = error.span?.url
		throw createStyleCompileError('preprocess', source?.protocol === 'file:' ? fileURLToPath(source) : absolutePath, error)
	}

	const fixedCSS = ensureImportSemicolons(processedCSS)
	if (childOptions.sourcemap && fixedCSS !== processedCSS) {
		const normalizeMap = createLineSourcemap(fixedCSS, absolutePath, processedCSS)
		processedMap = remapSourcemap(normalizeMap, processedMap)
	}

	const importResults = []
	// 把基础转换交给 compileStyle 的同一条 PostCSS 管线，避免作用域处理前重复解析 CSS。
	const moduleId = module.id
	let scopedResult
	try {
		scopedResult = compileStyle({
			source: fixedCSS,
			filename: getStyleSourcePath(absolutePath),
			id: moduleId,
			scoped: !!moduleId,
			inMap: childOptions.sourcemap ? processedMap : undefined,
			postcssPlugins: [
				createStyleTransformPlugin(module, absolutePath, importResults, childOptions, sassSourceMap),
			],
		})
		if (scopedResult.errors.length > 0) {
			throw scopedResult.errors[0]
		}
	}
	catch (error) {
		const stage = error?.plugin === 'vue-sfc-vars' || error?.plugin === 'vue-sfc-scoped'
			? 'scope'
			: 'transform'
		throw createStyleCompileError(stage, absolutePath, error)
	}

	const importedChunks = importResults.length > 0 ? await Promise.all(importResults) : []

	try {
		const transformed = await postcss([createExternalClassPlugin(moduleId), autoprefixerPlugin])
			.process(scopedResult.code, {
				from: getStyleSourcePath(absolutePath),
				map: getPostcssMapOptions(childOptions.sourcemap, scopedResult.map),
			})
		// Optimize only after replacing imports, so a minifier cannot merge local
		// rules across a placeholder and move declarations past the imported CSS.
		if (childOptions.sourcemap) {
			const assembledRoot = transformed.root
			if (importedChunks.length > 0) {
				assembledRoot.walkAtRules('dimina-style-import', (node) => {
					const index = Number(node.params)
					const imported = importedChunks[index]
					if (!imported?.code) {
						node.remove()
						return
					}
					const importedRoot = postcss.parse(imported.code, {
						from: getStyleSourcePath(absolutePath) + '.import-' + index,
						map: { prev: imported.map },
					})
					node.replaceWith(importedRoot.nodes)
				})
			}
			const cssnano = await loadCssnano()
			const finalResult = await postcss([cssnano({ preset: ['default', { convertValues: { length: false } }] })]).process(assembledRoot, {
				from: getStyleSourcePath(absolutePath),
				map: getPostcssMapOptions(true),
			})
			return { code: finalResult.css, map: finalResult.map.toString() }
		}
		else {
			const assembledCss = importedChunks.length > 0
				? transformed.css.replace(STYLE_IMPORT_PLACEHOLDER_PATTERN, (_, rawIndex) => importedChunks[Number(rawIndex)]?.code || '')
				: transformed.css
			const minified = await transform(assembledCss, { loader: 'css', minify: true })
			return { code: minified.code, map: null }
		}
	}
	catch (error) {
		const stage = error?.plugin === 'dimina-external-class' ? 'external-class' : 'postprocess'
		throw createStyleCompileError(stage, absolutePath, error)
	}
}

function escapeCssAssetPath(src, quote) {
	// eslint-disable-next-line no-control-regex -- Minifiers may decode CSS escapes back to raw controls.
	const encoded = src.replace(/[\x00-\x1F\x7F]/g, encodeURIComponent)
	if (!quote) return encoded.replace(/[ "'()\\]/g, '\\$&')
	return encoded.replaceAll('\\', '\\\\').replaceAll(quote, '\\' + quote)
}

function normalizeCssUrlValue(value, absolutePath, graphOwnerPath, collectedFiles, assetDir) {
	return replaceCssUrlFunctions(value, (fullMatch, url) => {
		const quote = url[0] === '"' || url[0] === "'" ? url[0] : ''
		const cleanedUrl = quote ? url.slice(1, -1) : url
		const formatUrl = src => `url(${quote}${src}${quote})`

		if (cleanedUrl.startsWith('//')) {
			return formatUrl(`https:${cleanedUrl}`)
		}

		if (/^(https?:|blob:|data:)/.test(cleanedUrl)) {
			return fullMatch
		}

		// Decode only the filename for lookup and watch. Keep the original CSS
		// suffix, including the backslash when its delimiter is \? or \#.
		const suffixIndex = cleanedUrl.search(/\\?[?#]/)
		const source = decodeCssUrl(suffixIndex < 0 ? cleanedUrl : cleanedUrl.slice(0, suffixIndex))
		if (!isCollectableImageAsset(source)) return fullMatch

		const assetPath = resolveAssetSourcePath(getWorkPath(), absolutePath, source)
		if (graphOwnerPath) {
			getDependencyGraph().addFile(graphOwnerPath, assetPath, 'style')
		}
		collectedFiles?.add(assetPath)

		let realSrc = collectAssets(getWorkPath(), absolutePath, source, getTargetPath(), getAppId())
		if (realSrc === source) return fullMatch
		if (assetDir) {
			const prefix = `/${getAppId()}/main/static/`
			if (realSrc.startsWith(prefix)) realSrc = `${assetDir}/${realSrc.slice(prefix.length)}`
		}
		const suffix = suffixIndex < 0 ? '' : cleanedUrl.slice(suffixIndex)
		return formatUrl(escapeCssAssetPath(realSrc, quote) + suffix)
	})
}

function getAbsolutePath(modulePath) {
	const workPath = getWorkPath()
	const cacheKey = `${workPath}\0${modulePath}`
	if (stylePathCache.has(cacheKey)) {
		return stylePathCache.get(cacheKey)
	}
	const src = modulePath.startsWith('/') ? modulePath : `/${modulePath}`

	for (const ssType of getStyleExts()) {
		const ssFullPath = `${workPath}${src}${ssType}`
		if (fs.existsSync(ssFullPath)) {
			stylePathCache.set(cacheKey, ssFullPath)
			return ssFullPath
		}

		const indexSsFullPath = `${workPath}${src}/index${ssType}`
		if (fs.existsSync(indexSsFullPath)) {
			stylePathCache.set(cacheKey, indexSsFullPath)
			return indexSsFullPath
		}
	}
	stylePathCache.set(cacheKey, undefined)
	return undefined
}

function resolveStyleImportPath(absolutePath, importPath, workPath = getWorkPath()) {
	if (importPath.startsWith('/')) {
		return path.join(workPath, importPath)
	}
	return path.resolve(path.dirname(absolutePath), importPath)
}

function normalizeRootStyleImports(source, workPath = getWorkPath()) {
	return source.replace(/(@import\s+(?:\(.*?\)\s*)?(?:url\()?['"])(\/[^'")]+)(['"]\)?)/g, (_, prefix, importPath, suffix) => {
		return `${prefix}${path.join(workPath, importPath)}${suffix}`
	})
}

/**
 * Ensures that all @import statements in CSS end with semicolons
 * @param {string} css - The CSS content to process
 * @returns {string} - The processed CSS with semicolons added to @import statements as needed
 */
function ensureImportSemicolons(css) {
	// 查找所有未以分号结尾的@import语句，并在它们后面添加分号
	return css.replace(/@import[^;\n]*$/gm, (match) => {
		// Check if the match already ends with a semicolon
		return match.endsWith(';') ? match : `${match};`
	})
}

/**
 * 处理 :host 选择器，将其转换为适合组件根节点的选择器
 * @param {string} selector - 包含 :host 的选择器
 * @param {string} moduleId - 组件的模块ID
 * @returns {string} - 转换后的选择器
 */
function processHostSelector(selector, moduleId) {
	const hostSelector = `[data-dd-style-host~="${moduleId}"]`

	return selector
		// :host(.class) 选择带有特定类的组件根节点
		.replace(/:host\(([^)]+)\)/g, `${hostSelector}$1`)
		// 宿主标记与 data-v 样式作用域分离，避免 shared 作用域扩散后 :host 误命中页面节点。
		.replace(/:host(?![\w-])/g, hostSelector)
}

export { boostExternalClassSelectors, compileSS, ensureImportSemicolons, normalizeCssUrlValue, normalizeRootStyleImports, processHostSelector, resolveStyleImportPath }
