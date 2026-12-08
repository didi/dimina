// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { bindThemeToggle, THEME_STORAGE_KEY } from '../src/theme.js'

afterEach(() => {
	window.localStorage.clear()
	delete document.documentElement.dataset.theme
	document.documentElement.className = ''
	document.documentElement.style.colorScheme = ''
	document.head.innerHTML = ''
	document.body.innerHTML = ''
})

describe('theme toggle', () => {
	it('defaults to light mode with mobile force-dark opt-out and persists toggling between light and dark', () => {
		document.head.innerHTML = '<meta name="color-scheme" content="light only"><meta name="theme-color" content="#f7f9fc">'
		document.body.innerHTML = '<button type="button" data-theme-toggle></button>'

		bindThemeToggle(document)
		// Second bind should be idempotent and not attach duplicate click handlers.
		bindThemeToggle(document)

		const button = document.querySelector('[data-theme-toggle]')
		const meta = document.querySelector('meta[name="theme-color"]')
		const schemeMeta = document.querySelector('meta[name="color-scheme"]')
		expect(document.documentElement.dataset.theme).toBe('light')
		expect(document.documentElement.classList.contains('theme-light')).toBe(true)
		expect(document.documentElement.classList.contains('theme-dark')).toBe(false)
		expect(button.getAttribute('aria-pressed')).toBe('false')
		expect(meta.getAttribute('content')).toBe('#f7f9fc')
		expect(schemeMeta.getAttribute('content')).toBe('light only')

		button.click()
		expect(document.documentElement.dataset.theme).toBe('dark')
		expect(document.documentElement.classList.contains('theme-dark')).toBe(true)
		expect(document.documentElement.classList.contains('theme-light')).toBe(false)
		expect(button.getAttribute('aria-pressed')).toBe('true')
		expect(meta.getAttribute('content')).toBe('#0b0d14')
		expect(schemeMeta.getAttribute('content')).toBe('dark only')
		expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')

		button.click()
		expect(document.documentElement.dataset.theme).toBe('light')
		expect(document.documentElement.classList.contains('theme-light')).toBe(true)
		expect(document.documentElement.classList.contains('theme-dark')).toBe(false)
		expect(button.getAttribute('aria-pressed')).toBe('false')
		expect(meta.getAttribute('content')).toBe('#f7f9fc')
		expect(schemeMeta.getAttribute('content')).toBe('light only')
		expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light')
	})

	it('restores a previously persisted dark preference on load', () => {
		window.localStorage.setItem(THEME_STORAGE_KEY, 'dark')
		document.head.innerHTML = '<meta name="color-scheme" content="light only"><meta name="theme-color" content="#f7f9fc">'
		document.body.innerHTML = '<button type="button" data-theme-toggle></button>'

		bindThemeToggle(document)

		const button = document.querySelector('[data-theme-toggle]')
		const schemeMeta = document.querySelector('meta[name="color-scheme"]')
		expect(document.documentElement.dataset.theme).toBe('dark')
		expect(document.documentElement.classList.contains('theme-dark')).toBe(true)
		expect(schemeMeta.getAttribute('content')).toBe('dark only')
		expect(button.getAttribute('aria-pressed')).toBe('true')
	})
})
