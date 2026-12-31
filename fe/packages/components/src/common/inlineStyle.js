import { replaceRpxLengths, resolveStyleUrls, subscribeRpxPixelConversion, transformRpx, PACKAGE_ASSET_RESOLVER } from '@dimina/common'

const templates = new WeakMap()
const scripts = new WeakMap()
const documents = new WeakMap()
const scratchStyles = new WeakMap()
const importantSuffix = /\s*!important\s*$/i

function readDeclaration(style, name) {
	return { value: style.getPropertyValue(name), priority: style.getPropertyPriority(name) }
}

function hasResponsiveRpx(value) {
	if (typeof value !== 'string' || !/rpx/i.test(value)) return false
	let found = false
	replaceRpxLengths(value, () => {
		found = true
		return ''
	})
	return found
}

// CSSOM serializes the full shorthand even when its var() longhands have no
// individually readable value. Scan declarations without splitting quoted/grouped values.
function parseDeclarations(css) {
	const entries = []
	let start = 0
	let colonIndex = -1
	let depth = 0
	for (const match of css.matchAll(/"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\\[\s\S]|[()[\]{}:;]/g)) {
		const token = match[0]
		if ('([{'.includes(token)) depth++
		else if (')]}'.includes(token)) depth = Math.max(0, depth - 1)
		else if (!depth && token === ':' && colonIndex === -1) {
			colonIndex = match.index
		}
		else if (!depth && token === ';') {
			if (colonIndex !== -1) {
				const name = css.slice(start, colonIndex).trim()
				const raw = css.slice(colonIndex + 1, match.index).trim()
				if (name) entries.push({ name, raw })
			}
			start = match.index + 1
			colonIndex = -1
		}
	}
	if (colonIndex !== -1) {
		const name = css.slice(start, colonIndex).trim()
		const raw = css.slice(colonIndex + 1).trim()
		if (name) entries.push({ name, raw })
	}
	return entries
}

function declarationOrder(css) {
	return parseDeclarations(css).map(entry => entry.name)
}

function snapshot(style, pendingNames) {
	const declarations = new Map()
	let hasPendingShorthand = false
	for (const name of Array.from(style)) {
		const declaration = readDeclaration(style, name)
		if (declaration.value) declarations.set(name, declaration)
		else {
			hasPendingShorthand = true
			pendingNames?.add(name)
		}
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

function preserveOrder(style, order, force = false) {
	if (!force) {
		const updated = declarationOrder(style.cssText)
		if (order.length === updated.length && order.every((name, index) => name === updated[index])) return
	}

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
	for (const name of state.pendingNames) {
		if (!el.style.getPropertyValue(name)) el.style.removeProperty(name)
	}
	for (const [name, { previous }] of state.declarations) {
		if (previous && !state.overwritten.has(name)) el.style.setProperty(name, previous.value, previous.priority)
	}
	state.declarations.clear()
	state.pendingNames.clear()
	state.responsiveShorthands.clear()
}

function applyTemplate(el, state) {
	const css = transformRpx(state.value)
	if (typeof css !== 'string' || !css.trim()) return

	// Without an underlying style, the target itself is the authored declaration
	// block. Keep its CSSOM expansion for later WXS writes and template removal.
	if (!el.style.length && !state.overwritten.size && !/rpx/i.test(state.value)) {
		el.style.cssText = css
		for (const [name, applied] of snapshot(el.style, state.pendingNames)) {
			state.declarations.set(name, { applied })
		}
		return
	}

	const beforeKeys = new Set(Array.from(el.style))
	const before = snapshot(el.style)
	appendStyle(el.style, css)
	const afterKeys = new Set(Array.from(el.style))
	const after = snapshot(el.style)
	const authored = scriptDeclarations(el, {}, css)

	for (const { name, raw } of parseDeclarations(state.value)) {
		if (!hasResponsiveRpx(raw)) continue
		const normalized = name.startsWith('--') ? name : name.toLowerCase()
		const scratch = scratchStyle(el)
		applyScriptSource(scratch, { property: normalized }, transformRpx(raw))
		const expanded = Array.from(scratch)
		if (expanded.length > 1 || (expanded.length === 1 && expanded[0] !== normalized)) {
			state.responsiveShorthands.set(normalized, raw)
		}
	}

	for (const key of afterKeys) {
		if (beforeKeys.has(key) || el.style.getPropertyValue(key)) continue
		if (state.overwritten.has(key)) el.style.removeProperty(key)
		else state.pendingNames.add(key)
	}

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
	if (source.property) {
		const match = importantSuffix.exec(value)
		if (match) {
			style.setProperty(source.property, value.slice(0, match.index), 'important')
		}
		else {
			style.setProperty(source.property, value)
		}
	}
	else {
		appendStyle(style, value)
	}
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
	// Only true shorthands can own pending-substitution longhands.
	if (affected.length <= 1 && affected[0] === name) return false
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
	let splitRefreshed = false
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
			if (!overlay.applied && refreshSplitShorthand(el, name, next)) splitRefreshed = true
			overlay.previous = next
			tracked.set(name, { source, applied: next })
		}
		else if (!current.value) {
			if (refreshSplitShorthand(el, name, next)) {
				splitRefreshed = true
				tracked.set(name, { source, applied: next })
			}
			else {
				tracked.delete(name)
			}
		}
		else {
			el.style.setProperty(name, next.value, next.priority)
			tracked.set(name, { source, applied: readDeclaration(el.style, name) })
		}
	}
	return splitRefreshed
}

function refreshTemplate(el, state) {
	const css = transformRpx(state.value)
	if (typeof css !== 'string' || !css.trim()) return false
	const next = scriptDeclarations(el, {}, css)
	let splitRefreshed = false
	for (const [name, declaration] of state.declarations) {
		const current = readDeclaration(el.style, name)
		const resolved = next.get(name)
		if (sameDeclaration(current, declaration.applied)) {
			if (!resolved || sameDeclaration(declaration.applied, resolved)) continue
			el.style.setProperty(name, resolved.value, resolved.priority)
			declaration.applied = readDeclaration(el.style, name)
		}
		else if (!current.value && state.responsiveShorthands.has(name)) {
			const raw = state.responsiveShorthands.get(name)
			const shorthand = scriptDeclarations(el, { property: name }, transformRpx(raw)).get(name)
			if (shorthand && refreshSplitShorthand(el, name, shorthand)) {
				splitRefreshed = true
			}
		}
	}
	for (const [name, raw] of state.responsiveShorthands) {
		if (state.declarations.has(name) || state.overwritten.has(name)) continue
		if (el.style.getPropertyValue(name)) continue
		const shorthand = scriptDeclarations(el, { property: name }, transformRpx(raw)).get(name)
		if (shorthand && refreshSplitShorthand(el, name, shorthand)) {
			splitRefreshed = true
		}
	}
	return splitRefreshed
}

function updateTracking(el) {
	const doc = el.ownerDocument
	const template = templates.get(el)?.value
	const needsRefresh = hasResponsiveRpx(template) || Boolean(scripts.get(el)?.size)
	let state = documents.get(doc)
	if (needsRefresh && !state) {
		const elements = new Set()
		const unsubscribe = subscribeRpxPixelConversion(() => {
			for (const element of elements) {
				if (!element.isConnected && !templates.has(element)) {
					elements.delete(element)
					scripts.delete(element)
					continue
				}
				const order = declarationOrder(element.style.cssText)
				const templateState = templates.get(element)
				const tracked = scripts.get(element)
				let splitRefreshed = false
				if (tracked && refreshScript(element, tracked, templateState)) splitRefreshed = true
				if (templateState && refreshTemplate(element, templateState)) splitRefreshed = true
				preserveOrder(element.style, order, splitRefreshed)
				updateTracking(element)
			}
			state.disconnectIfEmpty()
		})
		let observer = null
		const ensureObserver = () => {
			if (observer || !doc?.defaultView?.MutationObserver) return
			observer = new doc.defaultView.MutationObserver((records) => {
				if (!records.some(record => record.removedNodes.length)) return
				let hasScriptOnly = false
				for (const element of elements) {
					if (templates.has(element)) continue
					if (element.isConnected) {
						hasScriptOnly = true
						continue
					}
					elements.delete(element)
					scripts.delete(element)
				}
				if (!hasScriptOnly) {
					observer.disconnect()
					observer = null
				}
				state.disconnectIfEmpty()
			})
			observer.observe(doc, { childList: true, subtree: true })
		}
		state = {
			elements,
			ensureObserver,
			disconnectIfEmpty() {
				if (elements.size) return
				observer?.disconnect()
				observer = null
				unsubscribe()
				documents.delete(doc)
			},
		}
		documents.set(doc, state)
	}
	if (needsRefresh) {
		state.elements.add(el)
		if (!templates.has(el)) state.ensureObserver()
	}
	else if (state) {
		state.elements.delete(el)
		state.disconnectIfEmpty()
	}
}

function updateTemplate(el, { value }, preserveOverwritten = false) {
	const existing = templates.get(el)
	const overwritten = preserveOverwritten && existing ? existing.overwritten : new Set()
	const state = {
		value: resolveStyleUrls(value, el.ownerDocument?.[PACKAGE_ASSET_RESOLVER]),
		declarations: new Map(),
		pendingNames: new Set(),
		responsiveShorthands: new Map(),
		overwritten,
	}
	templates.set(el, state)
	applyTemplate(el, state)
	updateTracking(el)
}

function templateChanged({ value, oldValue }, vnode, previous) {
	return value !== oldValue || vnode.props?.style !== previous?.props?.style
}

export const inlineStyleDirective = {
	mounted(el, binding) {
		updateTemplate(el, binding, false)
	},
	beforeUpdate(el, binding, vnode, previous) {
		if (!templateChanged(binding, vnode, previous)) return
		// Let Vue patch the component's own declarations after removing the WXML overlay.
		const state = templates.get(el)
		if (state) restoreTemplate(el, state)
	},
	updated(el, binding, vnode, previous) {
		if (templateChanged(binding, vnode, previous)) {
			const state = templates.get(el)
			if (state && (state.declarations.size > 0 || state.pendingNames.size > 0)) {
				restoreTemplate(el, state)
			}
			updateTemplate(el, binding, binding.value === binding.oldValue)
		}
	},
	unmounted(el) {
		templates.delete(el)
		scripts.delete(el)
		updateTracking(el)
	},
}

function writeScriptStyle(el, source) {
	source.value = resolveStyleUrls(source.value, el.ownerDocument?.[PACKAGE_ASSET_RESOLVER])
	const value = transformRpx(source.value)
	applyScriptSource(el.style, source, value)

	const template = templates.get(el)
	const hasTemplate = typeof template?.value === 'string' && template.value.trim()
	const responsive = hasResponsiveRpx(source.value)
	let tracked = scripts.get(el)
	if (!tracked && !responsive && !hasTemplate) return

	if (source.property && !value.trim()) {
		const scratch = scratchStyle(el)
		scratch.setProperty(source.property, 'initial')
		const clearedNames = new Set([source.property, ...Array.from(scratch)])
		for (const name of clearedNames) {
			tracked?.delete(name)
			if (hasTemplate) {
				template.overwritten.add(name)
				template.declarations.delete(name)
				template.pendingNames.delete(name)
			}
		}
		return
	}

	const scratch = scratchStyle(el)
	applyScriptSource(scratch, source, value)
	const written = snapshot(scratch)
	const expanded = Array.from(scratch)

	for (const coveredName of expanded) {
		if (written.has(coveredName)) continue
		tracked?.delete(coveredName)
		if (hasTemplate) {
			template.overwritten.add(coveredName)
			template.declarations.delete(coveredName)
			template.pendingNames.delete(coveredName)
		}
	}

	let responsiveNames
	if (responsive && !source.property) {
		const sampleA = scriptDeclarations(el, source, replaceRpxLengths(source.value, v => `${v}px`))
		const sampleB = scriptDeclarations(el, source, replaceRpxLengths(source.value, v => `${v + 1}px`))
		responsiveNames = new Set()
		for (const [name, declA] of sampleA) {
			if (!sameDeclaration(declA, sampleB.get(name))) responsiveNames.add(name)
		}
	}

	for (const [name, applied] of written) {
		if (!sameDeclaration(readDeclaration(el.style, name), applied)) continue
		if (hasTemplate) {
			// A WXS write can replace the source even when both lengths resolve to the same px.
			template.overwritten.add(name)
			template.declarations.delete(name)
			template.pendingNames.delete(name)
		}
		const trackEntry = responsive && (source.property || responsiveNames?.has(name))
		if (trackEntry) {
			if (!tracked) {
				tracked = new Map()
				scripts.set(el, tracked)
			}
			tracked.set(name, { source, applied })
		}
		else {
			tracked?.delete(name)
		}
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
