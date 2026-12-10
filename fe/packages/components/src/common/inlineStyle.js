import { subscribeRpxPixelConversion, transformRpx } from '@dimina/common'

const templates = new WeakMap()
const scripts = new WeakMap()
const documents = new WeakMap()
const scratchStyles = new WeakMap()

function readDeclaration(style, name) {
	return { value: style.getPropertyValue(name), priority: style.getPropertyPriority(name) }
}

// CSSOM serializes the full shorthand even when its var() longhands have no
// individually readable value. Read declaration names without splitting values.
function declarationOrder(css) {
	const names = []
	let start = 0
	let depth = 0
	let hasName = false
	for (const match of css.matchAll(/"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\\[\s\S]|[()[\]{}:;]/g)) {
		const token = match[0]
		if ('([{'.includes(token)) depth++
		else if (')]}'.includes(token)) depth--
		else if (!depth && token === ':' && !hasName) {
			names.push(css.slice(start, match.index).trim())
			hasName = true
		}
		else if (!depth && token === ';') {
			start = match.index + 1
			hasName = false
		}
	}
	return names
}

function snapshot(style) {
	const declarations = new Map()
	let hasPendingShorthand = false
	for (const name of Array.from(style)) {
		const declaration = readDeclaration(style, name)
		if (declaration.value) declarations.set(name, declaration)
		else hasPendingShorthand = true
	}
	if (hasPendingShorthand) {
		for (const name of declarationOrder(style.cssText)) {
			if (declarations.has(name)) continue
			const declaration = readDeclaration(style, name)
			if (declaration.value) declarations.set(name, declaration)
		}
	}
	return declarations
}

function sameDeclaration(left, right) {
	return left?.value === right?.value && left?.priority === right?.priority
}

function preserveOrder(style, order) {
	const updated = declarationOrder(style.cssText)
	if (order.length === updated.length && order.every((name, index) => name === updated[index])) return

	// setProperty moves a declaration past conflicting logical/physical aliases.
	// Replaying the existing declarations in their former order restores precedence.
	for (const name of order) {
		const { value, priority } = readDeclaration(style, name)
		if (value) style.setProperty(name, value, priority)
	}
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
	const authored = scriptDeclarations(el, {}, css)
	for (const name of new Set([...before.keys(), ...after.keys()])) {
		const previous = before.get(name)
		const applied = after.get(name)
		const unchanged = sameDeclaration(previous, applied)
		if (unchanged && (!authored.has(name) || !sameDeclaration(authored.get(name), applied))) continue
		if (state.overwritten.has(name)) {
			if (!unchanged) el.style.setProperty(name, previous?.value ?? '', previous?.priority ?? '')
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

function scratchStyle(el) {
	const doc = el.ownerDocument
	let scratch = scratchStyles.get(doc)
	if (!scratch) {
		scratch = doc.createElement('div').style
		scratchStyles.set(doc, scratch)
	}
	scratch.cssText = ''
	return scratch
}

function scriptDeclarations(el, source, value) {
	const scratch = scratchStyle(el)
	applyScriptSource(scratch, source, value)
	return snapshot(scratch)
}

function refreshSplitShorthand(el, name, next) {
	const style = el.style
	const scratch = scratchStyle(el)
	scratch.setProperty(name, next.value, next.priority)
	const affected = Array.from(scratch)
	const present = new Set(Array.from(style))
	if (!affected.some(property => present.has(property) && !style.getPropertyValue(property))) return false

	// Reapply the whole shorthand to refresh its pending longhands, then put the
	// declarations that cover individual sides back on top.
	const overrides = []
	for (const property of declarationOrder(style.cssText)) {
		const { value, priority } = readDeclaration(style, property)
		if (!value) continue
		scratch.cssText = ''
		scratch.setProperty(property, value, priority)
		if (Array.from(scratch).some(key => affected.includes(key))) {
			overrides.push([property, value, priority])
		}
	}
	style.setProperty(name, next.value, next.priority)
	for (const property of affected) {
		if (!present.has(property)) style.removeProperty(property)
	}
	for (const declaration of overrides) style.setProperty(...declaration)
	return true
}

function refreshScript(el, tracked, template) {
	const declarationsBySource = new Map()
	for (const [name, { source, applied }] of tracked) {
		const current = readDeclaration(el.style, name)
		const overlay = template?.declarations.get(name)
		const covered = overlay && sameDeclaration(current.value ? current : undefined, overlay.applied)
		if ((covered || current.value) && !sameDeclaration(covered ? overlay.previous : current, applied)) {
			tracked.delete(name)
			continue
		}
		if (!declarationsBySource.has(source)) {
			declarationsBySource.set(source, scriptDeclarations(el, source, transformRpx(source.value)))
		}
		const next = declarationsBySource.get(source).get(name)
		if (!next || sameDeclaration(applied, next)) continue
		if (covered) {
			if (!overlay.applied) refreshSplitShorthand(el, name, next)
			overlay.previous = next
			tracked.set(name, { source, applied: next })
		}
		else if (!current.value) {
			if (refreshSplitShorthand(el, name, next)) tracked.set(name, { source, applied: next })
			else tracked.delete(name)
		}
		else {
			el.style.setProperty(name, next.value, next.priority)
			tracked.set(name, { source, applied: readDeclaration(el.style, name) })
		}
	}
}

function refreshTemplate(el, state) {
	const css = transformRpx(state.value)
	if (typeof css !== 'string' || !css.trim()) return
	const next = scriptDeclarations(el, {}, css)
	for (const [name, declaration] of state.declarations) {
		if (!sameDeclaration(readDeclaration(el.style, name), declaration.applied)) continue
		const resolved = next.get(name)
		if (!resolved || sameDeclaration(declaration.applied, resolved)) continue
		el.style.setProperty(name, resolved.value, resolved.priority)
		declaration.applied = readDeclaration(el.style, name)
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
				const order = declarationOrder(element.style.cssText)
				const template = templates.get(element)
				const tracked = scripts.get(element)
				if (tracked) refreshScript(element, tracked, template)
				if (template) refreshTemplate(element, template)
				preserveOrder(element.style, order)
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

function templateChanged({ value, oldValue }, vnode, previous) {
	return value !== oldValue || vnode.props?.style !== previous?.props?.style
}

export const inlineStyleDirective = {
	mounted: updateTemplate,
	beforeUpdate(el, binding, vnode, previous) {
		if (!templateChanged(binding, vnode, previous)) return
		// Let Vue patch the component's own declarations after removing the WXML overlay.
		const state = templates.get(el)
		if (state) restoreTemplate(el, state)
	},
	updated(el, binding, vnode, previous) {
		if (templateChanged(binding, vnode, previous)) updateTemplate(el, binding)
	},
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
