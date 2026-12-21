<script setup>
// https://developers.weixin.qq.com/miniprogram/dev/reference/wxml/template.html

const props = defineProps({
	is: {
		type: String,
		required: true,
	},
	data: {
		type: Object,
	},
	diminaTemplateScope: Object,
})

// 插槽改变了 Vue 父节点，模板名称和抽象节点仍在声明该模板调用的作用域中解析。
const owner = getCurrentInstance().vnode.ctx
const templateComponents = owner?.provides['dimina-template-components'] ?? inject('dimina-template-components', null)
if (owner) provide('dimina-template-owner', owner)
const tplCom = computed(() => {
	const scope = props.diminaTemplateScope
	const name = scope
		? (Object.prototype.hasOwnProperty.call(scope, props.is) ? scope[props.is] : '')
		: (props.is ? `tpl-${props.is}` : '')
	if (!name) return null
	const key = `dd-${name}`
	// A template keeps its caller's custom-component registry while its names
	// are resolved in the declaring WXML file. Missing lexical names render nothing.
	if (templateComponents?.[key]) return templateComponents[key]
	return scope ? null : key
})

const bindProps = computed(() => {
	return {
		...(props.data || {}),
	}
})
</script>

<template>
	<component :is="tplCom" v-bind="{ ...$attrs, data: bindProps }" />
</template>
