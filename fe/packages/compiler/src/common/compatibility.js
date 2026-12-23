import { Parser } from 'htmlparser2'
import { isHTMLTag } from '@vue/shared'
import { isMainThread } from 'node:worker_threads'
import { getTemplateDirectivePrefixSet, getViewScriptTagSet } from '../env.js'
import { supportedBuiltinComponents, supportedWxApis, wxApiPlatforms } from './compatibility-reference.js'
import { miniProgramBuiltinTags, tagWhiteList } from './utils.js'

let cachedReference = null
let references
const warnedItems = new Set()
const pendingWarnings = []
const tagWhiteListSet = new Set(tagWhiteList)
const TEMPLATE_DIRECTIVE_NAMES = new Set([
	'if',
	'elif',
	'else',
	'for',
	'for-items',
	'for-item',
	'for-index',
	'key',
])
const KNOWN_NON_TEMPLATE_PREFIXES = new Set([
	'model',
	'change',
	'worklet',
	'data',
	'class',
	'style',
	'bind',
	'mut-bind',
	'catch',
	'capture-bind',
	'capture-mut-bind',
	'capture-catch',
	'mark',
	'generic',
	'extra-attr',
	'slot',
	'let',
])

function resetCompatibilityDiagnostics() {
	warnedItems.clear()
	pendingWarnings.length = 0
	references = undefined
}

function splitAttributePrefix(attributeName) {
	const colonIndex = attributeName.indexOf(':')
	if (colonIndex <= 0 || colonIndex === attributeName.length - 1) {
		return null
	}
	if (attributeName.includes(':', colonIndex + 1)) {
		return null
	}
	return {
		prefix: attributeName.slice(0, colonIndex),
		name: attributeName.slice(colonIndex + 1),
	}
}

function getTemplateDirectiveName(attributeName, prefixSet = getTemplateDirectivePrefixSet()) {
	const attribute = splitAttributePrefix(attributeName)
	if (!attribute || !prefixSet.has(attribute.prefix)) {
		return null
	}
	return TEMPLATE_DIRECTIVE_NAMES.has(attribute.name) ? attribute.name : null
}

function getInvalidAttributePrefix(attributeName, prefixSet = getTemplateDirectivePrefixSet()) {
	const attribute = splitAttributePrefix(attributeName)
	if (!attribute) return null
	if (prefixSet.has(attribute.prefix)) {
		return TEMPLATE_DIRECTIVE_NAMES.has(attribute.name) ? null : attribute.prefix
	}
	if (KNOWN_NON_TEMPLATE_PREFIXES.has(attribute.prefix)) {
		return null
	}
	return attribute.prefix
}

function loadReference() {
	if (cachedReference) {
		return cachedReference
	}

	cachedReference = {
		supportedBuiltinComponents: new Set(supportedBuiltinComponents),
		supportedWxApis: new Set(supportedWxApis),
	}
	return cachedReference
}

function parseApiReference(content) {
	return {
		supportedBuiltinComponents: parseSingleColumnTable(content, '组件列表'),
		supportedWxApis: parseApiTable(content),
	}
}

function parseSingleColumnTable(content, heading) {
	const section = getSectionContent(content, heading)
	const items = new Set()

	for (const row of getMarkdownRows(section)) {
		if (row.length !== 1 || row[0] === heading.replace(/列表$/, '') || isDividerCell(row[0])) {
			continue
		}
		items.add(stripMarkdownCode(row[0]))
	}

	return items
}

function parseApiTable(content) {
	const section = getSectionContent(content, 'API 列表')
	const apis = new Set()
	let apiColumnIndex = -1

	for (const row of getMarkdownRows(section)) {
		if (row.includes('API 名称')) {
			apiColumnIndex = row.indexOf('API 名称')
			continue
		}

		if (apiColumnIndex === -1 || row.some(isDividerCell)) {
			continue
		}

		const apiName = stripMarkdownCode(row[apiColumnIndex])
		if (apiName) {
			apis.add(apiName)
		}
	}

	return apis
}

function getSectionContent(content, heading) {
	const sectionStart = content.indexOf(`## ${heading}`)
	if (sectionStart === -1) {
		return ''
	}

	const nextSection = content.indexOf('\n## ', sectionStart + 1)
	return nextSection === -1
		? content.slice(sectionStart)
		: content.slice(sectionStart, nextSection)
}

function getMarkdownRows(content) {
	return content
		.split('\n')
		.map(line => line.trim())
		.filter(line => line.startsWith('|') && line.endsWith('|'))
		.map(line => line.slice(1, -1).split('|').map(cell => cell.trim()))
}

