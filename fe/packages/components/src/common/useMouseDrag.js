import { onBeforeUnmount } from 'vue'

// mousedown 先在子组件触发，嵌套组件按这个顺序在窗口检查方向。第一个接受移动的组件接管本次拖动。
const dragOwners = new WeakMap()

export function isDragCancelled(event) {
	return event.type !== 'mouseup' && event.type !== 'touchend'
}

// 鼠标移动的命中目标会变化。只在主键按下期间跟踪窗口事件，避免移出组件时丢失拖动。
export function useMouseDrag(start, move, end) {
	let press
	let moved

	function detach() {
		if (!press) return
		press = null
		window.removeEventListener('mousemove', onMove, true)
		window.removeEventListener('mouseup', finish, true)
		window.removeEventListener('blur', finish)
	}

	function finish(event) {
		if (event.type === 'mouseup' && event.button !== 0) return
		const origin = press.target
		detach()
		end(event, origin)
	}

	function onMove(event) {
		// 在窗口外松开后，重新进入时可能只有一次未按键的 mousemove。
		if ((press.buttons & 1) && !(event.buttons & 1)) return finish(event)
		const owner = dragOwners.get(press)
		if (owner && owner !== onMove) return
		if (!moved) {
			if (Math.abs(event.clientX - press.clientX) < 5 && Math.abs(event.clientY - press.clientY) < 5) return
			moved = true
		}
		if (move(event, press.target) && !owner) dragOwners.set(press, onMove)
	}

	onBeforeUnmount(detach)
	return (event) => {
		if (event.button !== 0 || press) return
		press = event
		moved = false
		window.addEventListener('mousemove', onMove, true)
		window.addEventListener('mouseup', finish, true)
		window.addEventListener('blur', finish)
		start(event)
	}
}
