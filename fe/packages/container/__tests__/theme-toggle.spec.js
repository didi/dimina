// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { bindThemeToggle, THEME_STORAGE_KEY } from '../src/theme.js'

afterEach(() => {
	window.localStorage.clear()
	delete document.documentElement.dataset.theme
	document.head.innerHTML = ''
	document.body.innerHTML = ''
})

describe('theme toggle', () => {
	it('defaults to light mode and persists toggling between light and dark', () => {
		document.head.innerHTML = '<meta name="theme-color" content="#f7f9fc">'
		document.body.innerHTML = '<button type="button" data-theme-toggle></button>'

		bindThemeToggle(document)

		const button = document.querySelector('[data-theme-toggle]')
		const meta = document.querySelector('meta[name="theme-color"]')
		expect(document.documentElement.dataset.theme).toBe('light')
		expect(button.getAttribute('aria-pressed')).toBe('false')
		expect(meta.getAttribute('content')).toBe('#f7f9fc')

		button.click()
		expect(document.documentElement.dataset.theme).toBe('dark')
		expect(button.getAttribute('aria-pressed')).toBe('true')
		expect(meta.getAttribute('content')).toBe('#0b0d14')
		expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')

		button.click()
		expect(document.documentElement.dataset.theme).toBe('light')
		expect(button.getAttribute('aria-pressed')).toBe('false')
		expect(meta.getAttribute('content')).toBe('#f7f9fc')
		expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light')
	})

	it('restores a previously persisted dark preference on load', () => {
		window.localStorage.setItem(THEME_STORAGE_KEY, 'dark')
		document.head.innerHTML = '<meta name="theme-color" content="#f7f9fc">'
		document.body.innerHTML = '<button type="button" data-theme-toggle></button>'

		bindThemeToggle(document)

		const button = document.querySelector('[data-theme-toggle]')
		expect(document.documentElement.dataset.theme).toBe('dark')
		expect(button.getAttribute('aria-pressed')).toBe('true')
	})
})
