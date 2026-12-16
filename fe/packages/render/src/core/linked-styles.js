import { resolveStyleUrls } from '@dimina/common'

// A var() shorthand with a longhand override has no serialized background or
// background-image in CSSOM. Read just its computed image before the page mounts.
// The head is hidden, so the original, incorrect URL is never requested.
function resolvePendingBackground(rule, resolve) {
	const selector = rule.selectorText
	const probe = document.createElement('meta')
	document.head.append(probe)
	let image
	try {
		rule.selectorText = 'head > meta:last-child'
		image = getComputedStyle(probe).backgroundImage
	}
	finally {
		rule.selectorText = selector
		probe.remove()
	}
	const href = image.match(/^url\("([^"]+)"\)$/)?.[1]
	if (!href) return
	const sheet = rule.parentStyleSheet.href
	const dir = new URL('.', sheet).href
	const origin = new URL(sheet).origin
	if (!href.startsWith(origin + '/')) return
	const source = href.slice(href.startsWith(dir) ? dir.length : origin.length)
	const url = resolve(source)
	if (url !== source && url !== href) {
		rule.style.setProperty('background-image', `url("${url}")`, rule.style.getPropertyPriority('background-image'))
	}
}

function resolveRules(rules, resolve) {
	for (const rule of rules) {
		if (rule.cssRules) resolveRules(rule.cssRules, resolve)
		const style = rule.style
		if (!style) continue
		for (let name of Array.from(style)) {
			let value = style.getPropertyValue(name)
			if (name === 'background-image' && !value && rule.selectorText) {
				if (!style.background) {
					resolvePendingBackground(rule, resolve)
					continue
				}
				name = 'background'
				value = style.background
			}
			const resolved = resolveStyleUrls(value, resolve)
			if (resolved !== value) style.setProperty(name, resolved, style.getPropertyPriority(name))
		}
	}
}

// A host may allow external CSS only. Keep the loaded link and its URL base,
// updating only package references in rules the browser allows us to read.
export function resolveLinkedStyleUrls(sheet, resolve) {
	let rules
	try {
		rules = sheet.cssRules
	}
	catch (error) {
		if (error.name === 'SecurityError') return
		throw error
	}
	resolveRules(rules, resolve)
}
