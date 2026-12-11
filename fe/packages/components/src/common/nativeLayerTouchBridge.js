import { isAndroid } from '@dimina/common'

const NATIVE_PLACEHOLDER_SELECTOR = '[data-dimina-native-id][data-dimina-native-type]'
const activePointers = new Map()
const pointerIdMap = new Map()
const freePointerIds = []

let installed = false
let activeTarget = null
let nextPointerId = 0

function getBridge() {
	return window.DiminaNativeComponentBridge
}

function findNativeTarget(touch) {
	const element = document.elementFromPoint(touch.clientX, touch.clientY)
	const nativeElement = element?.closest?.(NATIVE_PLACEHOLDER_SELECTOR)
	if (!nativeElement) {
		return null
	}
	const id = nativeElement.dataset.diminaNativeId
	const type = nativeElement.dataset.diminaNativeType
	if (!id || !type) {
		return null
	}
	return { id, type, element: nativeElement }
}

function acquirePointerId(touchIdentifier) {
	if (pointerIdMap.has(touchIdentifier)) {
		return pointerIdMap.get(touchIdentifier)
	}
	const pointerId = freePointerIds.length ? freePointerIds.shift() : nextPointerId++
	pointerIdMap.set(touchIdentifier, pointerId)
	return pointerId
}

function releasePointerId(touchIdentifier) {
	if (!pointerIdMap.has(touchIdentifier)) {
		return
	}
	freePointerIds.push(pointerIdMap.get(touchIdentifier))
	pointerIdMap.delete(touchIdentifier)
}

function normalizeTouch(touch) {
	const touchIdentifier = String(touch.identifier)
	return {
		touchIdentifier,
		id: acquirePointerId(touchIdentifier),
		clientX: touch.clientX,
		clientY: touch.clientY,
		pageX: touch.pageX,
		pageY: touch.pageY,
	}
}

function updateActivePointers(touches) {
	let moved = false
	for (const touch of touches) {
		const touchIdentifier = String(touch.identifier)
		const previous = activePointers.get(touchIdentifier)
		if (!previous) continue
		if (previous.clientX === touch.clientX && previous.clientY === touch.clientY
			&& previous.pageX === touch.pageX && previous.pageY === touch.pageY) continue
		activePointers.set(touchIdentifier, normalizeTouch(touch))
		moved = true
	}
	return moved
}

function sendTouch(action, actionPointerId, eventTime, dispatchTime = performance.now()) {
	const bridge = getBridge()
	if (!bridge?.dispatchTouch || !activeTarget || !activePointers.size) {
		return
	}
	bridge.dispatchTouch(JSON.stringify({
		action,
		actionPointerId,
		eventTime,
		dispatchTime,
		dispatchWallTime: Date.now(),
		timeOrigin: performance.timeOrigin,
		targetId: activeTarget.id,
		targetType: activeTarget.type,
		viewportWidth: window.innerWidth,
		viewportHeight: window.innerHeight,
		pointers: Array.from(activePointers.values()).map((pointer) => ({
			id: pointer.id,
			clientX: pointer.clientX,
			clientY: pointer.clientY,
			pageX: pointer.pageX,
			pageY: pointer.pageY,
		})),
	}))
}

function consume(event) {
	event.preventDefault()
	event.stopImmediatePropagation()
}

function cancelActiveGesture(eventTime, dispatchTime) {
	try {
		sendTouch('cancel', -1, eventTime, dispatchTime)
	}
	finally {
		for (const touchIdentifier of activePointers.keys()) releasePointerId(touchIdentifier)
		activePointers.clear()
		activeTarget = null
	}
}

export function cancelNativeLayerTouchGesture(element) {
	if (activeTarget?.element !== element) return
	const now = performance.now()
	try { cancelActiveGesture(now, now) }
	catch { /* The native component may already be gone. */ }
}

