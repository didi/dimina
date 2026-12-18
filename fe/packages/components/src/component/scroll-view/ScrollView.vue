<script setup>
// 可滚动视图区域。使用竖向滚动时，需要给scroll-view一个固定高度，通过 WXSS 设置 height。组件属性的长度单位默认为px
// https://developers.weixin.qq.com/miniprogram/dev/component/scroll-view.html
import { triggerComponentEvent, triggerEvent, useInfo } from '@/common/events'
import { useTouchEvents } from '@/common/useTouchEvents'

function parseLengthToPx(value, fallback = 0) {
	if (typeof value === 'number') {
		return Number.isFinite(value) ? value : fallback
	}
	if (typeof value !== 'string') {
		return fallback
	}
	const trimmed = value.trim()
	if (!trimmed) {
		return fallback
	}
	const rpxMatch = trimmed.match(/^([+-]?(?:\d+(?:\.\d+)?|\.\d+))rpx$/i)
	if (rpxMatch) {
		const screenWidth = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : 375
		return (Number(rpxMatch[1]) * screenWidth) / 750
	}
	const pxMatch = trimmed.match(/^([+-]?(?:\d+(?:\.\d+)?|\.\d+))(?:px)?$/i)
	if (pxMatch) {
		return Number(pxMatch[1])
	}
	return fallback
}

const props = defineProps({
	// 当前按普通滚动区域渲染，消费 type 以免透传到原生元素。
	type: String,
	/**
	 * 允许横向滚动
	 */
	scrollX: {
		type: Boolean,
		default: false,
	},
	/**
	 * 允许纵向滚动
	 */
	scrollY: {
		type: Boolean,
		default: false,
	},
	/**
	 * 距顶部/左边多远时，触发 scrolltoupper 事件
	 */
	upperThreshold: {
		type: [Number, String],
		default: 50,
	},
	/**
	 * 距底部/右边多远时，触发 scrolltolower 事件
	 */
	lowerThreshold: {
		type: [Number, String],
		default: 50,
	},
	/**
	 * 设置竖向滚动条位置
	 */
	scrollTop: {
		type: [Number, String],
	},
	/**
	 * 设置横向滚动条位置
	 */
	scrollLeft: {
		type: [Number, String],
	},
	/**
	 * 值应为某子元素id（id不能以数字开头）。设置哪个方向可滚动，则在哪个方向滚动到该元素
	 */
	scrollIntoView: {
		type: String,
	},
	/** 目标元素与滚动区域起点之间的附加偏移量。 */
	scrollIntoViewOffset: {
		type: [Number, String],
		default: 0,
	},
	/**
	 * 在设置滚动条位置时使用动画过渡
	 */
	scrollWithAnimation: {
		type: Boolean,
		default: false,
	},
	/**
	 * iOS点击顶部状态栏、安卓双击标题栏时，滚动条返回顶部，只支持竖向。自 2.27.3 版本开始，若非显式设置为 false，则在显示尺寸大于屏幕 90% 时自动开启。
	 */
	enableBackToTop: {
		type: Boolean,
		default: false,
	},
	/**
	 * TODO: 开启 passive 特性，能优化一定的滚动性能
	 */
	enablePassive: {
		type: Boolean,
		default: false,
	},
	/**
	 * 开启自定义下拉刷新
	 */
	refresherEnabled: {
		type: Boolean,
		default: false,
	},
	/**
	 * 设置自定义下拉刷新阈值
	 */
	refresherThreshold: {
		type: Number,
		default: 45,
	},
	/**
	 * 设置自定义下拉刷新默认样式，支持设置 black | white | none， none 表示不使用默认样式
	 */
	refresherDefaultStyle: {
		type: String,
		default: 'black',
		validator: (value) => {
			return ['black', 'white', 'none'].includes(value)
		},
	},
	/**
	 * 设置自定义下拉刷新区域背景颜色，默认为透明
	 */
	refresherBackground: {
		type: String,
	},
	/**
	 * 设置当前下拉刷新状态，true 表示下拉刷新已经被触发，false 表示下拉刷新未被触发
	 */
	refresherTriggered: {
		type: Boolean,
		default: false,
	},
	/**
	 * iOS 下 scroll-view 边界弹性控制 (同时开启 enhanced 属性后生效)
	 */
	bounces: {
		type: Boolean,
		default: true,
	},
	/**
	 * 滚动条显隐控制 (同时开启 enhanced 属性后生效)
	 */
	showScrollbar: {
		type: Boolean,
		default: true,
	},
	/**
	 * 滑动减速速率控制, 仅在 iOS 下生效 (同时开启 enhanced 属性后生效)
	 */
	fastDeceleration: {
		type: Boolean,
		default: false,
	},
	/**
	 * 启用 flexbox 布局。开启后，当前节点声明了 display: flex 就会成为 flex container，并作用于其孩子节点
	 */
	enableFlex: {
		type: Boolean,
		default: false,
	},
	/**
	 * 开启 scroll anchoring 特性，即控制滚动位置不随内容变化而抖动，仅在 iOS 下生效，安卓下可参考 CSS overflow-anchor 属性
	 */
	scrollAnchoring: {
		type: Boolean,
		default: false,
	},
	/**
	 * 启用 scroll-view 增强特性，启用后可通过 ScrollViewContext 操作 scroll-view
	 */
	enhanced: {
		type: Boolean,
		default: false,
	},
	/**
	 * 分页滑动效果 (同时开启 enhanced 属性后生效)
	 */
	pagingEnabled: {
		type: Boolean,
		default: false,
	},
	/**
	 * 使 scroll-view 下的 position sticky 特性生效，否则滚动一屏后 sticky 元素会被隐藏
	 */
	usingSticky: {
		type: Boolean,
		default: false,
	},
	/** 是否允许滚动（enhanced 模式能力，Web 同样遵循） */
	scrollEnabled: {
		type: Boolean,
		default: true,
	},
	/** 是否将 scroll 事件节流到约一帧一次 */
	throttle: {
		type: Boolean,
		default: true,
	},
})

