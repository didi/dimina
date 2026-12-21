<script setup>
// 设置 input / textarea 聚焦时键盘上方的工具栏视图。
// https://developers.weixin.qq.com/miniprogram/dev/component/keyboard-accessory.html

import { useInfo } from '@/common/events'
import { useTouchEvents } from '@/common/useTouchEvents'
import { APPLY_ACCESSORY_DIRECTIVES } from '@/common/utils'

const props = defineProps({
	diminaApplyDirectives: null,
	maxHeight: {
		type: Number,
		default: 200,
	},
})

const inputFocused = inject('keyboardAccessoryVisible', ref(false))
const portal = inject('dimina-portal', null)
const owner = getCurrentInstance().vnode.ctx?.provides.info ?? inject('info', {})
const ownerScope = owner.sId ? { [owner.sId]: '' } : null
const accessoryRef = ref(null)
useTouchEvents(useInfo(), accessoryRef)

// 离开原页面后，沿用声明方的 WXSS 作用域和样式隔离设置。
watch(accessoryRef, (root, _, onCleanup) => {
	if (root && portal) onCleanup(portal.observeRoot(root, owner.styleIsolation))
}, { flush: 'sync' })

const visible = computed(() => inputFocused.value && window.innerWidth <= window.innerHeight)
const accessoryStyle = computed(() => ({
	bottom: 0,
	left: 0,
	maxHeight: `${props.maxHeight}px`,
	pointerEvents: visible.value ? 'auto' : 'none',
	position: 'fixed',
	visibility: visible.value ? 'visible' : 'hidden',
	width: '100%',
	zIndex: visible.value ? 1 : -1,
}))

// 只给工具栏自身的 div 绑定指令，插槽中的业务节点保持各自的事件和样式。
function AccessoryContent(_, { slots }) {
	const [element] = slots.default()
	return props.diminaApplyDirectives?.[APPLY_ACCESSORY_DIRECTIVES]?.(element) ?? element
}
</script>

<template>
	<Teleport :to="portal?.getTarget() ?? 'body'">
		<AccessoryContent>
			<div ref="accessoryRef" v-bind="{ ...$attrs, ...ownerScope }" class="dd-keyboard-accessory" :style="accessoryStyle">
				<slot />
			</div>
		</AccessoryContent>
	</Teleport>
</template>

<style lang="scss">
.dd-keyboard-accessory {
	overflow: auto;
}
</style>
