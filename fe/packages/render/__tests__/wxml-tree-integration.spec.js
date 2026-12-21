import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { modDefine, modRequire } from '@dimina/common'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { formatLogicModule } from '../../compiler/src/core/sourcemap.js'

let project, output, previousTarget, previousUint8
let storeInfo, getPages, compileML, compileJS, serviceEntry, renderEntry, service, serviceLoader, render, renderLoader

beforeAll(async () => {
	previousUint8 = globalThis.Uint8Array
	globalThis.Uint8Array = new TextEncoder().encode('').constructor
	globalThis.DiminaServiceBridge = { invoke: vi.fn(), publish: vi.fn() }
	window.DiminaRenderBridge = { invoke: vi.fn(), publish: vi.fn() }
	const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
	try {
		;({ storeInfo, getPages } = await import('../../compiler/src/env.js'))
		;({ compileML } = await import('../../compiler/src/core/view-compiler.js'))
		;({ compileJS } = await import('../../compiler/src/core/logic-compiler.js'))
		serviceEntry = (await import('../../service/src/index.js')).default
		renderEntry = (await import('../src/index.js')).default
		service = (await import('../../service/src/core/runtime.js')).default
		serviceLoader = (await import('../../service/src/core/loader.js')).default
		render = (await import('../src/core/runtime.js')).default
		renderLoader = (await import('../src/core/loader.js')).default
	}
	finally {
		logSpy.mockRestore()
	}
}, 30000)

afterAll(() => {
	globalThis.Uint8Array = previousUint8
})

