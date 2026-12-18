import { onBeforeUnmount } from 'vue'

// 鼠标移动的命中目标会变化。只在主键按下期间跟踪窗口事件，避免移出组件时丢失拖动。
export function useMouseDrag(start, move, end) {
	let press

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
		move(event, press.target)
	}

	onBeforeUnmount(detach)
	return (event) => {
		if (event.button !== 0 || press) return
		press = event
		window.addEventListener('mousemove', onMove, true)
		window.addEventListener('mouseup', finish, true)
		window.addEventListener('blur', finish)
		start(event)
	}
}
