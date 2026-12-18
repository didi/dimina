<script setup>
// 使整个子树从页面中脱离出来。组件只改变挂载位置，不替业务添加
// fixed、尺寸或 z-index；这与 exparser 的 root-portal-content 语义一致。
// https://developers.weixin.qq.com/miniprogram/dev/component/root-portal.html

const props = defineProps({
	enable: {
		type: Boolean,
		default: true,
	},
	externalClass: String,
})

// 传送后不再位于原页面的样式观察范围内，仍沿用声明组件的样式隔离规则。
const portal = inject('dimina-portal', null)
const target = portal?.getTarget() ?? 'html'
const owner = inject('info', {})
const ownerScope = owner.sId ? { [owner.sId]: '' } : null
const content = ref(null)
watch([content, () => props.enable], ([root, enabled], _, onCleanup) => {
	if (root && enabled && portal) onCleanup(portal.observeRoot(root, owner.styleIsolation))
}, { flush: 'sync' })
</script>

<template>
	<span :class="enable ? 'dd-root-portal-host' : 'dd-root-portal-content'">
		<Teleport :to="target" :disabled="!enable">
			<span ref="content" v-bind="ownerScope" :class="externalClass">
				<slot />
			</span>
		</Teleport>
	</span>
</template>

<style lang="scss">
.dd-root-portal-host {
	display: none;
}

.dd-root-portal-content[hidden] {
	display: none;
}
</style>