beforeEach(() => {
	previousTarget = process.env.TARGET_PATH
	project = fs.mkdtempSync(path.join(os.tmpdir(), 'dimina-wxml-tree-'))
	output = path.join(project, 'out')
	process.env.TARGET_PATH = output
	vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(async () => {
	render?.app?.unmount()
	if (service) { service.instances = {}; service.pageStates.clear(); service.wxmlTrees.clear() }
	if (serviceLoader) serviceLoader.staticModules = {}
	if (renderLoader) {
		await renderLoader.loadResource({ runtimeType: 'game' })
		renderLoader.staticModules = {}
	}
	if (previousTarget === undefined) delete process.env.TARGET_PATH
	else process.env.TARGET_PATH = previousTarget
	if (project) fs.rmSync(project, { recursive: true, force: true })
	delete globalThis.__wxmlEventLog
	delete globalThis.__wxmlOnLoadSelection
	vi.restoreAllMocks()
	vi.unstubAllGlobals()
})

function write(name, content) {
	const filename = path.join(project, name)
	fs.mkdirSync(path.dirname(filename), { recursive: true })
	fs.writeFileSync(filename, content)
}

async function openPage(pagePath, bridgeId, componentPaths) {
	write('app.json', JSON.stringify({ pages: [pagePath] }))
	write('app.js', 'App({})')
	write('project.config.json', JSON.stringify({ appid: bridgeId }))
	storeInfo(project)
	const pages = getPages().mainPages
	await compileML(pages, null, { completedTasks: 0 })
	const logic = await compileJS(pages, null, null, { completedTasks: 0 })
	globalThis.DiminaServiceBridge = {
		invoke: vi.fn(),
		publish: vi.fn((_id, message) => window.DiminaRenderBridge.onMessage(message)),
	}
	window.DiminaRenderBridge = {
		invoke: vi.fn(),
		publish: vi.fn(payload => globalThis.DiminaServiceBridge.onMessage(JSON.parse(payload))),
	}
	serviceEntry.message.init()
	renderEntry.message.init()
	serviceLoader.staticModules = {}
	renderLoader.staticModules = {}
	service.instances = {}
	globalThis.modDefine = modDefine
	globalThis.modRequire = modRequire
	globalThis.Module = window.Module
	render.installVueRuntimeHelpers(globalThis)
	// The test shares one AMD registry between Service and Render. Load the
	// logic entries before the view bundle defines the same module IDs.
	vm.runInThisContext(logic.map(formatLogicModule).join(''))
	modRequire(pagePath)
	for (const id of componentPaths) expect(serviceLoader.getModuleByPath(id)).toBeDefined()
	vm.runInThisContext(fs.readFileSync(path.join(output, 'main', pagePath.replaceAll('/', '_') + '.js'), 'utf8'))
	const filename = pagePath.replaceAll('/', '_')
	await expect(renderLoader.loadResource({
		bridgeId, appId: bridgeId, pagePath, root: 'main', baseUrl: '/',
		resourceContents: { 'main/app.css': '', [`main/${filename}.css`]: '', [`main/${filename}.js`]: '' },
	})).resolves.toBe(true)
	globalThis.DiminaServiceBridge.onMessage({ type: 'pageShow', body: { bridgeId } })
	globalThis.DiminaServiceBridge.onMessage({ type: 'resourceLoaded', body: { bridgeId, pagePath, query: {} } })
	await vi.waitFor(() => expect(service.getPageState(bridgeId).ready).toBe(true))
	return service.getPageInstance(bridgeId)
}

it('keeps runtime directives on keyboard accessories across blocks, templates and keyed updates', async () => {
	const warn = vi.spyOn(console, 'warn')
	vi.stubGlobal('innerWidth', 390)
	vi.stubGlobal('innerHeight', 844)
	const pagePath = 'pages/accessories/index'
	write(pagePath + '.json', '{}')
	write(pagePath + '.wxml', `
		<page-meta id="settings" data-meta="{{meta}}" bindresize="resize">
			<navigation-bar title="Keyboard" class="config" />
		</page-meta>
		<input id="field" mark:field="input">
			<block wx:if="{{show}}" class="group">
				<view id="sibling"/>
				<keyboard-accessory id="toolbar" style="height:{{height}}px" max-height="{{90}}"
					data-meta="{{meta}}" mark:bar="tools" bindtap="tap"><view id="action">Action</view></keyboard-accessory>
			</block>
		</input>
		<wxs module="tools">
			module.exports.read = function(e, owner) { owner.callMethod("readBar", e.instance.getDataset()) }
		</wxs>
		<template name="bars">
			<keyboard-accessory wx:for="{{items}}" wx:key="id" wx:if="{{item.visible}}"
				id="bar-{{item.id}}" style="height:{{item.height}}px" data-row="{{item}}" bindtap="{{tools.read}}" />
			<view id="tail" />
		</template>
		<textarea id="memo"><template is="bars" data="{{items}}" class="group" /></textarea>
		<input><keyboard-accessory id="plain" dimina-apply-directives="text">Plain</keyboard-accessory></input>
	`)
	write(pagePath + '.js', `Page({
		data: { show: true, height: 44, meta: { id: 1 }, items: [{ id: 1, visible: true, height: 36 }] },
		tap(e) { this.taps = (this.taps || []).concat(e) },
		readBar(data) { this.barData = data },
		resize(e) { this.resized = e.currentTarget }
	})`)
	const page = await openPage(pagePath, 'keyboard-accessories', [])
	const setData = data => new Promise(resolve => page.setData(data, resolve))
	const panel = document.getElementById('toolbar')
	expect(document.getElementById('plain').textContent).toBe('Plain')
	expect(document.querySelector('.dd-input-wrapper #sibling')).not.toBeNull()
	expect(document.querySelector('.dd-textarea-wrapper #tail')).not.toBeNull()
	expect(panel.closest('.dd-root-portal-page')).not.toBeNull()
	expect(panel.style.height).toBe('44px')
	expect(panel.style.maxHeight).toBe('90px')
	expect(panel.style.visibility).toBe('hidden')
	document.getElementById('field').focus()
	await setData({ meta: { id: 2 }, height: 60 })
	expect(panel.style.visibility).toBe('visible')
	expect(panel.style.height).toBe('60px')
	document.getElementById('action').click()
	window.dispatchEvent(new Event('resize'))
	expect(page.taps).toMatchObject([{
		target: { id: 'action' }, currentTarget: { id: 'toolbar', dataset: { meta: { id: 2 } } },
		mark: { field: 'input', bar: 'tools' },
	}])
	expect(page.resized).toMatchObject({ id: 'settings', dataset: { meta: { id: 2 } } })
	const [bars] = await new Promise(resolve => page.createSelectorQuery().selectAll('#toolbar')
		.fields({ id: true, computedStyle: ['height'] }).exec(resolve))
	expect(bars).toEqual([{ id: 'toolbar', height: '60px' }])
	await setData({ 'meta.id': 3 })
	document.getElementById('action').click()
	expect(page.taps.map(event => event.currentTarget.dataset)).toEqual([{ meta: { id: 2 } }, { meta: { id: 3 } }])
	expect(document.getElementById('bar-1').style.height).toBe('36px')
	document.getElementById('memo').focus()
	await setData({ show: false, items: [{ id: 1, visible: false }, { id: 2, visible: true, height: 48 }] })
	expect(document.getElementById('toolbar')).toBeNull()
	expect(document.getElementById('bar-1')).toBeNull()
	const bar = document.getElementById('bar-2')
	expect(bar.closest('.dd-root-portal-page')).not.toBeNull()
	expect(bar.style.visibility).toBe('visible')
	expect(bar.style.height).toBe('48px')
	await setData({ 'items[1].name': 'updated' })
	bar.click()
	expect(page.barData).toEqual({ row: { id: 2, visible: true, height: 48, name: 'updated' } })
	expect(warn.mock.calls.filter(([message]) => /Runtime directive|Extraneous non-props|diminaApplyDirectives/.test(message))).toEqual([])
})

it('distinguishes built-ins from custom aliases and keeps isolated keyboard styles in their declaring scope', async () => {
	const pagePath = 'pages/field/index'
	const fieldPath = '/components/field/index'
	write(pagePath + '.json', JSON.stringify({ usingComponents: { 'navigation-bar': fieldPath } }))
	write(pagePath + '.wxml', `<navigation-bar id="custom" generic:tools="keyboard-accessory"
		style="width:{{size}}px" data-size="{{size}}" label="{{size}}" />`)
	write(pagePath + '.js', 'Page({data:{size:42}})')
	write(fieldPath + '.json', '{"component":true,"styleIsolation":"isolated","componentGenerics":{"tools":true}}')
	write(fieldPath + '.js', 'Component({properties:{label:Number}})')
	write(fieldPath + '.wxml', `<input>
		<tools class="tools" style="height:{{label}}px">{{label}}</tools>
	</input>`)
	const page = await openPage(pagePath, 'custom-field', [fieldPath])
	const host = document.getElementById('custom')
	expect(host.style.width).toBe('42px')
	const [custom] = await new Promise(resolve => page.createSelectorQuery().select('#custom')
		.fields({ dataset: true }).exec(resolve))
	expect(custom.dataset).toEqual({ size: 42 })
	const panel = document.querySelector('.tools')
	const scope = path => 'data-v-' + renderLoader.getModuleByPath(path).moduleInfo.id
	expect(panel.hasAttribute(scope(fieldPath))).toBe(true)
	expect(panel.hasAttribute(scope(pagePath))).toBe(false)
	await new Promise(resolve => page.setData({ size: 66 }, resolve))
	expect(host.style.width).toBe('66px')
	expect(panel.style.height).toBe('66px')
	expect(panel.textContent).toBe('66')
})

it('keeps virtual host bindings off both single and multiple internal roots', async () => {
	const warn = vi.spyOn(console, 'warn')
	const pagePath = 'pages/virtual-host/index'
	const rowPath = '/components/virtual-row/index'
	const pairPath = '/components/virtual-pair/index'
	write(pagePath + '.json', JSON.stringify({ usingComponents: { row: rowPath, pair: pairPath } }))
	write(pagePath + '.wxml', `<view>
		<row id="one" label="{{name}}" style="height:{{size}}px" bindchange="changed" />
		<pair id="two" label="{{name}}" style="height:{{size}}px" />
	</view>`)
	write(pagePath + '.js', 'Page({ data: { name: "A", size: 42 }, changed(e) { this.changedId = e.currentTarget.id } })')
	for (const path of [rowPath, pairPath]) {
		write(path + '.json', '{"component":true,"virtualHost":true}')
		write(path + '.js', 'Component({properties:{label:String,style:String}})')
		write(path + '.wxml', '<view class="inner" style="height:10px">{{label}} {{style}}</view>' +
			(path === pairPath ? '<view class="extra"/>' : ''))
	}
	const page = await openPage(pagePath, 'virtual-host-directives', [rowPath, pairPath])
	const elements = [...document.querySelectorAll('.inner')]
	expect(elements.map(el => el.style.height)).toEqual(['10px', '10px'])
	for (const id of ['one', 'two']) {
		const child = page.selectComponent('#' + id)
		expect(page.__childPropsBindings__[child.__id__].label.expression).toBe('name')
	}
	await new Promise(resolve => page.setData({ size: 66, name: 'B' }, resolve))
	expect(elements.map(el => el.textContent)).toEqual(['B height:66px', 'B height:66px'])
	expect(elements.map(el => el.style.height)).toEqual(['10px', '10px'])
	page.selectComponent('#one').triggerEvent('change')
	expect(page.changedId).toBe('one')
	expect(warn.mock.calls.filter(([message]) => String(message).includes('Runtime directive'))).toEqual([])
})

it.each(['regular', 'single', 'multiple'])('keeps change observers and property bindings on the declaring scope of a %s host', async (mode) => {
	const pagePath = `pages/observer-${mode}/index`
	const childPath = `/components/observer-${mode}/index`
	write(pagePath + '.json', JSON.stringify({ usingComponents: { card: childPath } }))
	write(pagePath + '.wxml', `<wxs module="observer">
		module.exports.read = function(next, prev, owner, instance) {
			var state = instance.getState()
			state.count = (state.count || 0) + 1
			instance.setStyle({width: '99px'})
			owner.callMethod("record", {next: next, prev: prev, count: state.count, dataset: instance.getDataset()})
		}
	</wxs>
	<card id="child" data-item="{{item}}" label="{{name}}" change:label="{{observer.read}}"
		dimina-prop-bindings="{{business}}" />`)
	write(pagePath + '.js', `Page({
		data: { name: 'A', item: { key: 1 }, business: 'first' },
		record(e) { this.records = (this.records || []).concat(e) }
	})`)
	write(childPath + '.json', JSON.stringify({ component: true, virtualHost: mode !== 'regular' }))
	write(childPath + '.js', 'Component({properties:{label:String,diminaPropBindings:String}})')
	write(childPath + '.wxml', '<view class="row" style="width:20px">{{label}}-{{diminaPropBindings}}</view>'
		+ (mode === 'multiple' ? '<view/>' : ''))
	const page = await openPage(pagePath, 'observer-' + mode, [childPath])
	const row = document.querySelector('.row')
	const child = page.selectComponent('#child')
	expect(row.textContent).toBe('A-first')
	expect(page.__childPropsBindings__[child.__id__].label.expression).toBe('name')
	await new Promise(resolve => page.setData({ name: 'B', 'item.key': 2, business: 'second' }, resolve))
	await new Promise(resolve => page.setData({ name: 'B' }, resolve))
	expect(row.textContent).toBe('B-second')
	expect(row.style.width).toBe('20px')
	if (mode === 'regular') expect(document.getElementById('child').style.width).toBe('99px')
	expect(page.records).toEqual([
		{ next: 'A', count: 1, dataset: { item: { key: 1 } } },
		{ next: 'B', prev: 'A', count: 2, dataset: { item: { key: 2 } } },
	])
})

it('resolves generic defaults and overrides per instance inside a slotted named template', async () => {
	const warn = vi.spyOn(console, 'warn')
	const pagePath = 'pages/choices/index'
	const list = '/components/choices/list'
	const frame = '/components/choices/frame'
	const card = '/components/choices/card'
	const fallback = '/components/choices/default'
	write(pagePath + '.json', JSON.stringify({ usingComponents: { list, card } }))
	write(pagePath + '.wxml', '<list id="defaults"/><list id="custom" generic:choice="card" caption-class="{{caption}}"/>')
	write(pagePath + '.js', 'Page({data:{caption:"large"}})')
	write(frame + '.json', '{"component":true}')
	write(frame + '.js', 'Component({})')
	write(frame + '.wxml', '<view><slot/></view>')
	write(list + '.json', JSON.stringify({
		component: true, usingComponents: { frame }, componentGenerics: { choice: { default: fallback } },
	}))
	write(list + '.js', `Component({
		externalClasses: ['caption-class'],
		data: { flag: '', title: 'A', name: 'unrelated', color: 'red', size: 30 },
		methods: { selected(e) { this.hits = (this.hits || []).concat(e.currentTarget) } }
	})`)
	write(list + '.wxml', `<template name="row">
		<choice id="option" enabled flag="{{flag}}" dimina-apply-directives="{{name}}"
			data-label="{{name}}" item-class="{{color}}" style="height:{{size}}px" bindselect="selected"/>
		<view class="caption caption-class">{{name}}</view>
	</template><frame><template is="row" data="{{flag, name: title, color, size}}"/></frame>`)
	for (const path of [card, fallback]) {
		write(path + '.json', JSON.stringify({ component: true, virtualHost: path === card }))
		write(path + '.js', `Component({
			externalClasses: ['item-class'],
			properties: { flag: Boolean, enabled: Boolean, diminaApplyDirectives: String, style: String },
			methods: { choose() { this.triggerEvent('select') } }
		})`)
		write(path + '.wxml', `<view class="inner item-class" style="height:11px" bindtap="choose"
			>{{flag}}-{{enabled}}-{{diminaApplyDirectives}}-{{style}}</view>` + (path === card ? '<view class="sibling"/>' : ''))
	}
	const page = await openPage(pagePath, 'slotted-generics', [list, card])
	const custom = page.selectComponent('#custom')
	const option = custom.selectComponent('#option')
	const normal = document.querySelector('#defaults #option')
	const item = document.querySelector('#custom .inner')
	const caption = document.querySelector('#custom .caption')
	expect(normal.style.height).toBe('30px')
	expect(normal.textContent).toBe('false-true-A-height:30px')
	expect(item.textContent).toBe(normal.textContent)
	expect(item.classList.contains('red')).toBe(true)
	expect(caption.classList.contains('large')).toBe(true)
	expect(document.querySelector('#custom .sibling').hasAttribute('data-dd-external-class-scope')).toBe(false)
	expect(document.querySelector('#custom #option')).toBeNull()
	item.classList.add('runtime')
	item.click()
	await new Promise(resolve => custom.setData({ name: 'ignored' }, resolve))
	expect(option.data.diminaApplyDirectives).toBe('A')
	const update = new Promise(resolve => custom.setData({ flag: 'x', title: 'B', color: 'blue', size: 60 }, resolve))
	expect(option.data.diminaApplyDirectives).toBe('B')
	await update
	await new Promise(resolve => page.setData({ caption: 'small' }, resolve))
	item.click()
	expect(custom.hits).toMatchObject([{ id: 'option', dataset: { label: 'A' } }, { id: 'option', dataset: { label: 'B' } }])
	expect(item.style.height).toBe('11px')
	expect(item.textContent).toBe('true-true-B-height:60px')
	expect(item.classList.contains('blue')).toBe(true)
	expect(item.classList.contains('red')).toBe(false)
	expect(item.classList.contains('runtime')).toBe(true)
	expect(caption.classList.contains('small')).toBe(true)
	expect(caption.classList.contains('large')).toBe(false)
	expect(normal.textContent).toBe('false-true-A-height:30px')
	await new Promise(resolve => custom.setData({ color: '' }, resolve))
	expect(item.classList.contains('blue')).toBe(false)
	expect(item.hasAttribute('data-dd-external-class-scope')).toBe(false)
	expect(warn.mock.calls.filter(([message]) => /Runtime directive|Extraneous|Failed to resolve/.test(message))).toEqual([])
})

it('syncs slotted properties from their declaring component and leaves keyed bindings on the correct row', async () => {
	const pagePath = 'pages/slotted/index'
	const frame = '/components/slotted/frame'
	const row = '/components/slotted/row'
	write(pagePath + '.json', JSON.stringify({ usingComponents: { frame, row } }))
	write(pagePath + '.js', 'Page({data:{name:"outer", items:[{id:1,name:"one"},{id:2,name:"two"}]}})')
	write(pagePath + '.wxml', `<frame id="frame">
		<row id="single" label="{{name}}" />
		<row wx:for="{{items}}" wx:key="id" id="row-{{item.id}}" label="{{item.name}}" />
	</frame>`)
	write(frame + '.json', '{"component":true}')
	write(frame + '.js', 'Component({data:{name:"inner"}})')
	write(frame + '.wxml', '<slot/>')
	write(row + '.json', '{"component":true,"virtualHost":true}')
	write(row + '.js', 'Component({properties:{label:String}})')
	write(row + '.wxml', '<view class="label">{{label}}</view><view/>')
	const page = await openPage(pagePath, 'slotted-props', [frame, row])
	const single = page.selectComponent('#single')
	const first = page.selectComponent('#row-1')
	const container = page.selectComponent('#frame')
	const updated = new Promise(resolve => page.setData({ name: 'updated' }, resolve))
	expect(single.data.label).toBe('updated')
	await updated
	await new Promise(resolve => container.setData({ name: 'ignored' }, resolve))
	expect(single.data.label).toBe('updated')
	await new Promise(resolve => page.setData({ items: [{ id: 2, name: 'two' }, { id: 1, name: 'moved' }] }, resolve))
	expect(page.selectComponent('#row-1')).toBe(first)
	expect(first.data.label).toBe('moved')
	expect([...document.querySelectorAll('.label')].map(el => el.textContent)).toEqual(['updated', 'two', 'moved'])
	await new Promise(resolve => page.setData({ items: [] }, resolve))
	expect(page.__childPropsBindings__[first.__id__]).toBeUndefined()
})

it('keeps forwarded native generics on the declaring component for events, style and model bindings', async () => {
	const pagePath = 'pages/fields/index'
	const form = '/components/fields/form'
	const group = '/components/fields/group'
	const frame = '/components/fields/frame'
	write(pagePath + '.json', JSON.stringify({ usingComponents: { form } }))
	write(pagePath + '.wxml', '<form id="form" generic:cell="view" generic:editor="input"/>')
	write(pagePath + '.js', 'Page({})')
	write(form + '.json', JSON.stringify({
		component: true, usingComponents: { group, frame }, componentGenerics: { cell: true, editor: true },
	}))
	write(form + '.wxml', '<frame><group id="group" generic:box="cell" generic:field="editor"/></frame>')
	write(form + '.js', 'Component({})')
	write(frame + '.json', '{"component":true,"componentGenerics":{"cell":true,"editor":true}}')
	write(frame + '.wxml', '<slot/>')
	write(frame + '.js', 'Component({})')
	write(group + '.json', '{"component":true,"componentGenerics":{"box":true,"field":true}}')
	write(group + '.wxml', `<template name="edit"><field id="editor" model:value="{{word}}"/></template>
		<template name="row"><template is="edit" data="{{word: item.text}}"/></template>
		<box id="box" style="height:{{size}}px" data-meta="{{meta}}" bindtap="tap">
			<view id="action">{{entry.text}}</view>
		</box><template is="row" data="{{item: entry}}"/>`)
	write(group + '.js', `Component({
		data: { word: 'unrelated', entry: { text: 'initial' }, size: 20, meta: { key: 1 } },
		methods: { tap(e) { this.events = (this.events || []).concat(e) } }
	})`)
	const page = await openPage(pagePath, 'forwarded-generics', [form])
	const owner = page.selectComponent('#form').selectComponent('#group')
	const box = document.getElementById('box')
	const action = document.getElementById('action')
	expect(box.style.height).toBe('20px')
	expect(box.hasAttribute('dimina-wxml-style')).toBe(false)
	expect(box._ddEventBindings.map(binding => binding.nodeType)).toEqual(['node'])
	action.click()
	await new Promise(resolve => owner.setData({ size: 40, 'meta.key': 2 }, resolve))
	action.click()
	expect(box.style.height).toBe('40px')
	expect(owner.events.map(e => [e.target.id, e.currentTarget.id, e.currentTarget.dataset])).toEqual([
		['action', 'box', { meta: { key: 1 } }], ['action', 'box', { meta: { key: 2 } }],
	])
	const input = document.querySelector('input')
	expect(input.value).toBe('initial')
	input.value = 'updated'
	input.dispatchEvent(new Event('input', { bubbles: true }))
	await vi.waitFor(() => expect(action.textContent).toBe('updated'))
	expect(owner.data.entry.text).toBe('updated')
	expect(owner.data.word).toBe('unrelated')
})

it.each([
	['Object', false],
	['Object', true],
	['generic', false],
	['generic', true],
])('updates the JSON type of a stable-key %s property in a loop (initial object: %s)', async (schema, initialAsObject) => {
	const pagePath = `pages/json-type/${schema}-${initialAsObject}/index`
	const componentPath = `/components/json-type/${schema}-${initialAsObject}/index`
	write(pagePath + '.json', JSON.stringify({ usingComponents: { 'type-probe': componentPath } }))
	write(pagePath + '.wxml', '<type-probe wx:for="{{rows}}" wx:key="id" id="typed" payload="{{item.asObject ? {} : []}}"/>')
	write(pagePath + '.js', `Page({data:{rows:[{id:'stable',asObject:${initialAsObject}}]}})`)
	write(componentPath + '.json', '{"component":true}')
	write(componentPath + '.wxml', '<view><text id="json-type">{{payload == null ? "unset" : payload.length === undefined ? "object" : "array"}}</text></view>')
	write(componentPath + '.js', `Component({properties:{payload:{type:${schema === 'Object' ? 'Object' : 'null'},observer(value){
		this.__jsonKinds = this.__jsonKinds || []
		this.__jsonKinds.push(Array.isArray(value) ? 'array' : 'object')
	}}}})`)
	const page = await openPage(pagePath, `json-type-${schema}-${initialAsObject}`, [componentPath])
	const component = page.selectComponent('#typed')
	const initialKind = initialAsObject ? 'object' : 'array'
	await vi.waitFor(() => expect(document.getElementById('json-type')?.textContent).toBe(initialKind))
	expect(Array.isArray(component.data.payload)).toBe(!initialAsObject)
	expect(page.__childPropsBindings__[component.__id__].payload.renderOnly).toBe(true)
	const initialObservers = component.__jsonKinds.slice()
	const publish = window.DiminaRenderBridge.publish
	publish.mockClear()

	const expectedKind = initialAsObject ? 'array' : 'object'
	await new Promise(resolve => page.setData({ 'rows[0].asObject': !initialAsObject }, resolve))
	expect(page.selectComponent('#typed')).toBe(component)
	expect(Array.isArray(component.data.payload)).toBe(initialAsObject)
	expect(component.data.payload).toEqual(initialAsObject ? [] : {})
	expect(document.getElementById('json-type')?.textContent).toBe(expectedKind)
	expect(component.__jsonKinds).toEqual([...initialObservers, expectedKind])
	const updates = publish.mock.calls.map(([payload]) => JSON.parse(payload))
		.filter(message => message.type === 't' && message.body.moduleId === component.__id__ && message.body.methodName === 'tO')
	expect(updates).toHaveLength(1)
	expect(updates[0].body.event).toEqual({ payload: initialAsObject ? [] : {} })

	await new Promise(resolve => page.setData({ 'rows[0].asObject': !initialAsObject }, resolve))
	expect(component.__jsonKinds).toEqual([...initialObservers, expectedKind])
})

it('uses the committed WXML tree across rendering, sync Service queries and layout queries', async () => {
	globalThis.__wxmlEventLog = []
	const pagePath = 'pages/wxml-tree/index'
	const outerPath = '/components/outer/index'
	const leafPath = '/components/leaf/index'
	write(pagePath + '.json', JSON.stringify({ usingComponents: { outer: outerPath, leaf: leafPath } }))
	write(pagePath + '.wxml', `<view id="wrap" class="wrapper" mark:global="page">
		<outer id="outer" class="outer" mark:entry="host" bindchange="onChange"><leaf id="slotted" class="slotted" mark:entry="slotted"/><leaf slot="first" id="named-first" class="ordered-slot"/><leaf slot="second" id="named-second" class="ordered-slot"/></outer>
		<leaf wx:for="{{rows}}" wx:key="id" id="{{item.id}}" class="card active" label="{{item.id}}"/>
	</view>`)
	write(pagePath + '.js', `Page({data:{rows:[{id:'a'},{id:'b'}]},onLoad(){globalThis.__wxmlOnLoadSelection=this.selectComponent('#wrap > .outer')?.id},onChange(e){globalThis.__wxmlEventLog.push(['page',e.target.id,e.currentTarget.id,e.mark])}})`)
	write('components/outer/index.json', JSON.stringify({ component: true, usingComponents: { leaf: leafPath } }))
	write('components/outer/index.wxml', '<view id="inside" class="inside" mark:entry="inside" mark:local="outer" bindchange="onInside"><leaf id="inner" class="leaf" mark:entry="leaf" bindchange="onLeaf"/><slot/><slot name="second"/><slot name="first"/></view><view class="other-root"/>')
	write('components/outer/index.js', `Component({options:{multipleSlots:true},methods:{onLeaf(e){globalThis.__wxmlEventLog.push(['leaf',e.target.id,e.currentTarget.id,e.mark])},onInside(e){globalThis.__wxmlEventLog.push(['inside',e.target.id,e.currentTarget.id,e.mark])}}})`)
	write('components/leaf/index.json', JSON.stringify({ component: true }))
	write('components/leaf/index.wxml', '<view class="leaf-root"><text>{{label}}</text></view>')
	write('components/leaf/index.js', 'Component({properties:{label:String}})')
	const page = await openPage(pagePath, 'wxml-tree-integration', [leafPath, outerPath])
	expect(globalThis.__wxmlOnLoadSelection).toBe('outer')
	const outer = page.selectComponent('#wrap > .outer')
	expect(outer).not.toBeNull()
	expect(page.selectComponent('.leaf')).toBeNull()
	expect(page.selectAllComponents('.card.active').map(node => node.id)).toEqual(['a', 'b'])
	expect(page.selectComponent('.outer .slotted')?.id).toBe('slotted')
	expect([...document.querySelectorAll('[id^="named-"]')].map(node => node.id)).toEqual(['named-second', 'named-first'])
	expect(page.selectAllComponents('.outer > .ordered-slot').map(node => node.id)).toEqual(['named-first', 'named-second'])
	const inner = page.selectComponent('.outer >>> .inside > .leaf')
	expect(inner?.id).toBe('inner')
	expect(outer.selectComponent('.inside > .leaf')).toBe(inner)
	inner.triggerEvent('change', {}, { bubbles: true, composed: true })
	expect(globalThis.__wxmlEventLog).toEqual([
		['leaf', 'inner', 'inner', { entry: 'leaf', local: 'outer' }],
		['inside', 'inner', 'inside', { entry: 'leaf', local: 'outer' }],
		['page', 'outer', 'outer', { entry: 'host', global: 'page' }],
	])
	globalThis.__wxmlEventLog.length = 0
	page.selectComponent('.slotted').triggerEvent('change', {}, { bubbles: true, composed: true })
	expect(globalThis.__wxmlEventLog).toEqual([
		['inside', '', 'inside', { entry: 'inside', local: 'outer' }],
		['page', 'slotted', 'outer', { entry: 'slotted', global: 'page' }],
	])
	const native = render.nativeEventInfo(document.querySelector('#inner .leaf-root'), document.querySelector('#wrap'), page.__id__)
	expect(native).toEqual({
		target: { id: 'outer', dataset: {}, offsetLeft: 0, offsetTop: 0 },
		currentTargetDataset: {}, mark: { entry: 'host', global: 'page' },
	})
	await new Promise(resolve => page.setData({ rows: [{ id: 'b' }, { id: 'a' }] }, resolve))
	expect(page.selectAllComponents('#a, .card, #b').map(node => node.id)).toEqual(['b', 'a'])
	const responses = await new Promise(resolve => page.createSelectorQuery()
		.select('#missing').boundingClientRect()
		.select('.card').fields({ id: true, size: true, properties: ['label'] })
		.selectViewport().fields({ id: true, mark: true, rect: true, size: true })
		.exec(resolve))
	expect(responses).toHaveLength(3)
	expect(responses[0]).toBeNull()
	expect(responses[1]).toEqual({ id: 'b', width: 0, height: 0, label: 'b' })
	expect(responses[2]).toEqual({ id: '', mark: {}, left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 })
	await new Promise(resolve => page.setData({ rows: [{ id: 'a' }] }, resolve))
	expect(page.selectComponent('#b')).toBeNull()
	expect(page.selectAllComponents('.card').map(node => node.id)).toEqual(['a'])
	const visible = await new Promise(resolve => page.createSelectorQuery().select('.outer >>> .leaf-root').fields({ dataset: true }).exec(resolve))
	expect(visible[0].dataset).toEqual({})
})

it('publishes a popup commit once before its callback without measuring or resending the page', async () => {
	const pagePath = 'pages/popup/index'
	write(pagePath + '.json', '{}')
	write(pagePath + '.wxml', `<view id="form">
		<view wx:for="{{fields}}" wx:key="id" class="field" data-value="{{item.value}}"/>
		<view wx:if="{{open}}" class="mask {{active ? 'active' : ''}}"/>
		<view wx:if="{{open}}" id="sheet" class="sheet {{active ? 'active' : ''}}">
			<view wx:for="{{rows}}" wx:key="*this" id="row-{{item}}" class="option" data-value="{{item}}"/>
		</view>
	</view>`)
	write(pagePath + '.js', 'Page({data:{fields:Array.from({length:40},(_,id)=>({id,value:id})),open:false,active:false,rows:[]}})')
	const page = await openPage(pagePath, 'popup-commit', [])
	const collect = vi.spyOn(await import('../src/core/rendered-wxml-tree'), 'collectRenderedWxmlTree')
	const left = vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockReturnValue(11)
	const top = vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockReturnValue(21)
	const publish = window.DiminaRenderBridge.publish
	async function update(data) {
		publish.mockClear()
		collect.mockClear()
		const selected = await new Promise(resolve => page.setData(data, () => resolve(page.selectAllComponents('.active'))))
		await Promise.resolve()
		expect.soft(collect).toHaveBeenCalledTimes(1)
		expect.soft(left).not.toHaveBeenCalled()
		expect.soft(top).not.toHaveBeenCalled()
		const messages = publish.mock.calls.map(([payload]) => JSON.parse(payload)).filter(msg => msg.type === 'mW')
		expect(messages).toHaveLength(1)
		return { selected, body: messages[0].body }
	}
	const rows = Array.from({ length: 80 }, (_, index) => index)
	const mounted = await update({ open: true, rows })
	expect(mounted.selected).toEqual([])
	expect(page.selectAllComponents('.option')).toHaveLength(80)
	expect.soft(JSON.stringify(mounted.body)).not.toContain('field')
	const transition = await update({ active: true })
	expect(transition.selected).toEqual([null, null])
	expect.soft(transition.body.changes).toHaveLength(2)
	expect.soft(transition.body.order).toBeUndefined()
	expect.soft(JSON.stringify(transition.body)).not.toContain('option')
	const row = document.getElementById('row-5')
	const form = document.getElementById('form')
	expect(render.nativeEventInfo(row, form, page.__id__).target).toEqual({
		id: 'row-5', dataset: { value: 5 }, offsetLeft: 11, offsetTop: 21,
	})
	left.mockReturnValue(15)
	expect(render.nativeEventInfo(row, form, page.__id__).target.offsetLeft).toBe(15)
	left.mockClear()
	top.mockClear()
	publish.mockClear()
	await new Promise(resolve => page.setData({ 'fields[0].value': 42 }, resolve))
	expect(publish.mock.calls.some(([payload]) => JSON.parse(payload).type === 'mW')).toBe(false)
	const field = document.querySelector('.field')
	expect(render.nativeEventInfo(field, form, page.__id__).target.dataset).toEqual({ value: 42 })
	left.mockClear()
	top.mockClear()
	expect((await update({ open: false })).selected).toEqual([])
	expect(page.selectAllComponents('.option')).toEqual([])
})

it('commits nested dataset and mark writes even when Vue reuses the bound objects', async () => {
	globalThis.__wxmlEventLog = []
	const pagePath = 'pages/event-data/index'
	const leafPath = '/components/event-data/index'
	write(pagePath + '.json', JSON.stringify({ usingComponents: { leaf: leafPath } }))
	write(pagePath + '.wxml', `<view data-parent="{{parent}}" mark:step="{{step}}" bindchange="onChange">
		<leaf id="leaf" data-info="{{info}}"/>
	</view>`)
	write(pagePath + '.js', `Page({
		data: { parent: { index: 1 }, step: { index: 1 }, info: { index: 1 } },
		onChange(e) {
			globalThis.__wxmlEventLog.push([e.target.dataset.info.index, e.currentTarget.dataset.parent.index, e.mark.step.index])
		}
	})`)
	write(leafPath + '.json', '{"component":true}')
	write(leafPath + '.wxml', '<view/>')
	write(leafPath + '.js', 'Component({})')
	const page = await openPage(pagePath, 'event-data', [leafPath])
	const leaf = page.selectComponent('#leaf')
	for (const path of ['parent.index', 'step.index', 'info.index']) {
		await new Promise(resolve => page.setData({ [path]: 2 }, () => {
			leaf.triggerEvent('change', {}, { bubbles: true })
			resolve()
		}))
	}
	expect(globalThis.__wxmlEventLog).toEqual([[1, 2, 1], [1, 2, 2], [2, 2, 2]])
	page.setData({ 'info.index': 3 })
	await vi.waitFor(() => expect(leaf.dataset.info.index).toBe(3))
})

it('preserves distinct component and ancestor offsets when a custom event bubbles', async () => {
	globalThis.__wxmlEventLog = []
	const pagePath = 'pages/event-offset/index'
	const leafPath = '/components/event-offset/index'
	write(pagePath + '.json', JSON.stringify({ usingComponents: { leaf: leafPath } }))
	write(pagePath + '.wxml', '<view id="parent" bindchange="onChange"><leaf id="leaf" bindchange="onChange"/></view>')
	write(pagePath + '.js', `Page({
		onChange({ target, currentTarget }) {
			globalThis.__wxmlEventLog.push([target.offsetLeft, target.offsetTop, currentTarget.id, currentTarget.offsetLeft, currentTarget.offsetTop])
		}
	})`)
	write(leafPath + '.json', '{"component":true}')
	write(leafPath + '.wxml', '<view/>')
	write(leafPath + '.js', 'Component({})')
	vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function () { return this.id === 'parent' ? 15 : 3 })
	vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function () { return this.id === 'parent' ? 36 : 7 })
	const page = await openPage(pagePath, 'event-offset', [leafPath])
	page.selectComponent('#leaf').triggerEvent('change', {}, { bubbles: true })
	expect(globalThis.__wxmlEventLog).toEqual([[3, 7, 'leaf', 3, 7], [3, 7, 'parent', 15, 36]])
})