const info = useInfo()
const afterStyleSync = inject('dimina-after-style-sync', callback => callback())
const scrollView = ref(null)
const scrollContent = ref(null)

const hideScrollBar = computed(() => {
	if (props.enhanced) {
		return !props.showScrollbar
	}
	return true
})

let lastScrollLeft = 0
let lastScrollTop = 0
let lastScrollToUpperTime = 0
let lastScrollToLowerTime = 0
let lastScrollEventTime = 0
// 滚动事件处理
function handleScroll(event) {
	if (props.throttle && event.timeStamp - lastScrollEventTime < 20) return
	lastScrollEventTime = event.timeStamp
	const el = scrollView.value
	const { scrollTop, scrollLeft, scrollHeight, scrollWidth, clientHeight, clientWidth } = el

	// // 计算滚动的水平距离变化（deltaX）
	const deltaX = lastScrollLeft - scrollLeft
	// // 计算滚动的垂直距离变化（deltaY）
	const deltaY = lastScrollTop - scrollTop

	lastScrollLeft = scrollLeft
	lastScrollTop = scrollTop

	// 滚动事件回调
	triggerEvent('scroll', {
		event,
		info,
		detail: {
			scrollLeft, // 水平滚动的距离
			scrollTop, // // 垂直滚动的距离
			scrollHeight, // 内容总高度
			scrollWidth, // 内容总宽度
			deltaX,
			deltaY,
		},
	})

	const upperThresholdPx = parseLengthToPx(props.upperThreshold, 50)
	const lowerThresholdPx = parseLengthToPx(props.lowerThreshold, 50)

	if (props.scrollY) {
		// 垂直滚动到顶部
		if (scrollTop <= upperThresholdPx && deltaY > 0 && event.timeStamp - lastScrollToUpperTime > 200) {
			lastScrollToUpperTime = event.timeStamp

			triggerEvent('scrolltoupper', {
				event,
				info,
				detail: {
					direction: 'top',
				},
			})
		}

		// 垂直滚动到底部
		if (scrollTop + clientHeight >= scrollHeight - lowerThresholdPx && deltaY < 0 && event.timeStamp - lastScrollToLowerTime > 200) {
			lastScrollToLowerTime = event.timeStamp

			triggerEvent('scrolltolower', {
				event,
				info,
				detail: {
					direction: 'bottom',
				},
			})
		}
	}

	if (props.scrollX) {
		// 横行滚动到顶部
		if (scrollLeft <= upperThresholdPx && deltaX > 0 && event.timeStamp - lastScrollToUpperTime > 200) {
			lastScrollToUpperTime = event.timeStamp

			triggerEvent('scrolltoupper', {
				event,
				info,
				detail: {
					direction: 'left',
				},
			})
		}

		// 横向滚动到底部
		if (scrollLeft + clientWidth >= scrollWidth - lowerThresholdPx && deltaX < 0 && event.timeStamp - lastScrollToLowerTime > 200) {
			lastScrollToLowerTime = event.timeStamp

			triggerEvent('scrolltolower', {
				event,
				info,
				detail: {
					direction: 'right',
				},
			})
		}
	}
}