function stripMarkdownCode(value = '') {
	return value.replace(/^`|`$/g, '').trim()
}

function isDividerCell(value = '') {
	return /^:?-{3,}:?$/.test(value.trim())
}

function getWxMemberName(node, parent) {
	if (node?.type !== 'MemberExpression') {
		return null
	}

	if (node.object?.type !== 'Identifier' || node.object.name !== 'wx') {
		return null
	}

	const name = getStaticMemberName(node)
	if (name !== 'miniapp') return name
	// 多端框架按具体方法标注平台支持情况，不能把整个命名空间标为可用。
	const method = parent?.type === 'MemberExpression' && parent.object === node && getStaticMemberName(parent)
	return method ? `miniapp.${method}` : null
}

function getStaticMemberName(node) {
	if (!node.computed && node.property?.type === 'Identifier') {
		return node.property.name
	}

	if (
		node.computed
		&& (node.property?.type === 'StringLiteral' || node.property?.type === 'Literal')
		&& typeof node.property.value === 'string'
	) {
		return node.property.value
	}

	return null
}

function warnUnsupportedWxApi(apiName, filePath, line) {
	addReference('api', apiName, filePath, line)
	const { supportedWxApis } = loadReference()
	if (!apiName || supportedWxApis.has(apiName)) {
		return
	}

	const location = formatLocation(filePath, line)
	warnOnce('api', apiName, location, `[compat] Unsupported wx API: wx.${apiName}${location}`)
}

function warnUnsupportedComponent(tagName, filePath, line, reference = loadReference(), viewScriptTagSet = getViewScriptTagSet()) {
	const { supportedBuiltinComponents } = reference
	// 视图脚本标签（wxs、dds 及自定义标签）不是组件，需动态豁免。
	// 兼容性清单仅包含 wxs，因此还需在此放行 dds 和自定义标签，避免误报。
	if (
		!tagName
		|| supportedBuiltinComponents.has(tagName)
		|| tagWhiteListSet.has(tagName)
		|| viewScriptTagSet.has(tagName)
	) {
		return
	}

	// glass-easel resolves registered mini-program components first, then falls
	// back to a native node for undeclared tags. Standard HTML follows that native
	// path, but known mini-program built-ins still need an unsupported warning.
	if (!miniProgramBuiltinTags.has(tagName) && isHTMLTag(tagName)) {
		return
	}

	const location = formatLocation(filePath, line)
	warnOnce('component', tagName, location, `[compat] Unsupported or undeclared component: <${tagName}>${location}`)
}

function inspectTemplateElement(tagName, attrs, startIndex, getLine, filePath, components, reference, directivePrefixSet, viewScriptTagSet) {
	if (attrs) {
		for (const attributeName in attrs) {
			const invalidPrefix = getInvalidAttributePrefix(attributeName, directivePrefixSet)
			if (invalidPrefix) {
				const location = formatLocation(filePath, getLine(startIndex))
				warnOnce(
					'template-prefix',
					attributeName,
					location,
					`[compat] Invalid template attribute prefix: ${invalidPrefix}: (${attributeName})${location}`,
				)
			}
		}
	}
	if (components?.[tagName]) {
		return
	}
	if (tagName === 'scroll-view' && (attrs?.type === 'list' || attrs?.type === 'custom')) {
		const location = formatLocation(filePath, getLine(startIndex))
		warnOnce(
			'component-attribute',
			`scroll-view.type.${attrs.type}`,
			location,
			`[compat] Unsupported <scroll-view type="${attrs.type}"> mode, falling back to standard scrolling${location}`,
		)
	}

	const isKnownBuiltin = reference.supportedBuiltinComponents.has(tagName) || miniProgramBuiltinTags.has(tagName)
	if (references && isKnownBuiltin) {
		addReference('component', tagName, filePath, getLine(startIndex))
	}
	if (!isKnownBuiltin && !tagWhiteListSet.has(tagName) && !viewScriptTagSet.has(tagName)) {
		warnUnsupportedComponent(tagName, filePath, getLine(startIndex), reference, viewScriptTagSet)
	}
	else if (miniProgramBuiltinTags.has(tagName) && !reference.supportedBuiltinComponents.has(tagName) && !tagWhiteListSet.has(tagName)) {
		warnUnsupportedComponent(tagName, filePath, getLine(startIndex), reference, viewScriptTagSet)
	}
}

function createLazyLineResolver(content) {
	let newlineOffsets = null
	return (index) => {
		newlineOffsets ||= collectNewlineOffsets(content)
		return getLineByIndex(newlineOffsets, index)
	}
}

