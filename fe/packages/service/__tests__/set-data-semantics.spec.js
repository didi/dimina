import { callback as callbackRegistry, getDataFunctionReferenceId, isDataFunctionReference } from '@dimina/common'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveDataFunction } from '../src/core/data-function'
import { resetUpdateQueues } from '../src/core/update-queue'
import runtime from '../src/core/runtime'
import { Component } from '../src/instance/component/component'
import { Page } from '../src/instance/page/page'

describe('Skyline/exparser setData semantics', () => {
	const sentMessages = []

	beforeEach(() => {
		sentMessages.length = 0
		resetUpdateQueues()
		runtime.instances = {}
		globalThis.DiminaServiceBridge.publish = vi.fn((_bridgeId, msg) => {
			sentMessages.push(msg)
			return Promise.resolve()
		})
	})

	function makePage(info = {}) {
		const page = {
			data: {},
			initd: true,
			bridgeId: 'bridge-set-data',
			__id__: 'page-set-data',
			__info__: info,
			__childPropsBindings__: {},
		}
		page.setData = Page.prototype.setData
		runtime.instances[page.bridgeId] = { [page.__id__]: page }
		return page
	}

	it('supports escaped keys and numeric bracket paths while rejecting non-numeric brackets', () => {
		const page = makePage()
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

		page.setData({
			'a\\.b.value': 1,
			'list[1].name': 'second',
			container: {},
			'container[0]': 'array-item',
			objectValue: [],
			'objectValue.name': 'object-field',
			'list[name]': 'invalid',
			'[0].value': 'invalid',
		})

		expect(page.data).toEqual({
			'a.b': { value: 1 },
			list: [undefined, { name: 'second' }],
			container: ['array-item'],
			objectValue: { name: 'object-field' },
		})
		expect(warn).toHaveBeenCalledTimes(2)
		warn.mockRestore()
	})

	it('skips undefined setData fields with WeChat warning without mutating data or firing observers', async () => {
		const calls = []
		const page = makePage({
			observers: {
				a(value) { calls.push(['a', value]) },
				b(value) { calls.push(['b', value]) },
			},
		})
		page.data = { a: 'keep', b: 1 }
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
		const done = vi.fn()

		page.setData({ a: undefined, b: 2 }, done)

		expect(page.data).toEqual({ a: 'keep', b: 2 })
		expect(calls).toEqual([['b', 2]])
		expect(warn).toHaveBeenCalledWith('Setting data field "a" to undefined is invalid.')

		await Promise.resolve()
		expect(sentMessages[0].body.updates[0].changes).toEqual([{ path: ['b'], value: 2 }])

		const onlyUndefinedDone = vi.fn()
		page.setData({ a: undefined }, onlyUndefinedDone)
		expect(page.data.a).toBe('keep')
		await Promise.resolve()
		expect(sentMessages).toHaveLength(2)
		expect(sentMessages[1].body.callbackIds).toHaveLength(1)
		callbackRegistry.invoke(sentMessages[1].body.callbackIds[0])
		expect(onlyUndefinedDone).toHaveBeenCalledTimes(1)
		warn.mockRestore()
	})

	it('clones reference values for logic and bridges functions by stable reference', async () => {
		const page = makePage()
		const shared = { value: 1 }
		const source = {
			left: shared,
			right: shared,
			createdAt: new Date('2025-01-02T03:04:05.000Z'),
			method() {},
		}

		page.setData({ item: source })
		source.left.value = 9

		expect(page.data.item).not.toBe(source)
		expect(page.data.item.left).toBe(page.data.item.right)
		expect(page.data.item.left.value).toBe(1)
		expect(page.data.item.createdAt).toBeInstanceOf(Date)
		expect(page.data.item.method).toBe(source.method)

		page.data.item.left.value = 7
		await Promise.resolve()
		const update = sentMessages[0].body.updates[0]
		const [{ value: item }] = update.changes
		expect(item).toMatchObject({
			left: { value: 1 },
			right: { value: 1 },
			createdAt: '2025-01-02T03:04:05.000Z',
		})
		expect(isDataFunctionReference(item.method)).toBe(true)
		expect(resolveDataFunction(getDataFunctionReferenceId(item.method))).toBe(source.method)
	})

	it('keeps direct and array function assignments in ordered change records', async () => {
		const page = makePage()
		const fn = () => 'value'

		page.setData({ fn, list: [fn] })

		expect(page.data.fn).toBe(fn)
		expect(page.data.list[0]).toBe(fn)

		await Promise.resolve()
		const update = sentMessages[0].body.updates[0]
		const fnReference = update.changes[0].value
		expect(isDataFunctionReference(fnReference)).toBe(true)
		expect(sentMessages[0].body.hasDataFunctions).toBe(true)
		expect(update.changes).toEqual([
			{ path: ['fn'], value: fnReference },
			{ path: ['list'], value: [fnReference] },
		])
	})

	it('runs behavior observers before component observers without old values and drains nested setData', async () => {
		const calls = []
		const page = makePage({
			behaviorObserverList: [{
				key: 'count',
				observer(...args) {
					calls.push(['behavior:count', args.length, args[0]])
					this.setData({ mirrored: args[0] })
				},
			}],
			observers: {
				count(...args) {
					calls.push(['page:count', args.length, args[0]])
				},
				mirrored(value) {
					calls.push(['page:mirrored', arguments.length, value])
				},
			},
		})

		page.setData({ count: 2 })

		expect(calls).toEqual([
			['behavior:count', 1, 2],
			['page:count', 1, 2],
			['page:mirrored', 1, 2],
		])
		expect(page.data).toEqual({ count: 2, mirrored: 2 })

		await Promise.resolve()
		expect(sentMessages[0].body.updates[0].changes).toEqual([
			{ path: ['count'], value: 2 },
			{ path: ['mirrored'], value: 2 },
		])
	})

	it('requires a deep wildcard for descendant assignments but observes ancestor replacement', () => {
		const calls = []
		const page = makePage({
			observers: {
				profile(value) {
					calls.push(['profile', value])
				},
				'profile.name'(value) {
					calls.push(['profile.name', value])
				},
				'profile.**'(value) {
					calls.push(['profile.**', value])
				},
			},
		})

		page.setData({ 'profile.name.first': 'Ada' })
		expect(calls).toEqual([
			['profile.**', { name: { first: 'Ada' } }],
		])

		calls.length = 0
		page.setData({ profile: { name: { first: 'Grace' } } })
		expect(calls).toEqual([
			['profile', { name: { first: 'Grace' } }],
			['profile.name', { first: 'Grace' }],
			['profile.**', { name: { first: 'Grace' } }],
		])
	})

	it('runs property observers in assignment order and passes the full nested update path', async () => {
		const calls = []
		const component = {
			data: { profile: { name: 'old' }, visible: false },
			initd: true,
			bridgeId: 'bridge-properties',
			__id__: 'component-properties',
			__info__: {
				properties: {
					profile: {
						observer(value, oldValue, path) {
							calls.push(['profile', value, oldValue, path])
						},
					},
					visible: {
						observer(value) {
							calls.push(['visible', value])
						},
					},
				},
			},
			__childPropsBindings__: {},
		}
		component.setData = Component.prototype.setData
		runtime.instances[component.bridgeId] = { [component.__id__]: component }

		component.setData({
			'profile.name': 'new',
			visible: true,
		})

		expect(calls).toEqual([
			['profile', 'new', undefined, ['profile', 'name']],
			['visible', true],
		])

		await Promise.resolve()
		expect(sentMessages[0].body.updates[0].changes).toEqual([
			{ path: ['profile', 'name'], value: 'new' },
			{ path: ['visible'], value: true },
		])
	})

	it('preserves each chained property assignment for property observers and render', async () => {
		const propertyCalls = []
		const component = {
			data: { count: 0 },
			initd: true,
			bridgeId: 'bridge-chained-property',
			__id__: 'component-chained-property',
			__info__: {
				observers: {
					count(value) {
						if (value === 1) {
							this.setData({ count: 2 })
						}
					},
				},
				properties: {
					count: {
						observer(value, oldValue) {
							propertyCalls.push([value, oldValue])
						},
					},
				},
			},
			__childPropsBindings__: {},
		}
		component.setData = Component.prototype.setData
		runtime.instances[component.bridgeId] = { [component.__id__]: component }

		component.setData({ count: 1 })
		expect(propertyCalls).toEqual([[1, 0], [2, 1]])

		await Promise.resolve()
		expect(sentMessages[0].body.updates[0].changes).toEqual([
			{ path: ['count'], value: 1 },
			{ path: ['count'], value: 2 },
		])
	})
	it('consumes pending observers once when an earlier observer changes their shared field', () => {
		const calls = []
		const page = makePage({
			behaviorObserverList: [{
				key: 'count',
				observer(value) {
					calls.push(['behavior', value])
					if (value === 1) this.setData({ count: 2 })
				},
			}],
			observers: {
				count(value) { calls.push(['component', value]) },
			},
		})

		page.setData({ count: 1 })

		expect(calls).toEqual([
			['behavior', 1],
			['component', 2],
			['behavior', 2],
		])
	})

})
