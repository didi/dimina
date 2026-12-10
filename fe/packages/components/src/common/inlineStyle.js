import { subscribeRpxPixelConversion, transformRpx } from '@dimina/common'

const templates = new WeakMap()
const scripts = new WeakMap()
const documents = new WeakMap()
const scratchStyles = new WeakMap()

function readDeclaration(style, name) {
	return { value: style.getPropertyValue(name), priority: style.getPropertyPriority(name) }
}

function snapshot(style) {
	return new Map(Array.from(style, name => [name, readDeclaration(style, name)]))
}

function sameDeclaration(left, right) {
	return left?.value === right?.value && left?.priority === right?.priority
}

function appendStyle(style, css) {
	if (!css.trim()) return
	const previous = style.cssText
	style.cssText = `${previous}${previous && !previous.trim().endsWith(';') ? ';' : ''}${css}`
}

function restoreTemplate(el, state) {
	const current = snapshot(el.style)
	for (const [name, { applied }] of state.declarations) {
		if (!sameDeclaration(current.get(name), applied)) {
			state.overwritten.add(name)
			continue
		}
		el.style.removeProperty(name)
	}
	for (const [name, { previous }] of state.declarations) {
		if (previous && !state.overwritten.has(name)) el.style.setProperty(name, previous.value, previous.priority)
	}
	state.declarations.clear()
}

function applyTemplate(el, state) {
	const css = transformRpx(state.value)
	if (typeof css !== 'string' || !css.trim()) return

	const before = snapshot(el.style)
	appendStyle(el.style, css)
	const after = snapshot(el.style)
	for (const name of new Set([...before.keys(), ...after.keys()])) {
		const previous = before.get(name)
		const applied = after.get(name)
		if (sameDeclaration(previous, applied)) continue
		if (state.overwritten.has(name)) {
			el.style.setProperty(name, previous?.value ?? '', previous?.priority ?? '')
		}
		else {
			state.declarations.set(name, { previous, applied })
		}
	}
}

function applyScriptSource(style, source, value) {
	if (source.property) style.setProperty(source.property, value)
	else appendStyle(style, value)
}

function scriptDeclarations(el, source, value) {
	const doc = el.ownerDocument
	let scratch = scratchStyles.get(doc)
	if (!scratch) {
		scratch = doc.createElement('div').style
		scratchStyles.set(doc, scratch)
	}
	scratch.cssText = ''
	applyScriptSource(scratch, source, value)
	return snapshot(scratch)
}

function refreshScript(el, tracked) {
	const declarationsBySource = new Map()
	for (const [name, { source, applied }] of tracked) {
		if (!sameDeclaration(readDeclaration(el.style, name), applied)) {
			tracked.delete(name)
			continue
		}
		if (!declarationsBySource.has(source)) {
			declarationsBySource.set(source, scriptDeclarations(el, source, transformRpx(source.value)))
		}
		const next = declarationsBySource.get(source).get(name)
		if (next) {
			el.style.setProperty(name, next.value, next.priority)
			tracked.set(name, { source, applied: readDeclaration(el.style, name) })
		}
	}
}

function updateTracking(el) {
	const doc = el.ownerDocument
	const template = templates.get(el)?.value
	const needsRefresh = (typeof template === 'string' && template.includes('rpx')) || scripts.get(el)?.size
	let state = documents.get(doc)
	if (needsRefresh && !state) {
		const elements = new Set()
		const unsubscribe = subscribeRpxPixelConversion(() => {
			for (const element of elements) {
				const template = templates.get(element)
				if (template) restoreTemplate(element, template)
				const tracked = scripts.get(element)
				if (tracked) refreshScript(element, tracked)
				if (template) applyTemplate(element, template)
				updateTracking(element)
			}
		})
		const observer = new doc.defaultView.MutationObserver((records) => {
			if (!records.some(record => record.removedNodes.length)) return
			for (const element of elements) {
				if (element.isConnected) continue
				elements.delete(element)
				scripts.delete(element)
			}
			state.disconnectIfEmpty()
		})
		observer.observe(doc, { childList: true, subtree: true })
		state = {
			elements,
			disconnectIfEmpty() {
				if (elements.size) return
				observer.disconnect()
				unsubscribe()
				documents.delete(doc)
			},
		}
		documents.set(doc, state)
	}
	if (needsRefresh) state.elements.add(el)
	else if (state) {
		state.elements.delete(el)
		state.disconnectIfEmpty()
	}
}

function updateTemplate(el, { value }) {
	const state = { value, declarations: new Map(), overwritten: new Set() }
	templates.set(el, state)
	applyTemplate(el, state)
	updateTracking(el)
}

export const inlineStyleDirective = {
	mounted: updateTemplate,
	beforeUpdate(el) {
		// Let Vue patch the component's own declarations after removing the WXML overlay.
		const state = templates.get(el)
		if (state) restoreTemplate(el, state)
	},
	updated: updateTemplate,
	unmounted(el) {
		templates.delete(el)
		scripts.delete(el)
		updateTracking(el)
	},
}

function writeScriptStyle(el, source) {
	const value = transformRpx(source.value)
	applyScriptSource(el.style, source, value)

	const template = templates.get(el)
	const hasTemplate = typeof template?.value === 'string' && template.value.trim()
	const responsive = source.value.includes('rpx')
	let tracked = scripts.get(el)
	if (!tracked && !responsive && !hasTemplate) return
	if (!tracked && responsive) {
		tracked = new Map()
		scripts.set(el, tracked)
	}
	for (const [name, applied] of scriptDeclarations(el, source, value)) {
		if (!sameDeclaration(readDeclaration(el.style, name), applied)) continue
		if (hasTemplate) {
			// A WXS write can replace the source even when both lengths resolve to the same px.
			template.overwritten.add(name)
			template.declarations.delete(name)
		}
		if (responsive) tracked.set(name, { source, applied })
		else tracked?.delete(name)
	}
}

export function applyWxsStyle(el, style) {
	if (!el?.style) return
	if (typeof style === 'string') {
		writeScriptStyle(el, { value: style })
	}
	else if (style && typeof style === 'object') {
		for (const [key, value] of Object.entries(style)) {
			if (value == null) continue
			const property = key.startsWith('--') ? key : key.replace(/[A-Z]/g, '-$&').toLowerCase()
			writeScriptStyle(el, { property, value: String(value) })
		}
	}
	updateTracking(el)
}