function checkTemplateDomCompatibility(rootNode, content, filePath, components = {}) {
	if (!rootNode) return
	const getLine = createLazyLineResolver(content)
	const reference = loadReference()
	const directivePrefixSet = getTemplateDirectivePrefixSet()
	const viewScriptTagSet = getViewScriptTagSet()
	const visit = (node) => {
		if (!node) return
		if (node.type === 'tag' || node.type === 'script' || node.type === 'style') {
			inspectTemplateElement(
				node.name,
				node.attribs,
				node.startIndex,
				getLine,
				filePath,
				components,
				reference,
				directivePrefixSet,
				viewScriptTagSet,
			)
		}
		const children = node.children
		if (children) {
			for (let i = 0; i < children.length; i++) {
				visit(children[i])
			}
		}
	}
	visit(rootNode)
}

function checkTemplateCompatibility(content, filePath, components = {}) {
	const getLine = createLazyLineResolver(content)
	const reference = loadReference()
	const directivePrefixSet = getTemplateDirectivePrefixSet()
	const viewScriptTagSet = getViewScriptTagSet()
	let parser
	parser = new Parser(
		{
			onopentag(tagName, attrs) {
				inspectTemplateElement(
					tagName,
					attrs,
					parser.startIndex,
					getLine,
					filePath,
					components,
					reference,
					directivePrefixSet,
					viewScriptTagSet,
				)
			},
			onerror(error) {
				warnOnce(
					'parse',
					filePath,
					error.message,
					`[compat] Failed to parse template for compatibility diagnostics: ${filePath} ${error.message}`,
				)
			},
		},
		{
			xmlMode: true,
			lowerCaseTags: false,
			lowerCaseAttributeNames: false,
			withStartIndices: true,
		},
	)

	parser.write(content)
	parser.end()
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

// Binary search over precomputed newline offsets: line = count of newlines
// strictly before `index`, plus 1. `checkTemplateCompatibility` fires this once
// per opened tag; a per-call linear rescan from offset 0 (the previous
// implementation) turned a single template's compatibility check into O(n²) —
// on taro-ui's shared ~112KB base.wxml (reprocessed per page) that dominated
// total dmcc compile time (~43% of the view-compile worker's CPU time).
function getLineByIndex(newlineOffsets, index) {
	if (typeof index !== 'number' || index < 0) {
		return null
	}

	let lo = 0
	let hi = newlineOffsets.length
	while (lo < hi) {
		const mid = (lo + hi) >>> 1
		if (newlineOffsets[mid] < index) {
			lo = mid + 1
		}
		else {
			hi = mid
		}
	}
	return lo + 1
}

function formatLocation(filePath, line) {
	if (!filePath) {
		return ''
	}
	return line ? ` (${filePath}:${line})` : ` (${filePath})`
}

function warnOnce(type, name, location, message) {
	const key = `${type}:${name}:${location}`
	if (warnedItems.has(key)) {
		return
	}
	warnedItems.add(key)
	if (isMainThread) {
		console.warn(message)
	}
	else {
		pendingWarnings.push(message)
	}
}

function takeCompatibilityWarnings() {
	return pendingWarnings.splice(0)
}

function addReference(kind, name, file, line) {
	if (references && name) {
		references.set(JSON.stringify([kind, name, file, line]), { kind, name, file, line })
	}
}

function collectCompatibilityReferences() {
	references = new Map()
}

function takeCompatibilityReferences() {
	const result = references ? [...references.values()] : undefined
	references = undefined
	return result
}

function createCompatibilityReport(warnings, entries) {
	const apis = new Map()
	const components = new Map()
	const supportedComponents = loadReference().supportedBuiltinComponents
	for (const { kind, name, file, line } of entries) {
		const list = kind === 'api' ? apis : components
		if (!list.has(name)) {
			const coverage = kind === 'api'
				? { platforms: Object.hasOwn(wxApiPlatforms, name) ? wxApiPlatforms[name] : null }
				: { listed: supportedComponents.has(name) }
			list.set(name, { name, ...coverage, references: [] })
		}
		list.get(name).references.push({ file, line })
	}
	const sorted = list => [...list.values()].sort((a, b) => a.name.localeCompare(b.name, 'en'))
	return {
		schemaVersion: 1,
		apis: sorted(apis),
		components: sorted(components),
		warnings: [...warnings].sort(),
	}
}

export {
	checkTemplateCompatibility,
	checkTemplateDomCompatibility,
	collectCompatibilityReferences,
	createCompatibilityReport,
	getTemplateDirectiveName,
	getWxMemberName,
	loadReference,
	parseApiReference,
	resetCompatibilityDiagnostics,
	takeCompatibilityWarnings,
	takeCompatibilityReferences,
	warnUnsupportedWxApi,
}
