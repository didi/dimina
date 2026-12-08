import { hasEvent, triggerComponentEvent } from './events'

/**
 * Web approximation of the mini-program keyboardheightchange event. Native
 * containers can still deliver their own exact keyboard animation duration.
 */
export function useKeyboardHeight(info, active, wrapperRef, getControlId) {
	let layoutHeight = 0
	let lastHeight = 0

	function getHeight() {
		const viewport = window.visualViewport
		const visibleBottom = viewport ? viewport.height + viewport.offsetTop : window.innerHeight
		const height = Math.round(layoutHeight - visibleBottom)
		return Number.isFinite(height) ? Math.max(height, 0) : 0
	}
	const getFocusHeight = () => window.visualViewport ? getHeight() : 0

	onMounted(() => {
		layoutHeight = Math.max(window.innerHeight, document.documentElement.clientHeight)
	})
	if (!hasEvent(info, 'keyboardheightchange')) return getFocusHeight

	function emitHeight(height) {
		if (height === lastHeight) return
		lastHeight = height
		triggerComponentEvent('keyboardheightchange', {
			info,
			element: wrapperRef.value,
			id: getControlId(),
			detail: { height, duration: 0 },
		})
	}

	function handleViewportResize() {
		if (active.value) emitHeight(getHeight())
	}

	onMounted(() => {
		window.visualViewport?.addEventListener('resize', handleViewportResize)
		window.addEventListener('resize', handleViewportResize)
	})

	watch(active, (focused) => {
		if (focused) handleViewportResize()
		else emitHeight(0)
	})

	onBeforeUnmount(() => {
		window.visualViewport?.removeEventListener('resize', handleViewportResize)
		window.removeEventListener('resize', handleViewportResize)
	})
	return getFocusHeight
}