it('keeps component hosts and their event ancestors current across attribute and structure changes', async () => {
	globalThis.__wxmlEventLog = []
	const pagePath = 'pages/patch/index'
	const leafPath = '/components/patch/index'
	write(pagePath + '.json', JSON.stringify({ usingComponents: { leaf: leafPath } }))
	write(pagePath + '.wxml', `<view id="parent" mark:step="{{step}}" data-index="{{step}}" bindchange="onChange">
		<leaf wx:if="{{show}}" id="{{name}}" data-info="{{info}}"/>
	</view>`)
	write(pagePath + '.js', `Page({
		data:{show:true,name:'first',step:1,info:{index:1}},
		onChange(e){globalThis.__wxmlEventLog.push([e.target.id,e.target.dataset.info.index,e.currentTarget.dataset.index,e.mark.step])}
	})`)
	write(leafPath + '.json', '{"component":true}')
	write(leafPath + '.wxml', '<view/>')
	write(leafPath + '.js', 'Component({})')
	const page = await openPage(pagePath, 'patch-events', [leafPath])
	const leaf = page.selectComponent('#first')
	const update = data => new Promise(resolve => page.setData(data, resolve))
	await update({ name: 'second', step: 2, 'info.index': 2 })
	expect(page.selectComponent('#first')).toBeNull()
	expect(page.selectComponent('#second')).toBe(leaf)
	expect(leaf.dataset.info.index).toBe(2)
	leaf.triggerEvent('change', {}, { bubbles: true })
	await update({ show: false, step: 3 })
	expect(page.selectAllComponents('#parent, #second')).toEqual([null])
	await update({ show: true, step: 4 })
	await vi.waitFor(() => expect(page.selectComponent('#second')).toBeTruthy())
	const replacement = page.selectComponent('#second')
	expect(replacement).not.toBe(leaf)
	replacement.triggerEvent('change', {}, { bubbles: true })
	expect(globalThis.__wxmlEventLog).toEqual([['second', 2, 2, 2], ['second', 2, 4, 4]])
})

