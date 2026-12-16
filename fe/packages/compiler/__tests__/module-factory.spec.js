import vm from 'node:vm'
import { describe, expect, it } from 'vitest'
import { mergeSourcemap, wrapModDefine } from '../src/core/sourcemap.js'

describe.each([false, true])('module factory with metadata=%s', (metadata) => {
	it('preserves quotes and backslashes in the module identifier', () => {
		const id = 'pages/it\'s "quoted"\\index'
		const module = { path: id, code: 'exports.value = 42;\n' }
		if (metadata) module.extraInfoCode = `globalThis.__extraInfo = ${JSON.stringify({ path: id })};\n`
		const { header, code, footer } = wrapModDefine(module)
		const factories = new Map()
		const context = { modDefine: (path, factory) => factories.set(path, factory) }
		vm.runInNewContext(header + code + footer, context)
		expect([...factories.keys()]).toEqual([id])
		expect(context.__extraInfo).toBeUndefined()
		const exports = {}
		factories.get(id)(() => {}, { exports }, exports)
		expect(exports.value).toBe(42)
		if (metadata) expect(context.__extraInfo.path).toBe(id)
		else expect(context.__extraInfo).toBeUndefined()
	})

	it('preserves the same escaped identifier in source-map bundles', () => {
		const id = 'components/it\'s "quoted"\\index'
		const module = { path: id, code: 'exports.value = 7;\n' }
		if (metadata) module.extraInfoCode = `globalThis.__extraInfo = ${JSON.stringify({ path: id })};\n`
		const { bundleCode } = mergeSourcemap([module])
		const factories = new Map()
		vm.runInNewContext(bundleCode, { modDefine: (path, factory) => factories.set(path, factory) })
		expect([...factories.keys()]).toEqual([id])
	})

	it('preserves three AMD arguments, receiver, return value and strict directives', () => {
		const module = {
			path: 'contract',
			code: [
				'"use strict";',
				'const globalThis = { user: true };',
				'return { receiver: this, args: Array.from(arguments), local: globalThis, strict: (function () { return this; })() };',
				'',
			].join('\n'),
		}
		if (metadata) module.extraInfoCode = 'globalThis.__extraInfo = {"path":"contract"};\n'
		const { header, code, footer } = wrapModDefine(module)
		let factory
		const context = { modDefine: (_id, value) => { factory = value } }
		vm.runInNewContext(header + code + footer, context)
		expect(context.__extraInfo).toBeUndefined()
		expect(factory.length).toBe(3)
		const receiver = {}
		const args = [() => {}, { exports: {} }, {}]
		const result = factory.apply(receiver, args)
		expect(result.receiver).toBe(receiver)
		expect(result.args).toEqual(args)
		expect(result.local).toEqual({ user: true })
		expect(result.strict).toBeUndefined()
		if (metadata) expect(context.__extraInfo.path).toBe('contract')
		else expect(context.__extraInfo).toBeUndefined()
	})
})
