import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getPageConfigInfo, getPages, storeInfo } from '../src/env.js'
import { compileML } from '../src/core/view-compiler.js'

// Execute the emitted AMD factories and render expressions, including WXS require.
// These Vue helpers retain vnode values without mounting a browser or resolving components.
const vnode = (tag, props, children) => ({ tag, props, children })
const Vue = {
	Fragment: Symbol('Fragment'),
	openBlock() {},
	resolveComponent: name => name,
	resolveDirective: name => name,
	createBlock: vnode,
	createElementBlock: vnode,
	createVNode: vnode,
	createElementVNode: vnode,
	createTextVNode: text => text,
	createCommentVNode: () => '',
	withDirectives: (node, dirs) => ({ ...node, dirs }),
	withCtx: fn => fn,
	normalizeClass: value => value,
	toDisplayString: value => value == null ? '' : String(value),
	renderList: (values, render) => values.map(render),
}

function loadBundle(source) {
	const factories = new Map()
	const exports = new Map()
	const modules = new Map()
	const require = id => {
		if (!exports.has(id)) {
			const module = { exports: {} }
			exports.set(id, module)
			const factory = factories.get(id)
			if (!factory) throw new Error('Missing emitted module: ' + id)
			factory(require, module, module.exports)
		}
		return exports.get(id).exports
	}
	vm.runInNewContext(source, {
		Vue,
		...Object.fromEntries(Object.entries(Vue).map(([name, helper]) => ['_' + name, helper])),
		modDefine: (id, factory) => factories.set(id, factory),
		Module: definition => modules.set(definition.path, definition),
	})
	for (const id of factories.keys()) require(id)
	return modules
}

function template(page, name) {
	const id = Object.keys(page.tplComponents).find(key => key.startsWith(`tpl-${name}-`))
	return page.tplComponents[id]
}

function text(node) {
	if (node == null) return ''
	if (typeof node === 'function') return text(node())
	if (node.default) return text(node.default())
	if (typeof node !== 'object') return String(node)
	if (Array.isArray(node)) return node.map(text).join('')
	return text(node.children)
}

