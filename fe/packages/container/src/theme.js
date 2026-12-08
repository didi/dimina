export const THEME_STORAGE_KEY = 'dimina-demo-theme'
const LIGHT_META_COLOR = '#f7f9fc'
const DARK_META_COLOR = '#0b0d14'

export function normalizeTheme(value) {
	return value === 'dark' ? 'dark' : 'light'
}

export function getStoredTheme() {
	try {
		return normalizeTheme(window.localStorage.getItem(THEME_STORAGE_KEY))
	}
	catch {
		return 'light'
	}
}

export function getCurrentTheme() {
	return normalizeTheme(document.documentElement.dataset.theme || getStoredTheme())
}

function setDocumentColorScheme(theme) {
	const isDark = theme === 'dark'
	const rootStyle = document.documentElement.style
	// Set fallback first, then upgrade to `only light` / `only dark` to opt out of
	// mobile browser auto-darkening (Chrome Android, Safari, MIUI, Huawei, WeChat).
	rootStyle.colorScheme = isDark ? 'dark' : 'light'
	rootStyle.colorScheme = isDark ? 'only dark' : 'only light'

	const schemeMeta = document.querySelector('meta[name="color-scheme"]')
	if (schemeMeta) {
		schemeMeta.setAttribute('content', isDark ? 'dark only' : 'light only')
	}
}

export function applyTheme(theme, { persist = false } = {}) {
	const next = normalizeTheme(theme)
	const isDark = next === 'dark'
	const root = document.documentElement
	root.dataset.theme = next
	root.classList.toggle('theme-dark', isDark)
	root.classList.toggle('theme-light', !isDark)
	setDocumentColorScheme(next)

	const meta = document.querySelector('meta[name="theme-color"]')
	if (meta) meta.setAttribute('content', isDark ? DARK_META_COLOR : LIGHT_META_COLOR)
	if (persist) {
		try {
			window.localStorage.setItem(THEME_STORAGE_KEY, next)
		}
		catch {
			// Ignore storage quota or private-mode restrictions.
		}
	}
	return next
}

export function syncThemeButtons(root = document, theme = getCurrentTheme()) {
	const isDark = theme === 'dark'
	for (const button of root.querySelectorAll('[data-theme-toggle]')) {
		button.setAttribute('aria-pressed', String(isDark))
		const label = isDark ? '切换为浅色模式' : '切换为深色模式'
		button.setAttribute('aria-label', label)
		button.setAttribute('title', label)
	}
}

let storageSyncBound = false

export function bindThemeToggle(root = document) {
	const initial = applyTheme(getStoredTheme(), { persist: false })
	syncThemeButtons(root, initial)

	const onToggle = () => {
		const next = getCurrentTheme() === 'dark' ? 'light' : 'dark'
		applyTheme(next, { persist: true })
		syncThemeButtons(document, next)
	}

	for (const button of root.querySelectorAll('[data-theme-toggle]')) {
		if (button.dataset.themeBound === 'true') continue
		button.dataset.themeBound = 'true'
		button.addEventListener('click', onToggle)
	}

	if (!storageSyncBound) {
		storageSyncBound = true
		window.addEventListener('storage', (event) => {
			if (event.key !== THEME_STORAGE_KEY) return
			const synced = applyTheme(event.newValue, { persist: false })
			syncThemeButtons(document, synced)
		})
	}
}