it('dispatches movable-view scale with the owner and its WXML ancestor marks', async () => {
	globalThis.__wxmlEventLog = []
	vi.stubGlobal('ResizeObserver', class {
		observe() {}
		disconnect() {}
	})
	const pagePath = 'pages/movable-scale/index'
	write(pagePath + '.json', '{}')
	write(pagePath + '.wxml', `
		<movable-area id="area" mark:source="area" mark:outer="outer" scale-area>
			<movable-view id="view" mark:source="view" scale bindscale="onScale" />
		</movable-area>
	`)
	write(pagePath + '.js', `Page({ onScale(event) {
		globalThis.__wxmlEventLog.push([event.target.id, event.currentTarget.id, event.mark])
	} })`)
	await openPage(pagePath, 'movable-scale-integration', [])

	const area = document.getElementById('area')
	const dispatchPinch = (type, distance) => area.dispatchEvent(Object.assign(
		new Event(type, { bubbles: true, cancelable: true }),
		{ touches: [{ clientX: 0, clientY: 0 }, { clientX: distance, clientY: 0 }] },
	))
	dispatchPinch('touchstart', 5)
	dispatchPinch('touchmove', 10)

	await vi.waitFor(() => expect(globalThis.__wxmlEventLog).toEqual([
		['view', 'view', { source: 'view', outer: 'outer' }],
	]))
})

