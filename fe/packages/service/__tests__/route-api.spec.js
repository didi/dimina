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

it('does not mutate caller options in reLaunch', () => {
	vi.spyOn(router, 'getPageInfo').mockReturnValue({ route: 'pages/detail/index' })
	const options = Object.freeze({ url: '../home/index?from=1' })

	expect(() => reLaunch(options)).not.toThrow()
	expect(invokeAPI).toHaveBeenCalledWith('reLaunch', { url: 'pages/home/index?from=1' })
	expect(options.url).toBe('../home/index?from=1')
})

it.each([
	['switchTab', switchTab],
	['reLaunch', reLaunch],
	['redirectTo', redirectTo],
	['navigateTo', navigateTo],
])('rejects missing or non-string url for %s instead of throwing synchronously', async (name, invoke) => {
	vi.spyOn(router, 'getPageInfo').mockReturnValue({ route: 'pages/detail/index' })

	await expect(invoke()).rejects.toMatchObject({
		errMsg: expect.stringContaining(`${name}:fail`),
	})
	await expect(invoke({ url: 123 })).rejects.toMatchObject({
		errMsg: expect.stringContaining(`${name}:fail`),
	})

	const fail = vi.fn()
	const complete = vi.fn()
	const result = invoke({ url: '', fail, complete })
	expect(result).toBeUndefined()
	expect(fail).toHaveBeenCalledWith(expect.objectContaining({
		errMsg: expect.stringContaining(`${name}:fail`),
	}))
	expect(complete).toHaveBeenCalledWith(expect.objectContaining({
		errMsg: expect.stringContaining(`${name}:fail`),
	}))
	expect(invokeAPI).not.toHaveBeenCalled()
})

it('treats navigateTo with undefined callback fields as promise mode', async () => {
	vi.spyOn(router, 'getPageInfo').mockReturnValue({ route: 'pages/detail/index' })
	invokeAPI.mockResolvedValue({ errMsg: 'navigateTo:ok' })

	const res = await navigateTo({ url: '../item/index', success: undefined, fail: undefined })
	expect(res.errMsg).toBe('navigateTo:ok')
	expect(res.eventChannel).toBeDefined()
	expect(invokeAPI).toHaveBeenCalledWith('navigateTo', expect.objectContaining({
		url: 'pages/item/index',
		eventChannelId: expect.any(String),
	}))
	expect(invokeAPI.mock.calls[0][1]).not.toHaveProperty('success')
})