// 仅在启用了滚动方向但显式禁用滚动时阻断默认滚动；未开启 scroll-x/scroll-y 时不拦截外层页面滚动。
function handleTouchMove(event) {
	if (!props.scrollEnabled && (props.scrollX || props.scrollY) && event.cancelable) {
		event.preventDefault()
	}
}

let refresherStartY
let refresherDistance = 0
let refreshDistance

function triggerRefresherEvent(type, dy) {
	triggerComponentEvent(type, { info, element: scrollView.value, detail: { dy } })
}

function startRefresh(dy) {
	refreshDistance = dy
	triggerRefresherEvent('refresherrefresh', dy)
}

function handleTouchStart(event) {
	if (!props.scrollEnabled) return
	if (props.refresherEnabled && scrollView.value?.scrollTop <= 0) {
		refresherStartY = event.touches?.[0]?.clientY
		refresherDistance = 0
	}
	if (props.enhanced) {
		triggerEvent('dragstart', { event, info, detail: getScrollDetail() })
	}
}

function getScrollDetail(extra = {}) {
	const element = scrollView.value
	return {
		scrollLeft: element?.scrollLeft || 0,
		scrollTop: element?.scrollTop || 0,
		...extra,
	}
}

// A smooth initial/programmatic scroll can still be animating away from the
// top when refresherStartY was captured at scrollTop<=0, so touchmove/touchend
// must re-check the container is still at the top before treating this as a
// refresher gesture rather than trusting the touchstart-time snapshot.
function cancelRefresherGestureAwayFromTop() {
	if (refresherStartY === undefined || (scrollView.value?.scrollTop ?? 0) <= 0) return

	const dy = refresherDistance
	refresherStartY = undefined
	refresherDistance = 0

	// A refresherpulling already went out for this gesture; tell the consumer
	// it ended instead of leaving it without a matching refresh/abort event.
	if (dy > 0) {
		triggerRefresherEvent('refresherabort', dy)
	}
}

function handleEnhancedTouchMove(event) {
	cancelRefresherGestureAwayFromTop()
	if (refresherStartY !== undefined) {
		refresherDistance = Math.max((event.touches?.[0]?.clientY || refresherStartY) - refresherStartY, 0)
		if (refresherDistance > 0) {
			triggerRefresherEvent('refresherpulling', refresherDistance)
		}
	}
	if (props.enhanced) {
		triggerEvent('dragging', { event, info, detail: getScrollDetail() })
	}
}

function handleTouchEnd(event) {
	cancelRefresherGestureAwayFromTop()
	if (refresherStartY !== undefined) {
		if (refresherDistance >= props.refresherThreshold) {
			startRefresh(refresherDistance)
		}
		else if (refresherDistance > 0) {
			triggerRefresherEvent('refresherabort', refresherDistance)
		}
		refresherStartY = undefined
		refresherDistance = 0
	}
	if (props.enhanced) {
		triggerEvent('dragend', { event, info, detail: getScrollDetail() })
	}
}

watch([() => props.refresherEnabled, () => props.refresherTriggered], ([enabled, triggered], [, previousTriggered]) => {
	if (!enabled) {
		refresherStartY = undefined
		refresherDistance = 0
		refreshDistance = undefined
	}
	else if (triggered && refreshDistance === undefined) {
		startRefresh(props.refresherThreshold)
	}
	else if (!triggered && previousTriggered && refreshDistance !== undefined) {
		const dy = refreshDistance
		refreshDistance = undefined
		triggerRefresherEvent('refresherrestore', dy)
	}
})