describe('WeChat WXML compiler parity', () => {
	let tempDir
	let oldTargetPath
	beforeEach(() => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-wxml-parity-'))
		oldTargetPath = process.env.TARGET_PATH
		process.env.TARGET_PATH = path.join(tempDir, 'output')
	})
	afterEach(() => {
		vi.restoreAllMocks()
		if (oldTargetPath === undefined) delete process.env.TARGET_PATH
		else process.env.TARGET_PATH = oldTargetPath
		fs.rmSync(tempDir, { recursive: true, force: true })
	})
	function write(relativePath, content) {
		const file = path.join(tempDir, relativePath)
		fs.mkdirSync(path.dirname(file), { recursive: true })
		fs.writeFileSync(file, content)
	}
	async function compile(files, pages = ['pages/home']) {
		write('app.json', JSON.stringify({ pages }))
		write('project.config.json', JSON.stringify({ appid: 'wechat-parity' }))
		for (const [file, content] of Object.entries(files)) write(file, content)
		storeInfo(tempDir)
		await compileML(getPages().mainPages, null, { completedTasks: 0 })
		return pages.map(page => loadBundle(fs.readFileSync(path.join(process.env.TARGET_PATH, 'main', page.replaceAll('/', '_') + '.js'), 'utf8')))
	}

	// Reference: the bundled wcc gives each file its own f_[file] WXS namespace.
	it('isolates same-named inline WXS across pages and components', async () => {
		const [first, second] = await compile({
			'pages/home.json': JSON.stringify({ usingComponents: { 'info-card': '/components/card' } }),
			'pages/home.wxml': '<wxs module="utils">module.exports = { value: "page" };</wxs><view>{{utils.value}}</view><info-card/>',
			'pages/other.wxml': '<wxs module="utils">module.exports = { value: "other" };</wxs><view>{{utils.value}}</view>',
			'components/card.json': JSON.stringify({ component: true }),
			'components/card.wxml': '<wxs module="utils">module.exports = { value: "component" };</wxs><view>{{utils.value}}</view>',
		}, ['pages/home', 'pages/other'])
		expect(text(first.get('pages/home').render({}, {}))).toBe('page')
		const card = first.get('/components/card')
		const child = card.render({}, {})
		expect(text(child.children.default())).toBe('component')
		expect(text(second.get('pages/other').render({}, {}))).toBe('other')
	})

	it('keeps component WXS aliases out of parent page data', async () => {
		const [modules] = await compile({
			'pages/home.json': JSON.stringify({ usingComponents: { 'info-card': '/components/card' } }),
			'pages/home.wxml': '<view>{{utils.value}}</view><info-card/>',
			'components/card.json': JSON.stringify({ component: true }),
			'components/card.wxml': '<wxs module="utils">module.exports = { value: "component-script" };</wxs><view>{{utils.value}}</view>',
		})
		expect(text(modules.get('pages/home').render({ utils: { value: 'page-data' } }, {}))).toBe('page-data')
	})

	it('binds imported templates to WXS in their declaring files', async () => {
		const [modules] = await compile({
			'pages/home.wxml': '<import src="../templates/left.wxml"/><import src="../templates/right.wxml"/><wxs module="utils">module.exports = { value: "page" };</wxs><view>{{utils.value}}</view>',
			'templates/left.wxml': '<wxs module="utils">module.exports = { value: "left" };</wxs><template name="left"><view>{{utils.value}}</view></template>',
			'templates/right.wxml': '<wxs module="utils">module.exports = { value: "right" };</wxs><template name="right"><view>{{utils.value}}</view></template>',
		})
		const page = modules.get('pages/home')
		expect(text(page.render({}, {}))).toBe('page')
		expect(text(template(page, 'left')({}, {}))).toBe('left')
		expect(text(template(page, 'right')({}, {}))).toBe('right')
	})

	it('resolves inline WXS require relative to its declaring WXML file', async () => {
		const [modules] = await compile({
			'pages/home.wxml': '<wxs module="utils">module.exports = require("./shared/first.wxs");</wxs><view>{{utils.value}}</view>',
			'pages/shared/first.wxs': 'module.exports = require("./second.wxs");',
			'pages/shared/second.wxs': 'module.exports = { value: "dependency" };',
		})
		expect(text(modules.get('pages/home').render({}, {}))).toBe('dependency')
	})

	it('expands nested extensionless includes relative to each declaring file', async () => {
		const [modules] = await compile({
			'pages/home.wxml': '<include src="../partials/outer"/>',
			'partials/outer.wxml': '<include src="./inner/leaf"/>',
			'partials/inner/leaf.wxml': '<view>leaf-marker</view>',
		})
		expect(text(modules.get('pages/home').render({}, {}))).toBe('leaf-marker')
	})

	it('retains conditions and excludes template/WXS nodes through nested includes', async () => {
		const [modules] = await compile({
			'pages/home.wxml': '<wxs module="utils">module.exports = { value: "caller" };</wxs><include src="../partials/outer" wx:if="{{visible}}"/>',
			'partials/outer.wxml': '<include src="./inner/leaf" wx:if="{{nested}}"/>',
			'partials/inner/leaf.wxml': '<wxs module="utils">module.exports = { value: "excluded" };</wxs><template name="hidden"><view>excluded-template</view></template><view>{{utils.value}}</view>',
		})
		const page = modules.get('pages/home')
		expect(text(page.render({ visible: false, nested: true }, {}))).toBe('')
		expect(text(page.render({ visible: true, nested: false }, {}))).toBe('')
		expect(text(page.render({ visible: true, nested: true }, {}))).toBe('caller')
	})

	it('keeps imports inside included files relative to those files', async () => {
		const [modules] = await compile({
			'pages/home.wxml': '<include src="../partials/outer"/>',
			'partials/outer.wxml': '<import src="./templates/card"/><view>included</view>',
			'partials/templates/card.wxml': '<template name="card"><view>relative-template</view></template>',
		})
		const page = modules.get('pages/home')
		expect(text(page.render({}, {}))).toBe('included')
		expect(text(template(page, 'card')({}, {}))).toBe('relative-template')
	})

	it('warns for missing imports without losing sibling templates or other pages (#472)', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
		const [home, other] = await compile({
			'pages/home.wxml': '<view>hello</view>\n<import src="./not-exist.wxml"/><import src="../templates/card"/>',
			'templates/card.wxml': '<import src="./missing"/><template name="card"><view>card</view></template>',
			'pages/other.wxml': '<import src="../templates/card"/><view>other</view>',
		}, ['pages/home', 'pages/other'])

		const page = home.get('pages/home')
		expect(text(page.render({}, {}))).toBe('hello')
		expect(text(template(page, 'card')({}, {}))).toBe('card')
		expect(text(other.get('pages/other').render({}, {}))).toBe('other')
		expect(warn).toHaveBeenCalledTimes(2)
		expect(warn).toHaveBeenCalledWith(expect.stringMatching(/home\.wxml:2.*import.*\.\/not-exist\.wxml/))
		expect(warn).toHaveBeenCalledWith(expect.stringMatching(/card\.wxml:1.*import.*\.\/missing/))

		warn.mockClear()
		const [rebuilt] = await compile({
			'pages/not-exist.wxml': '<template name="restored"><view>restored</view></template>',
			'templates/missing.wxml': '',
		})
		expect(warn).not.toHaveBeenCalled()
		expect(text(template(rebuilt.get('pages/home'), 'restored')({}, {}))).toBe('restored')
	})

	it.each([
		'<import src="./missing.wxml"/>',
		'<import src="./missing.wxml"/>\n',
		'<!-- empty --><import src="./missing.wxml"/>',
		'<include src="./partial"/>',
	])('registers an empty page after skipping a missing import in %s (#472)', async (source) => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
		const [modules] = await compile({
			'pages/home.wxml': source,
			'pages/partial.wxml': '<import src="./missing.wxml"/>',
		})
		expect(warn).toHaveBeenCalledTimes(1)
		expect(text(modules.get('pages/home').render({}, {}))).toBe('')
	})

	it('keeps template declarations available on an import-only page', async () => {
		const [modules] = await compile({
			'pages/home.wxml': '<import src="./card"/>',
			'pages/card.wxml': '<template name="card"><view>content</view></template>',
		})
		const page = modules.get('pages/home')
		expect(text(page.render({}, {}))).toBe('')
		expect(text(template(page, 'card')({}, {}))).toBe('content')
	})

	it('still fails when an imported file contains a missing include', async () => {
		await expect(compile({
			'pages/home.wxml': '<import src="./card.wxml"/>',
			'pages/card.wxml': '<include src="./not-exist.wxml"/>',
		})).rejects.toMatchObject({ code: 'ENOENT', path: path.join(tempDir, 'pages/not-exist.wxml') })
	})

	it('stops cyclic include edges without dropping surrounding content', async () => {
		const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
		const [modules] = await compile({
			'pages/home.wxml': '<view>root</view><include src="../partials/cycle"/>',
			'partials/cycle.wxml': '<view>child</view><include src="../pages/home"/>',
		})
		expect(text(modules.get('pages/home').render({}, {}))).toBe('rootchildroot')
		expect(warning).toHaveBeenCalledWith(expect.stringContaining('Circular include skipped'))
	})

	it('refreshes WXML and WXS caches when recompiling the same project directory', async () => {
		const [first] = await compile({
			'pages/home.wxml': '<import src="../templates/card.wxml"/><wxs module="inline">module.exports = { value: "first-inline" };</wxs><wxs src="../shared/value.wxs" module="external"/><view>{{inline.value}}|{{external.value}}</view>',
			'shared/value.wxs': 'module.exports = { value: "first-external" };',
			'templates/card.wxml': '<template name="card"><view>first-template</view></template>',
		})
		expect(text(first.get('pages/home').render({}, {}))).toBe('first-inline|first-external')
		write('pages/home.wxml', '<import src="../templates/card.wxml"/><wxs module="inline">module.exports = { value: "next-inline" };</wxs><wxs src="../shared/value.wxs" module="external"/><view>{{inline.value}}|{{external.value}}</view>')
		write('shared/value.wxs', 'module.exports = { value: "next-external" };')
		write('templates/card.wxml', '<template name="card"><view>next-template</view></template>')
		await compileML(getPages().mainPages, null, { completedTasks: 0 })
		const second = loadBundle(fs.readFileSync(path.join(process.env.TARGET_PATH, 'main/pages_home.js'), 'utf8'))
		const page = second.get('pages/home')
		expect(text(page.render({}, {}))).toBe('next-inline|next-external')
		expect(text(template(page, 'card')({}, {}))).toBe('next-template')
	})

	it('retains cached external WXS dependency graphs for later pages', async () => {
		const [first, second] = await compile({
			'pages/home.wxml': '<wxs src="../shared/outer.wxs" module="utils"/><view>{{utils.value}}</view>',
			'pages/other.wxml': '<wxs src="../shared/outer.wxs" module="other"/><view>{{other.value}}</view>',
			'shared/outer.wxs': 'module.exports = require("./middle.wxs");',
			'shared/middle.wxs': 'module.exports = require("./inner.wxs");',
			'shared/inner.wxs': 'module.exports = { value: "shared-dependency" };',
		}, ['pages/home', 'pages/other'])
		expect(text(first.get('pages/home').render({}, {}))).toBe('shared-dependency')
		expect(text(second.get('pages/other').render({}, {}))).toBe('shared-dependency')
	})

	it.each(['index', 'itemId'])('uses static wx:key=%s as an item property', async (field) => {
		const [modules] = await compile({
			'pages/home.wxml': '<view wx:for="{{items}}" wx:key="' + field + '">{{index}}</view>',
		})
		const items = [{ [field]: 'first' }, { [field]: 'second' }]
		const tree = modules.get('pages/home').render({ items }, {})
		expect(tree.children.map(node => node.props.key)).toEqual(['first', 'second'])
	})

	it('retains primitive wx:key=*this values without throwing on null items', async () => {
		const [modules] = await compile({
			'pages/home.wxml': '<view wx:for="{{items}}" wx:key="*this">{{index}}</view>',
		})
		const tree = modules.get('pages/home').render({ items: [1, '1', null] }, {})
		expect(tree.children.map(node => node.props.key)).toEqual([1, '1', null])
	})

	it('evaluates arithmetic before concatenating WXML attributes (#454)', async () => {
		const [modules] = await compile({
			'pages/home.wxml': '<view class="demo-text-{{index+1}}" style="width:{{200-index}}px" data-rank="{{index+1}}"/>',
		})
		const { render } = modules.get('pages/home')
		const first = render({ index: 0 }, {})
		expect(first.props.class).toBe('demo-text-1')
		expect(first.props['data-rank']).toBe(1)
		expect(first.dirs).toContainEqual(['c-style', 'width:200px'])

		const next = render({ index: 2 }, {})
		expect(next.props.class).toBe('demo-text-3')
		expect(next.dirs).toContainEqual(['c-style', 'width:198px'])
	})

	it('preserves backticks and dollar placeholders as literal attribute text (#472)', async () => {
		const intro = `id为\`video-\${asset-id}\``
		const placeholder = `\${name}`
		const [modules] = await compile({
			'pages/home.wxml': `<view intro="${intro}" title="${placeholder}" />`,
		})
		const tree = modules.get('pages/home').render({ name: 'ignored' }, {})
		expect(tree.props.intro).toBe(intro)
		expect(tree.props.title).toBe(placeholder)
	})

	it('preserves literal this references alongside WXML bindings (#472)', async () => {
		const placeholder = `\${this.name}`
		const [modules] = await compile({
			'pages/home.wxml': `<view intro="${placeholder}" mixed="${placeholder} - {{title}}" data-label="{{'this.name'}}">${placeholder} {{title}}</view>`,
		})
		const tree = modules.get('pages/home').render({ title: 'Title', name: 'ignored' }, {})
		expect(tree.props.intro).toBe(placeholder)
		expect(tree.props.mixed).toBe(`${placeholder} - Title`)
		expect(tree.props['data-label']).toBe('this.name')
		expect(text(tree)).toBe(`${placeholder} Title`)
	})

	it('resolves this in bindings without rewriting a property called this', async () => {
		const [modules] = await compile({
			'pages/home.wxml': '<view title="{{this.name}}">{{this.name}} / {{item.this.name}}</view>',
		})
		const tree = modules.get('pages/home').render({ name: 'Page', item: { this: { name: 'Item' } } }, {})
		expect(tree.props.title).toBe('Page')
		expect(text(tree)).toBe('Page / Item')
	})

	it('tracks this bindings against page data in component and template metadata', async () => {
		const [modules] = await compile({
			'pages/home.json': JSON.stringify({ usingComponents: { 'info-card': '/components/card' } }),
			'pages/home.wxml': `<view>
				<info-card title="{{this.name}}" subtitle="{{this.user.name}}" />
				<template is="info" data="{{title: this.name}}" />
			</view>`,
			'components/card.json': JSON.stringify({ component: true }),
			'components/card.wxml': '<view>{{title}}</view>',
		})
		const page = modules.get('pages/home')
		const [card, call] = page.render({ name: 'Page', user: { name: 'User' } }, {}).children.default()
		expect(card.props).toMatchObject({ title: 'Page', subtitle: 'User' })
		const bindings = card.dirs.find(([name]) => name === 'c-prop-bindings')[1]
		expect(bindings.title.dependencyPaths).toEqual([['name']])
		expect(bindings.subtitle.dependencyPaths).toEqual([['user', 'name']])
		expect(call.props['dimina-template-paths']).toEqual({ title: ['name'] })
	})

	it('keeps page data separate from a loop variable with the same name', async () => {
		const [modules] = await compile({
			'pages/home.json': JSON.stringify({ usingComponents: { 'info-card': '/components/card' } }),
			'pages/home.wxml': `<info-card wx:for="{{this.items}}" wx:for-item="name"
				title="{{this.name}}" item="{{name}}" dynamic="{{this[key]}}" />`,
			'components/card.json': JSON.stringify({ component: true }),
			'components/card.wxml': '<view>{{title}}</view>',
		})
		const tree = modules.get('pages/home').render({ name: 'Page', key: 'name', items: ['Item'] }, {})
		const [card] = tree.children
		expect(card.props).toMatchObject({ title: 'Page', item: 'Item', dynamic: 'Page' })
		const bindings = card.dirs.find(([name]) => name === 'c-prop-bindings')[1]
		expect(Object.keys(bindings)).toEqual(['item'])
		expect(bindings.item.scopes[0].source).toEqual(['items'])
	})

	it('only evaluates WXML bindings in mixed attribute values', async () => {
		const placeholder = `\${name}`
		const [modules] = await compile({
			'pages/home.wxml': `<view title="&quot;${placeholder}&quot; \`{{name}}\`" data-label="${placeholder}-{{index+1}}"/>`,
		})
		const tree = modules.get('pages/home').render({ name: 'Ada', index: 2 }, {})
		expect(tree.props.title).toBe(`"${placeholder}" \`Ada\``)
		expect(tree.props['data-label']).toBe(`${placeholder}-3`)
	})

	it('compiles multi-line class, single braces, and double-quoted strings containing apostrophes', async () => {
		const [modules] = await compile({
			'pages/home.wxml': `<view class="a\n  {{active ? 'on' : 'off'}}\n  c" data-label="prefix {mid} {{name}}" title="{{ ok ? &quot;it's&quot; : 'no' }}">ok</view>`,
		})
		const tree = modules.get('pages/home').render({ active: true, name: 'wx', ok: true }, {})
		expect(tree.props.class).toEqual(['a', 'on', 'c'])
		expect(tree.props['data-label']).toBe('prefix {mid} wx')
		expect(tree.props.title).toBe("it's")
	})

	it('records subpackage root metadata even when a subpackage page has no .json file', () => {
		write('app.json', JSON.stringify({
			pages: ['pages/home'],
			subPackages: [{ root: 'pkgA', pages: ['detail/index'] }],
		}))
		write('project.config.json', JSON.stringify({ appid: 'wechat-parity' }))
		write('pages/home.wxml', '<view>home</view>')
		write('pkgA/detail/index.wxml', '<view>detail</view>')
		storeInfo(tempDir)
		expect(getPageConfigInfo()['pkgA/detail/index']).toEqual({ root: 'sub_pkgA' })
	})

	it('recognizes page-level styleIsolation values on pages and components', () => {
		write('app.json', JSON.stringify({
			pages: ['pages/home'],
		}))
		write('project.config.json', JSON.stringify({ appid: 'wechat-parity' }))
		write('pages/home.json', JSON.stringify({
			styleIsolation: 'page-isolated',
			usingComponents: { 'c-box': '/components/box' },
		}))
		write('pages/home.wxml', '<c-box />')
		write('components/box.json', JSON.stringify({
			component: true,
			styleIsolation: 'page-apply-shared',
		}))
		write('components/box.wxml', '<view />')
		storeInfo(tempDir)
		const { mainPages } = getPages()
		expect(mainPages[0].styleIsolation).toBe('page-isolated')
	})

	it('compiles static, member-path, expression, and model:* bindings on input/textarea/movable-view', async () => {
		const [modules] = await compile({
			'pages/home.wxml': `
				<view>
					<input id="static" value="hello" />
					<textarea id="expr" value="{{a || ''}}" />
					<input id="member" value="{{form.name}}" />
					<input id="cond" value="{{primary || secondary}}" />
					<input id="twoway" model:value="{{username}}" />
					<movable-view id="mv" x="10" y="{{pos.y}}" />
				</view>
			`,
		})
		const syncCalls = []
		const ctx = {
			a: '',
			form: { name: 'Ada' },
			primary: '',
			secondary: 'fallback',
			username: 'bob',
			pos: { y: 24 },
			$syncModel: (p, v) => syncCalls.push([p, v]),
		}
		const tree = modules.get('pages/home').render(ctx, {})
		const children = tree.children.default()
		const byId = Object.fromEntries(children.map(node => [node.props.id, node]))

		expect(byId.static.props.value).toBe('hello')
		expect(byId.expr.props.value).toBe('')
		expect(byId.expr.props['onUpdate:value']).toBeUndefined()

		expect(byId.member.props.value).toBe('Ada')
		expect(typeof byId.member.props['onUpdate:value']).toBe('function')
		byId.member.props['onUpdate:value']('Grace')
		expect(ctx.form.name).toBe('Grace')

		expect(byId.cond.props.value).toBe('fallback')
		expect(typeof byId.cond.props['onUpdate:value']).toBe('function')
		byId.cond.props['onUpdate:value']('updated')
		expect(ctx.secondary).toBe('updated')

		expect(byId.twoway.props.value).toBe('bob')
		expect(typeof byId.twoway.props['onUpdate:value']).toBe('function')
		byId.twoway.props['onUpdate:value']('carol')
		expect(ctx.username).toBe('carol')
		expect(syncCalls).toEqual([['username', 'carol']])

		expect(byId.mv.props.x).toBe('10')
		expect(byId.mv.props.y).toBe(24)
		byId.mv.props['onUpdate:y'](48)
		expect(ctx.pos.y).toBe(48)
	})

	it('omits component-host wrapper and records virtualHost metadata when options.virtualHost is true', async () => {
		const [modules] = await compile({
			'pages/home.json': JSON.stringify({ usingComponents: { 'v-row': '/components/vrow' } }),
			'pages/home.wxml': '<v-row />',
			'components/vrow.json': JSON.stringify({ component: true }),
			'components/vrow.js': 'Component({ options: { virtualHost: true, styleIsolation: "apply-shared" } })',
			'components/vrow.wxml': '<view class="left">L</view><view class="right">R</view>',
		})
		const vrow = modules.get('/components/vrow')
		expect(vrow.virtualHost).toBe(true)
		expect(vrow.styleIsolation).toBe('apply-shared')
		const rendered = vrow.render({}, {})
		expect(rendered.tag).toBe(Vue.Fragment)
		expect(rendered.children.map(node => node.props.class)).toEqual(['left', 'right'])
	})

	it('compiles componentGenerics declarations, default components, and generic:* bindings', async () => {
		const [modules] = await compile({
			'pages/home.json': JSON.stringify({
				usingComponents: {
					'selectable-group': '/components/selectable-group',
					'custom-radio': '/components/custom-radio',
				},
			}),
			'pages/home.wxml': '<view><selectable-group id="g1" generic:selectable="custom-radio" /><selectable-group id="g2" generic:selectable="view" /></view>',
			'components/selectable-group.json': JSON.stringify({
				component: true,
				componentGenerics: {
					selectable: { default: '/components/default-item' },
				},
			}),
			'components/selectable-group.wxml': '<selectable label="{{title}}" />',
			'components/custom-radio.json': JSON.stringify({ component: true }),
			'components/custom-radio.wxml': '<view class="radio">R</view>',
			'components/default-item.json': JSON.stringify({ component: true }),
			'components/default-item.wxml': '<view class="default-item">D</view>',
		})

		const group = modules.get('/components/selectable-group')
		expect(group.componentGenerics).toEqual({
			selectable: { default: '/components/default-item' },
		})
		// Default generic component must be bundled automatically
		expect(modules.get('/components/default-item')).toBeDefined()

		const pageTree = modules.get('pages/home').render({}, {})
		const [g1, g2] = pageTree.children.default()
		expect(g1.props['generic:selectable']).toBeUndefined()
		expect(g1.props['dimina-generics']).toEqual({ selectable: '/components/custom-radio' })
		expect(g2.props['dimina-generics']).toEqual({ selectable: 'builtin:view' })

		const groupVNode = group.render({ title: 'hi' }, {})
		const innerChild = groupVNode.children.default()[0]
		expect(innerChild.tag).toBe('dd-selectable')
		expect(innerChild.props.label).toBe('hi')
	})

	it('compiles WXS event handlers and change:prop observers into v-c-wxs-change directive', async () => {
		const [modules] = await compile({
			'pages/home.wxml': `
				<wxs module="w">
					module.exports = {
						onTap: function(e, owner) { return 'tapped'; },
						onProp: function(n, o) { return [n, o]; }
					};
				</wxs>
				<view id="box" bindtap="{{w.onTap}}" change:prop="{{w.onProp}}" prop="{{progress}}">hi</view>
			`,
		})
		const tree = modules.get('pages/home').render({ progress: 0.5 }, {})
		const vnode = tree.props?.id === 'box' ? tree : tree.children.default()[0]
		expect(typeof vnode.props.bindtap).toBe('function')
		expect(vnode.props['change:prop']).toBeUndefined()
		const wxsDir = (vnode.dirs || []).find(([dir]) => dir === 'c-wxs-change')
		expect(wxsDir).toBeDefined()
		expect(wxsDir[1]).toHaveLength(1)
		expect(wxsDir[1][0].prop).toBe('prop')
		expect(wxsDir[1][0].value).toBe(0.5)
		expect(typeof wxsDir[1][0].handler).toBe('function')
		expect(wxsDir[1][0].handler(1, 0)).toEqual([1, 0])
	})

	it('keeps placeholders and backticks in attribute values as plain text', async () => {
		const [modules] = await compile({
			'pages/home.wxml': [
				'<view',
				`\tcode="id is \`video-\${asset-id}\`"`,
				`\tprice="\${price}"`,
				`\tnested="{{'\${price}: ' + price}}"`,
				'/>',
			].join('\n'),
		})
		const { props } = modules.get('pages/home').render({ price: 5 }, {})
		expect(props.code).toBe(`id is \`video-\${asset-id}\``)
		expect(props.price).toBe(`\${price}`)
		expect(props.nested).toBe(`\${price}: 5`)
	})
})
