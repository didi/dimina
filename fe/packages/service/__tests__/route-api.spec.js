import { afterEach, expect, it, vi } from 'vitest'
import { invokeAPI } from '@/api/common'
import router from '@/core/router'
import { navigateTo, redirectTo, reLaunch, switchTab } from '../src/api/core/route/index.js'

vi.mock('@/api/common', () => ({ invokeAPI: vi.fn() }))

afterEach(() => {
	vi.restoreAllMocks()
	invokeAPI.mockReset()
})

it('strips switchTab query parameters before calling the host', () => {
	vi.spyOn(router, 'getPageInfo').mockReturnValue({ route: 'pages/detail/index' })
	const options = { url: '../home/index?source=detail&embedded=a?b', success: vi.fn() }

	switchTab(options)

	expect(invokeAPI).toHaveBeenCalledWith('switchTab', { ...options, url: 'pages/home/index' })
	expect(options.url).toBe('../home/index?source=detail&embedded=a?b')
})

it('sends same-route redirects to the host so the page can be replaced and callbacks can settle', () => {
	vi.spyOn(router, 'getPageInfo').mockReturnValue({ route: 'pages/detail/index' })
	const options = { url: './index', success: vi.fn(), complete: vi.fn() }

	redirectTo(options)
	expect(invokeAPI).toHaveBeenCalledWith('redirectTo', { ...options, url: 'pages/detail/index' })
})

it.each([
	['navigateTo', navigateTo],
	['redirectTo', redirectTo],
	['reLaunch', reLaunch],
])('preserves query parameters for %s', (name, invoke) => {
	vi.spyOn(router, 'getPageInfo').mockReturnValue({ route: 'pages/detail/index' })

	invoke({ url: '../item/index?q=a?b&count=0' })

	expect(invokeAPI).toHaveBeenCalledWith(name, {
		url: 'pages/item/index?q=a?b&count=0',
		...(name === 'navigateTo' && { eventChannelId: expect.any(String) }),
	})
})
