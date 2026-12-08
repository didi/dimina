import { transformRpx } from '@dimina/common'

function toKebabCase(str) {
	return String(str).replace(/([A-Z])/g, '-$1').toLowerCase()
}

function applyWxsStyle(el, style) {
	if (!el || !el.style) return
	if (typeof style === 'string') {
		const converted = transformRpx(style)
		if (typeof converted === 'string' && converted.trim()) {
			el.style.cssText += (el.style.cssText && !el.style.cssText.trim().endsWith(';') ? ';' : '') + converted
		}
		return
	}
	if (style && typeof style === 'object') {
		for (const [key, rawValue] of Object.entries(style)) {
			if (rawValue === undefined || rawValue === null) continue
			const prop = key.startsWith('--') ? key : toKebabCase(key)
			const val = typeof rawValue === 'string' ? transformRpx(rawValue) : String(rawValue)
			el.style.setProperty(prop, val)
		}
	}
}

function normalizeClassTokens(args) {
	const tokens = []
	for (const arg of args) {
		if (typeof arg !== 'string') continue
		for (const token of arg.trim().split(/\s+/)) {
			if (token) tokens.push(token)
		}
	}
	return tokens
}

/**
 * WeChat WXS ComponentDescriptor implementation for Render-thread WXS event handlers
 * and `change:prop` observers (`ownerInstance` / `event.instance` / `instance`).
 * https://developers.weixin.qq.com/miniprogram/dev/framework/view/interactive-animation.html
 */
export function createComponentDescriptor(element, ownerContext = {}, dataset) {
	const { bridgeId, moduleId, scopeElement } = ownerContext
	const queryRoot = element?.querySelector ? element : (scopeElement?.querySelector ? scopeElement : document.body)

	const descriptor = {
		selectComponent(selector) {
			if (typeof selector !== 'string' || !selector || !queryRoot?.querySelector) return null
			const found = queryRoot.querySelector(selector)
			return found ? createComponentDescriptor(found, ownerContext) : null
		},
		selectAllComponents(selector) {
			if (typeof selector !== 'string' || !selector || !queryRoot?.querySelectorAll) return []
			return Array.from(queryRoot.querySelectorAll(selector), node => createComponentDescriptor(node, ownerContext))
		},
		setStyle(style) {
			applyWxsStyle(element, style)
			return descriptor
		},
		addClass(...classNames) {
			if (element?.classList) {
				const tokens = normalizeClassTokens(classNames)
				if (tokens.length > 0) element.classList.add(...tokens)
			}
			return descriptor
		},
		removeClass(...classNames) {
			if (element?.classList) {
				const tokens = normalizeClassTokens(classNames)
				if (tokens.length > 0) element.classList.remove(...tokens)
			}
			return descriptor
		},
		hasClass(className) {
			if (!element?.classList || typeof className !== 'string' || !className.trim()) return false
			return element.classList.contains(className.trim())
		},
		getDataset() {
			if (dataset) return { ...dataset }
			return { ...element?.dataset, ...element?._ds }
		},
		getState() {
			if (!element) return {}
			if (!element.__wxsState) {
				element.__wxsState = {}
			}
			return element.__wxsState
		},
		callMethod(funcName, args = {}) {
			if (typeof funcName !== 'string' || !funcName) return descriptor
			window.__message?.send?.({
				type: 't',
				target: 'service',
				body: {
					bridgeId,
					moduleId,
					methodName: funcName,
					event: args,
				},
			})
			return descriptor
		},
		triggerEvent(name, detail = {}, options = {}) {
			if (typeof name !== 'string' || !name) return descriptor
			window.__message?.send?.({
				type: 'wxsTriggerEvent',
				target: 'service',
				body: {
					bridgeId,
					moduleId,
					name,
					detail,
					options,
				},
			})
			return descriptor
		},
		requestAnimationFrame(callback) {
			if (typeof callback === 'function' && typeof window.requestAnimationFrame === 'function') {
				window.requestAnimationFrame(callback)
			}
			return descriptor
		},
		setTimeout(callback, delay = 0, ...args) {
			if (typeof callback !== 'function') return undefined
			return window.setTimeout(callback, delay, ...args)
		},
		clearTimeout(timerId) {
			window.clearTimeout(timerId)
		},
		getComputedStyle(names = []) {
			if (!element || !Array.isArray(names) || typeof window.getComputedStyle !== 'function') {
				return {}
			}
			const computed = window.getComputedStyle(element)
			const result = {}
			for (const name of names) {
				if (typeof name === 'string') {
					result[name] = computed.getPropertyValue(toKebabCase(name))
				}
			}
			return result
		},
		getBoundingClientRect() {
			if (!element || typeof element.getBoundingClientRect !== 'function') {
				return null
			}
			const rect = element.getBoundingClientRect()
			return {
				x: rect.x,
				y: rect.y,
				width: rect.width,
				height: rect.height,
				top: rect.top,
				right: rect.right,
				bottom: rect.bottom,
				left: rect.left,
			}
		},
	}

	return descriptor
}