it('renders uni-app Vue 2 $root data in pages, components and named templates', async () => {
	const pagePath = 'pages/uni-app/index'
	const componentPath = '/components/uni-app/index'
	write(pagePath + '.json', JSON.stringify({ usingComponents: { 'root-probe': componentPath } }))
	write(pagePath + '.wxml', `
		<view id="page-value">{{$root.f0}}</view>
		<text class="root-row" wx:for="{{$root.l0}}" wx:key="id">{{item.label}}</text>
		<template name="fragment"><text id="fragment-value">{{$root.f0}}</text></template>
		<template is="fragment" data="{{$root: $root}}"/>
		<root-probe id="probe" value="{{$root.f0}}"><text id="slot-value">{{$root.f0}}</text></root-probe>
	`)
	write(pagePath + '.js', `Component({ lifetimes: { attached() {
		this.setData({ $root: { f0: 'initial', l0: [{ id: 'row', label: 'first row' }] } })
	} } })`)
	write(componentPath.slice(1) + '.json', '{"component":true}')
	write(componentPath.slice(1) + '.wxml', `
		<view><text id="incoming-value">{{value}}</text>
		<text id="component-value" wx:if="{{$root}}">{{$root.f0}}</text><slot/></view>
	`)
	write(componentPath.slice(1) + '.js', 'Component({properties:{value:String}})')
	const page = await openPage(pagePath, 'uni-app-root-integration', [componentPath])
	const text = id => document.getElementById(id)?.textContent
	expect(text('page-value')).toBe('initial')
	expect(text('fragment-value')).toBe('initial')
	expect(text('incoming-value')).toBe('initial')
	expect(text('slot-value')).toBe('initial')
	expect(document.querySelector('.root-row')?.textContent).toBe('first row')
	expect(document.getElementById('component-value')).toBeNull()

	const component = page.selectComponent('#probe')
	await new Promise(resolve => component.setData({ '$root.f0': 'local' }, resolve))
	expect(text('component-value')).toBe('local')
	await new Promise(resolve => page.setData({ '$root.f0': 'updated', '$root.l0[0].label': 'updated row' }, resolve))
	expect(text('page-value')).toBe('updated')
	expect(text('fragment-value')).toBe('updated')
	expect(text('incoming-value')).toBe('updated')
	expect(text('slot-value')).toBe('updated')
	expect(document.querySelector('.root-row')?.textContent).toBe('updated row')
	expect(text('component-value')).toBe('local')
})

