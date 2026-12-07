import { callback } from '@dimina/common'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createSelectorQuery } from '../src/api/core/wxml/selector-query'
import router from '../src/core/router'
import message from '../src/core/message'

beforeEach(() => {
	vi.spyOn(router, 'getPageInfo').mockReturnValue({ id: 'page-a', bridgeId: 'page-a', __id__: 'module-a' })
	vi.spyOn(message, 'send').mockImplementation(() => {})
})
afterEach(() => { callback.remove(); vi.restoreAllMocks() })

it('keeps its creation page when navigation happens before the first task or execution', () => {
	const query = createSelectorQuery()
	vi.mocked(router.getPageInfo).mockReturnValue({ id: 'page-b', bridgeId: 'page-b', __id__: 'module-b' })
	query.select('#target').boundingClientRect().exec()
	expect(message.send).toHaveBeenLastCalledWith(expect.objectContaining({ body: expect.objectContaining({
		bridgeId: 'page-a', params: expect.objectContaining({ tasks: [expect.objectContaining({ moduleId: 'module-a' })] }),
	}) }))
})

it('routes an explicitly selected old component to its own bridge', () => {
	const component = {
		__id__: 'old-component',
		bridgeId: 'old-page',
		$scope: { __id__: 'unrelated-component', bridgeId: 'unrelated-page' },
	}
	createSelectorQuery().in(component).select('.node').boundingClientRect().exec()
	expect(message.send).toHaveBeenLastCalledWith(expect.objectContaining({ body: expect.objectContaining({
		bridgeId: 'old-page', params: expect.objectContaining({ tasks: [expect.objectContaining({ moduleId: 'old-component' })] }),
	}) }))
})

it('uses the component inside a $scope wrapper for both the module and the bridge', () => {
	const query = createSelectorQuery()
	const wrapped = { bridgeId: 'wrapper-page', $scope: { __id__: 'old-component', bridgeId: 'old-page' } }
	expect(query.in(wrapped)).toBe(query)
	query.select('.node').boundingClientRect()
	query.in({ $scope: { __id__: 'sibling-component', bridgeId: 'old-page' } }).select('.sibling').boundingClientRect().exec()
	const { bridgeId, params } = message.send.mock.calls[0][0].body
	expect(bridgeId).toBe('old-page')
	expect(params.tasks.map(task => task.moduleId)).toEqual(['old-component', 'sibling-component'])
})

it('keeps the original bridge when a wrapper belongs to a different page after queuing', () => {
	vi.spyOn(console, 'error').mockImplementation(() => {})
	const query = createSelectorQuery().select('#first').boundingClientRect()
	query.in({ bridgeId: 'page-a', $scope: { __id__: 'module-b', bridgeId: 'page-b' } })
		.select('#second').boundingClientRect().exec()
	expect(console.error).toHaveBeenCalledOnce()
	const { bridgeId, params } = message.send.mock.calls[0][0].body
	expect(bridgeId).toBe('page-a')
	expect(params.tasks.map(task => task.moduleId)).toEqual(['module-a', 'module-a'])
})

it('warns about an invalid $scope without clearing the selected component', () => {
	vi.spyOn(console, 'warn').mockImplementation(() => {})
	const query = createSelectorQuery().in({ __id__: 'component-a', bridgeId: 'page-a' })
	query.in({ bridgeId: 'page-a', $scope: {} }).select('#target').boundingClientRect().exec()
	expect(console.warn).toHaveBeenCalledOnce()
	const { bridgeId, params } = message.send.mock.calls[0][0].body
	expect(bridgeId).toBe('page-a')
	expect(params.tasks[0].moduleId).toBe('component-a')
})

it('ignores a cross-page in() after the first task fixes the query page', () => {
	vi.spyOn(console, 'error').mockImplementation(() => {})
	const query = createSelectorQuery().select('#first').boundingClientRect()
	query.in({ __id__: 'module-b', bridgeId: 'page-b' }).select('#second').boundingClientRect().exec()
	expect(console.error).toHaveBeenCalledOnce()
	const { bridgeId, params } = message.send.mock.calls[0][0].body
	expect(bridgeId).toBe('page-a')
	expect(params.tasks.map(task => task.moduleId)).toEqual(['module-a', 'module-a'])
})