function hasActiveGesture() {
	// Touches keep their original DOM target. Removing it can prevent touchend
	// from reaching the document, even when the user has lifted every finger.
	if (activeTarget && !activeTarget.element.isConnected) cancelNativeLayerTouchGesture(activeTarget.element)
	return activeTarget !== null
}

function hasChangedActivePointer(event) {
	return [...event.changedTouches].some(touch => activePointers.has(String(touch.identifier)))
}

function reconcileActivePointers(event) {
	if (!activeTarget || !activePointers.size) return
	const liveIds = new Set([...event.touches].map(touch => String(touch.identifier)))
	for (const touchIdentifier of Array.from(activePointers.keys())) {
		if (liveIds.has(touchIdentifier)) continue
		const pointer = activePointers.get(touchIdentifier)
		sendTouch(activePointers.size === 1 ? 'up' : 'pointerUp', pointer.id, event.timeStamp)
		activePointers.delete(touchIdentifier)
		releasePointerId(touchIdentifier)
	}
	if (!activePointers.size) {
		activeTarget = null
	}
}

function onTouchStart(event) {
	if (!getBridge()?.dispatchTouch) {
		return
	}
	// If no fingers were already on screen, any lingering activePointers belonged to
	// detached elements whose touchend never reached document.
	if (hasActiveGesture() && event.touches.length === event.changedTouches.length) {
		cancelActiveGesture(event.timeStamp)
	}
	if (!hasActiveGesture()) {
		// A held contact already belongs to the page. Claiming a later contact
		// would prevent Chromium from scrolling for the original gesture.
		if (!event.cancelable || event.touches.length !== event.changedTouches.length || !event.changedTouches.length) return
		activeTarget = findNativeTarget(event.changedTouches[0])
		if (!activeTarget) return
	}

	let consumed = false
	updateActivePointers(event.touches)
	for (const touch of event.changedTouches) {
		if (activePointers.has(String(touch.identifier))) continue
		const pointer = normalizeTouch(touch)
		activePointers.set(pointer.touchIdentifier, pointer)
		sendTouch(activePointers.size === 1 ? 'down' : 'pointerDown', pointer.id, event.timeStamp)
		consumed = true
	}

	if (consumed) {
		consume(event)
	}
}

function onTouchMove(event) {
	if (!hasActiveGesture() || !hasChangedActivePointer(event)) {
		return
	}
	// Chromium may deliver the same sample to multiple original touch targets.
	if (updateActivePointers(event.touches)) sendTouch('move', -1, event.timeStamp)
	consume(event)
}

function onTouchEnd(event) {
	if (!hasActiveGesture()) {
		return
	}

	let consumed = false
	updateActivePointers(event.touches)
	for (const touch of event.changedTouches) {
		const touchIdentifier = String(touch.identifier)
		if (!activePointers.has(touchIdentifier)) {
			continue
		}
		const pointer = normalizeTouch(touch)
		activePointers.set(touchIdentifier, pointer)
		sendTouch(activePointers.size === 1 ? 'up' : 'pointerUp', pointer.id, event.timeStamp)
		activePointers.delete(touchIdentifier)
		releasePointerId(touchIdentifier)
		consumed = true
	}

	reconcileActivePointers(event)
	if (!activePointers.size) {
		activeTarget = null
	}
	if (consumed) {
		consume(event)
	}
}

function onTouchCancel(event) {
	if (!hasActiveGesture() || !hasChangedActivePointer(event)) {
		return
	}
	updateActivePointers(event.touches)
	cancelActiveGesture(event.timeStamp)
	consume(event)
}

export function ensureNativeLayerTouchBridge() {
	if (!isAndroid || installed || typeof document === 'undefined') {
		return
	}
	installed = true
	document.addEventListener('touchstart', onTouchStart, { capture: true, passive: false })
	document.addEventListener('touchmove', onTouchMove, { capture: true, passive: false })
	document.addEventListener('touchend', onTouchEnd, { capture: true, passive: false })
	document.addEventListener('touchcancel', onTouchCancel, { capture: true, passive: false })
}