it('applies the isolation modes delivered by component registration before rendering', async () => {
	const pagePath = 'pages/style-options/index'
	const components = {
		applied: {
			logic: `function createComponent(definition) {
				const options = Object.assign({ addGlobalClass: true }, definition.options)
				return Object.assign({}, definition, { options })
			}
			Component(createComponent({ data: { expanded: false } }))`,
			template: '<text id="applied-content">applied</text><text wx:if="{{expanded}}" id="added-content">added</text>',
		},
		'legacy-off': {
			logic: `function createOptions() { return { addGlobalClass: false } }
			Component({ options: { addGlobalClass: true, ...createOptions() } })`,
		},
		configured: {
			logic: 'Component({ options: Object.assign({}, { addGlobalClass: true }) })',
			styleIsolation: 'isolated',
		},
		overridden: {
			logic: `function createOptions() { return { styleIsolation: 'isolated', addGlobalClass: true } }
			Component({ options: { styleIsolation: 'shared', ...createOptions() } })`,
		},
		shared: {
			logic: "Component({ options: Object.assign({}, { styleIsolation: 'shared' }) })",
		},
	}
	const usingComponents = Object.fromEntries(Object.keys(components).map(name => [name, `/components/${name}`]))
	write(pagePath + '.json', JSON.stringify({ usingComponents }))
	write(pagePath + '.js', 'Page({})')
	write(pagePath + '.wxml', `<view><text id="page-content">page</text>${Object.keys(components)
		.map(name => `<${name} id="${name}-component" />`).join('')}</view>`)
	for (const [name, { logic, styleIsolation, template }] of Object.entries(components)) {
		write(`components/${name}.json`, JSON.stringify({ component: true, styleIsolation }))
		write(`components/${name}.js`, logic)
		write(`components/${name}.wxml`, `<view>${template ?? `<text id="${name}-content">${name}</text>`}</view>`)
	}

	const page = await openPage(pagePath, 'dynamic-style-isolation', Object.values(usingComponents))
	const { appStyleScopeId, id: pageScopeId } = renderLoader.getModuleByPath(pagePath).moduleInfo
	const appScope = `data-v-${appStyleScopeId}`
	const pageScope = `data-v-${pageScopeId}`
	const sharedScope = name => `data-v-${renderLoader.getModuleByPath(usingComponents[name]).moduleInfo.id}`
	const content = name => document.getElementById(`${name}-content`)
	await vi.waitFor(() => expect(content('applied')?.hasAttribute(appScope)).toBe(true))
	expect(content('applied').hasAttribute(pageScope)).toBe(true)
	expect(content('shared').hasAttribute(appScope)).toBe(true)
	expect(content('page').hasAttribute(sharedScope('shared'))).toBe(true)
	expect(content('page').hasAttribute(sharedScope('overridden'))).toBe(false)
	for (const name of ['legacy-off', 'configured', 'overridden']) {
		expect(content(name).hasAttribute(appScope)).toBe(false)
		expect(content(name).hasAttribute(pageScope)).toBe(false)
		expect(content(name).hasAttribute(sharedScope('shared'))).toBe(false)
	}

	await new Promise(resolve => page.selectComponent('#applied-component').setData({ expanded: true }, resolve))
	await vi.waitFor(() => expect(content('added')?.hasAttribute(appScope)).toBe(true))
	expect(content('added').hasAttribute(pageScope)).toBe(true)
})

