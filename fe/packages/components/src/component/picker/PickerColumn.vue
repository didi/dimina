<template>
	<div class="dd-picker-column">
		<div class="dd-picker-column-mask"></div>
		<div class="dd-picker-column-indicator"></div>
		<!-- 滚轮独立处理拖动。切换模式会移除整列，弹层无法再收到旧列的 touchend。 -->
		<div
			class="dd-picker-column-content"
			ref="columnRef"
			@touchstart.stop="handleTouchStart"
			@touchmove.stop="handleTouchMove"
			@touchend.stop="handleTouchEnd"
			@touchcancel.stop="handleTouchEnd"
			@pointerdown.stop
			@mousedown="handleMouseDown"
		>
			<div
				v-for="(option, index) in options"
				:key="index"
				class="dd-picker-column-item"
				:class="{ 'dd-picker-column-item-selected': index === value }"
			>
				{{ option }}
			</div>
		</div>
	</div>
</template>

<script setup>
import { pointWithIdentifier } from '@/common/touchGesturePrimitives'

const props = defineProps({
	options: {
		type: Array,
		default: () => []
	},
	value: {
		type: Number,
		default: 0
	}
})

const emit = defineEmits(['change'])

const columnRef = ref(null)
const itemHeight = 44
const dragOffset = ref(null)
let drag = null

// 选项范围变化时，下标由父组件重新计算，拖动中的偏移量仍相对新下标生效。
watchEffect(() => {
	if (!columnRef.value) return
	const offset = dragOffset.value
	columnRef.value.style.transform = `translateY(${-props.value * itemHeight + (offset ?? 0)}px)`
	columnRef.value.style.transition = offset === null ? 'transform 0.3s ease' : 'none'
})

function beginDrag(point, identifier) {
	drag = { startY: point.clientY, identifier }
	dragOffset.value = 0
	window.addEventListener('blur', stopTracking)
}

function stopTracking() {
	if (!drag) return
	drag = null
	dragOffset.value = null
	window.removeEventListener('blur', stopTracking)
	document.removeEventListener('mousemove', handleMouseMove)
	document.removeEventListener('mouseup', handleMouseUp)
}
onBeforeUnmount(stopTracking)

function finishDrag(event, point) {
	const offset = point?.clientY == null ? dragOffset.value : point.clientY - drag.startY
	const index = props.value - Math.round(offset / itemHeight)
	const next = Math.max(0, Math.min(index, props.options.length - 1))
	stopTracking()
	if (next !== props.value) emit('change', event, next)
}

// 每列只跟踪在本列按下的手指，避免另一列的触点改变滚动距离。
function handleTouchStart(event) {
	const point = event.changedTouches?.[0] ?? event.touches?.[0]
	if (!point || drag) return
	beginDrag(point, point.identifier)
}

function handleTouchMove(event) {
	if (!drag || drag.identifier === null) return
	const point = pointWithIdentifier(drag.identifier, event.changedTouches, event.touches)
	if (!point) return
	if (event.cancelable) event.preventDefault()
	dragOffset.value = point.clientY - drag.startY
}

function handleTouchEnd(event) {
	if (!drag || drag.identifier === null) return
	const point = pointWithIdentifier(drag.identifier, event.changedTouches)
	if (!point && event.changedTouches?.length) return
	if (event.type === 'touchcancel') stopTracking()
	else finishDrag(event, point)
}

function handleMouseDown(event) {
	if (drag || (event.button ?? 0) !== 0) return
	beginDrag(event, null)
	document.addEventListener('mousemove', handleMouseMove)
	document.addEventListener('mouseup', handleMouseUp)
}

function handleMouseMove(event) {
	dragOffset.value = event.clientY - drag.startY
}

function handleMouseUp(event) {
	if ((event.button ?? 0) === 0) finishDrag(event, event)
}
</script>

<style lang="scss" scoped>
.dd-picker-column {
	position: relative;
	flex: 1;
	height: 220px;
	overflow: hidden;
	
	.dd-picker-column-mask {
		position: absolute;
		top: 0;
		left: 0;
		right: 0;
		bottom: 0;
		background: linear-gradient(
			180deg,
			rgba(255, 255, 255, 0.9) 0%,
			rgba(255, 255, 255, 0.4) 40%,
			rgba(255, 255, 255, 0) 50%,
			rgba(255, 255, 255, 0.4) 60%,
			rgba(255, 255, 255, 0.9) 100%
		);
		pointer-events: none;
		z-index: 2;
	}
	
	.dd-picker-column-indicator {
		position: absolute;
		top: 50%;
		left: 0;
		right: 0;
		height: 44px;
		margin-top: -22px;
		pointer-events: none;
		z-index: 3;

		&::before,
		&::after {
			content: '';
			position: absolute;
			left: 0;
			right: 0;
			height: 1px;
			transform: scaleY(0.5);
		}

		&::before {
			top: 0;
			border-top: 1px solid rgba(0, 0, 0, 0.1);
			transform-origin: 0 0;
		}

		&::after {
			bottom: 0;
			border-bottom: 1px solid rgba(0, 0, 0, 0.1);
			transform-origin: 0 100%;
		}
	}
	
	.dd-picker-column-content {
		position: relative;
		padding-top: 88px;
		padding-bottom: 88px;
		cursor: grab;
		
		&:active {
			cursor: grabbing;
		}
	}
	
	.dd-picker-column-item {
		// 拖动时选项可能被移除，让触点始终落在列容器上。
		pointer-events: none;
		height: 44px;
		line-height: 44px;
		text-align: center;
		font-size: 16px;
		color: #333;
		transition: color 0.3s ease;
		
		&.dd-picker-column-item-selected {
			color: #000;
			font-weight: 500;
		}
	}

	&.dd-picker-region-column .dd-picker-column-item {
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 0 3px;
		font-size: 14px;
		line-height: 1;
		overflow-wrap: anywhere;
		overflow: hidden;
	}
}
</style>