useTouchEvents(info, scrollView)

function findScrollTarget(content, value) {
	try {
		// 普通值按原始 id 匹配，同时接受 #id、.class 等显式选择器。
		const id = value.replace(/["\\]/g, '\\$&')
		const target = content.querySelector(`[id="${id}"]`)
		if (target || /^[_a-zA-Z][-_a-zA-Z0-9:]*$/.test(value)) return target
		return content.querySelector(value)
	}
	catch {
		return null
	}
}

function scrollToPosition(top, left, intoView) {
	const el = scrollView.value
	const content = scrollContent.value
	if (!el || !content) return
	const target = intoView && findScrollTarget(content, intoView)
	if (target) {
		// 内容层会随滚动一起移动。使用它作为原点，排除宿主的边框和内边距。
		const origin = content.getBoundingClientRect()
		const rect = target.getBoundingClientRect()
		const offset = parseLengthToPx(props.scrollIntoViewOffset)
		if (props.scrollY) top = rect.top - origin.top + offset
		if (props.scrollX) left = rect.left - origin.left + offset
	}
	if (top === undefined && left === undefined) return
	el.scrollTo({
		top: top === undefined ? el.scrollTop : parseLengthToPx(top),
		left: left === undefined ? el.scrollLeft : parseLengthToPx(left),
		behavior: props.scrollWithAnimation ? 'smooth' : 'instant',
	})
}

let previous = {}
function syncScrollPosition() {
	// 仅更新有变化的轴，保留用户在另一轴的实际滚动位置。
	const top = props.scrollY ? props.scrollTop : undefined
	const left = props.scrollX ? props.scrollLeft : undefined
	const intoView = props.scrollIntoView
	const nextTop = top !== previous.top ? top : undefined
	const nextLeft = left !== previous.left ? left : undefined
	const nextTarget = intoView !== previous.intoView ? intoView : undefined
	previous = { top, left, intoView }
	if (nextTop === undefined && nextLeft === undefined && !nextTarget) return
	afterStyleSync(() => scrollToPosition(nextTop, nextLeft, nextTarget))
}

// 子节点的行内样式指令在 updated 时恢复，post watcher 可能早于它执行。
onMounted(syncScrollPosition)
onUpdated(syncScrollPosition)
</script>

<template>
	<div
		ref="scrollView" v-bind="$attrs" class="dd-scroll-view"
		:class="[{ 'scroll-x': Boolean(props.scrollX), 'scroll-y': Boolean(props.scrollY), 'scroll-disabled': !props.scrollEnabled, 'hide-scrollbar': hideScrollBar }]"
		@scroll="handleScroll"
		@touchstart="handleTouchStart" @touchmove="handleTouchMove($event); handleEnhancedTouchMove($event)"
		@touchend="handleTouchEnd" @touchcancel="handleTouchEnd"
	>
		<div
			ref="scrollContent" class="dd-scroll-view-content"
			:class="{ 'enable-flex': props.enableFlex, 'using-sticky': props.usingSticky }"
		>
			<slot />
		</div>
	</div>
</template>

<style lang="scss">
.dd-scroll-view {
	position: relative;
	overflow: hidden !important;
	width: 100%;
	height: inherit;
	-webkit-overflow-scrolling: touch;
	max-height: inherit;

	&[hidden] {
		display: none;
	}

	&.scroll-x {
		overflow-x: auto !important;
	}

	&.scroll-y {
		overflow-y: auto !important;
	}

	&.scroll-disabled {
		overflow: hidden !important;
	}

	&.hide-scrollbar {
		position: relative;
	}

	&.hide-scrollbar::-webkit-scrollbar {
		width: 0;
		height: 0;
	}
}

.dd-scroll-view-content {
	// 占满视口，避免外层 flex 的收缩和居中改变子项尺寸或裁掉内容起点。
	width: 100%;
	height: 100%;

	// 吸顶元素的包含块要覆盖全部内容，不能在第一屏结束。
	&.using-sticky {
		height: auto;
	}

	&.enable-flex {
		display: inherit;
		flex-direction: inherit;
		flex-wrap: inherit;
		align-items: inherit;
		justify-content: inherit;
	}
}
</style>