it('keeps the inner style boundary when virtual hosts share and replace a root', async () => {
	const pagePath = 'pages/virtual-style-boundary/index'
	const outerPath = '/components/virtual-style/outer'
	const isolatedPath = '/components/virtual-style/isolated'
	const appliedPath = '/components/virtual-style/apply-shared'
	write(pagePath + '.json', JSON.stringify({ usingComponents: { outer: outerPath } }))
	write(pagePath + '.js', "Page({ data: { mode: 'isolated', expanded: false } })")
	write(pagePath + '.wxml', '<view id="style-page"><outer mode="{{mode}}" expanded="{{expanded}}" /></view>')
	write('components/virtual-style/outer.json', JSON.stringify({
		component: true,
		virtualHost: true,
		usingComponents: { isolated: isolatedPath, applied: appliedPath },
	}))
	write('components/virtual-style/outer.js', `
		function createOptions() { return { addGlobalClass: true } }
		Component({ options: createOptions(), properties: { mode: String, expanded: Boolean } })
	`)
	write('components/virtual-style/outer.wxml', `
		<isolated wx:if="{{mode === 'isolated'}}" />
		<applied wx:elif="{{mode === 'apply-shared'}}" />
		<view wx:else><text id="own-content">outer content</text></view>
		<view wx:if="{{expanded}}"><text id="sibling-content">sibling content</text></view>
	`)
	for (const mode of ['isolated', 'apply-shared']) {
		write(`components/virtual-style/${mode}.json`, JSON.stringify({ component: true, virtualHost: true, styleIsolation: mode }))
		write(`components/virtual-style/${mode}.js`, 'Component({})')
		write(`components/virtual-style/${mode}.wxml`, `<view id="${mode}-root"><text id="${mode}-content">${mode}</text></view>`)
	}

	const page = await openPage(pagePath, 'nested-virtual-style-boundary', [outerPath, isolatedPath, appliedPath])
	const { appStyleScopeId, id: pageScopeId } = renderLoader.getModuleByPath(pagePath).moduleInfo
	const appScope = `data-v-${appStyleScopeId}`
	const pageScope = `data-v-${pageScopeId}`
	const hasSharedScopes = node => [node?.hasAttribute(appScope), node?.hasAttribute(pageScope)]
	await vi.waitFor(() => expect(hasSharedScopes(document.getElementById('style-page'))).toEqual([true, true]))
	const expectContentScopes = async (mode, shared, phase) => {
		const id = `${mode}-content`
		await vi.waitFor(() => expect(document.getElementById(id)).not.toBeNull())
		expect.soft(hasSharedScopes(document.getElementById(id)), `${phase} ${mode} content`).toEqual([shared, shared])
	}

	await expectContentScopes('isolated', false, 'initial')
	const isolatedRoot = document.getElementById('isolated-root')
	expect(isolatedRoot.getAttribute('data-dd-style-isolation')).toBe('isolated')
	expect(document.getElementById('sibling-content')).toBeNull()
	await new Promise(resolve => page.setData({ expanded: true }, resolve))
	await expectContentScopes('sibling', true, 'sibling mounted')
	expect(document.getElementById('isolated-root')).toBe(isolatedRoot)
	expect.soft(isolatedRoot.getAttribute('data-dd-style-isolation')).toBe('isolated')
	await expectContentScopes('isolated', false, 'sibling mounted')

	for (const [mode, shared] of [['own', true], ['apply-shared', true], ['isolated', false]]) {
		await new Promise(resolve => page.setData({ mode }, resolve))
		await expectContentScopes(mode, shared, 'replacement')
	}
})

it('writes model values back to the owning page and component in Service', async () => {
	const pagePath = 'pages/model-binding/index'
	const componentPath = '/components/model-binding/index'
	write(pagePath + '.json', JSON.stringify({ usingComponents: { 'model-probe': componentPath } }))
	write(pagePath + '.wxml', `
		<input id="page-model" model:value="{{form.name}}"/>
		<text id="page-model-value">{{form.name}}</text>
		<model-probe id="model-probe"/>
	`)
	write(pagePath + '.js', 'Page({data:{form:{name:"page initial"}}})')
	write(componentPath + '.json', '{"component":true}')
	write(componentPath + '.wxml', `
		<view><input id="component-model" model:value="{{name}}"/>
		<text id="component-model-value">{{name}}</text></view>
	`)
	write(componentPath + '.js', 'Component({data:{name:"component initial"}})')
	const page = await openPage(pagePath, 'model-binding-integration', [componentPath])
	const component = page.selectComponent('#model-probe')

	const pageInput = document.querySelector('input#page-model')
	const componentInput = document.querySelector('input#component-model')
	expect(pageInput?.value).toBe('page initial')
	expect(componentInput?.value).toBe('component initial')

	pageInput.value = 'page edited'
	pageInput.dispatchEvent(new Event('input', { bubbles: true }))
	componentInput.value = 'component edited'
	componentInput.dispatchEvent(new Event('input', { bubbles: true }))

	await vi.waitFor(() => {
		expect(document.getElementById('page-model-value')?.textContent).toBe('page edited')
		expect(document.getElementById('component-model-value')?.textContent).toBe('component edited')
		expect(page.data.form.name).toBe('page edited')
		expect(component.data.name).toBe('component edited')
	})
})


async function openSyncedJsonProbe(name, filter) {
	const pagePath = `pages/${name}/index`
	const componentPath = `/components/${name}/index`
	write(pagePath + '.json', JSON.stringify({ usingComponents: { 'type-probe': componentPath } }))
	write(pagePath + '.wxml', '<type-probe id="typed" payload="{{asObject ? {} : []}}"/>')
	write(pagePath + '.js', 'Page({data:{asObject:true}})')
	write(componentPath + '.json', '{"component":true}')
	write(componentPath + '.wxml', '<view><text id="kind">{{payload.items ? "normalized" : payload.length === undefined ? "object" : "array"}}</text></view>')
	write(componentPath + '.js', `Component({properties:{payload:{
		type: Object,
		${filter}
		observer(value) {
			this.kinds = this.kinds || []
			this.kinds.push(Array.isArray(value) ? 'array' : 'object')
		}
	}}})`)
	const page = await openPage(pagePath, name, [componentPath])
	const child = page.selectComponent('#typed')
	expect(page.__childPropsBindings__[child.__id__].payload.renderOnly).toBeFalsy()
	expect(document.getElementById('kind')?.textContent).toBe('object')
	child.kinds = []
	return { page, child }
}

it('keeps the filtered child value when a synced JSON binding changes type', async () => {
	const { page, child } = await openSyncedJsonProbe('json-filter',
		'filter(value) { return Array.isArray(value) ? { items: value } : value },')
	await new Promise(resolve => page.setData({ asObject: false }, resolve))
	expect(child.data.payload).toEqual({ items: [] })
	expect(document.getElementById('kind')?.textContent).toBe('normalized')
})

it.each([false, true])('ignores a stale JSON echo after two synced updates (filter: %s)', async (filtered) => {
	const { page, child } = await openSyncedJsonProbe(`json-echo-${filtered}`,
		filtered ? 'filter(value) { return value },' : '')
	page.setData({ asObject: false })
	expect(child.kinds).toEqual(['array'])
	// Flush the first Service batch without waiting for its Render response.
	await Promise.resolve()
	await new Promise(resolve => page.setData({ asObject: true }, resolve))
	expect(document.getElementById('kind')?.textContent).toBe('object')
	expect.soft(child.data.payload).toEqual({})
	expect(child.kinds).toEqual(['array', 'object'])
})

async function openMixedBindingProbe(name, { scalar = false, filter = '' } = {}) {
	const pagePath = `pages/${name}/index`
	const childPath = `/components/${name}/index`
	const data = { value: scalar ? 1 : { n: 0 }, rows: [{ n: 0 }], idx: 0 }
	write(pagePath + '.json', JSON.stringify({ usingComponents: { 'test-probe': childPath } }))
	write(pagePath + '.wxml', '<test-probe id="mixed" value="{{value}}" aux="{{rows[idx]}}"/>')
	write(pagePath + '.js', `Page({ data: ${JSON.stringify(data)} })`)
	write(childPath + '.json', '{"component":true}')
	write(childPath + '.wxml', `<view><text id="value">{{${scalar ? 'value' : 'value.n'}}}</text><text id="aux">{{aux.n}}</text></view>`)
	write(childPath + '.js', `Component({
		properties: {
			value: {
				type: ${scalar ? 'Number' : 'Object'},
				${filter}
				observer(v) {
					this.propLog = this.propLog || []
					this.propLog.push(typeof v === 'number' ? v : v.n)
				}
			},
			aux: Object
		},
		observers: {
			value(v) {
				this.dataLog = this.dataLog || []
				this.dataLog.push(typeof v === 'number' ? v : v.n)
			},
			'value, aux'(value, aux) {
				this.pairs = this.pairs || []
				this.pairs.push([value, aux.n])
			}
		}
	})`)
	const page = await openPage(pagePath, name, [childPath])
	const child = page.selectComponent('#mixed')
	const bindings = page.__childPropsBindings__[child.__id__]
	expect(bindings.value.renderOnly).toBeFalsy()
	expect(bindings.aux.renderOnly).toBe(true)
	child.propLog = []
	child.dataLog = []
	child.pairs = []
	const update = changes => new Promise(resolve => page.setData(changes, resolve))
	return { page, child, update }
}

it.each([false, true])('observes returning to a previously synced object in a mixed binding (filter: %s)', async (filtered) => {
	const { child, update } = await openMixedBindingProbe(`mixed-echo-${filtered}`, {
		filter: filtered ? 'filter(v) { return v },' : '',
	})
	await update({ value: { n: 1 } })
	await update({ value: { n: 2 }, 'rows[0].n': 1 })
	await update({ value: { n: 1 }, 'rows[0].n': 2 })

	expect(document.getElementById('value')?.textContent).toBe('1')
	expect(document.getElementById('aux')?.textContent).toBe('2')
	expect.soft(child.data.value).toEqual({ n: 1 })
	expect.soft(child.propLog).toEqual([1, 2, 1])
	expect(child.dataLog).toEqual([1, 2, 1])
})

it('keeps both data observer calls for equal scalar assignments after a mixed update', async () => {
	const { page, child, update } = await openMixedBindingProbe('mixed-scalar', { scalar: true })
	page.setData({ value: 1, 'rows[0].n': 1 })
	await update({ value: 1 })

	expect(document.getElementById('aux')?.textContent).toBe('1')
	expect(child.propLog).toEqual([])
	expect(child.dataLog).toEqual([1, 1])
})

it('does not swallow a new equal object assignment delegated to Render', async () => {
	const { child, update } = await openMixedBindingProbe('mixed-equal')
	await update({ value: { n: 1 } })
	await update({ value: { n: 1 }, 'rows[0].n': 1 })

	expect(child.propLog).toEqual([1, 1])
	expect(child.dataLog).toEqual([1, 1])
})

it('keeps changed scalar assignments in order and resumes synchronous updates in the next batch', async () => {
	const { page, child, update } = await openMixedBindingProbe('mixed-order', { scalar: true })
	page.setData({ value: 2, 'rows[0].n': 1 })
	await update({ value: 3 })

	expect.soft(child.dataLog).toEqual([2, 3])
	expect.soft(child.propLog).toEqual([2, 3])
	expect.soft(child.pairs).toEqual([[2, 1], [3, 1]])
	expect(child.data.value).toBe(3)
	expect(document.getElementById('value')?.textContent).toBe('3')
	const next = update({ value: 4 })
	expect(child.data.value).toBe(4)
	await next
	expect(child.dataLog).toEqual([2, 3, 4])
})

it.each([false, true])('commits the filtered value before both callbacks for overlapping writes (scalar: %s)', async (scalar) => {
	const { page, child } = await openMixedBindingProbe(`mixed-filter-${scalar}`, {
		scalar,
		filter: scalar ? 'filter(v) { return v * 10 },' : 'filter(v) { return { n: v.n * 10 } },',
	})
	const calls = []
	await new Promise(resolve => {
		page.setData({ value: scalar ? 2 : { n: 2 }, 'rows[0].n': 1 }, () => {
			calls.push(['first', document.getElementById('value')?.textContent])
		})
		page.setData({ value: scalar ? 3 : { n: 3 } }, () => {
			calls.push(['second', document.getElementById('value')?.textContent])
			resolve()
		})
	})
	expect(child.data.value).toEqual(scalar ? 30 : { n: 30 })
	expect(calls).toEqual([['first', '30'], ['second', '30']])
	if (scalar) expect(child.dataLog).toEqual([20, 30])
})

it.each([false, true])('keeps an in-flight mixed assignment ahead of the next batch (scalar: %s)', async (scalar) => {
	const { page, child, update } = await openMixedBindingProbe(`mixed-in-flight-${scalar}`, { scalar })
	page.setData({ value: scalar ? 2 : { n: 2 }, 'rows[0].n': 1 })
	await Promise.resolve()
	await update({ value: scalar ? 3 : { n: 3 } })
	expect.soft(child.dataLog).toEqual([2, 3])
	expect(child.data.value).toEqual(scalar ? 3 : { n: 3 })
	expect(document.getElementById('value')?.textContent).toBe('3')
})
