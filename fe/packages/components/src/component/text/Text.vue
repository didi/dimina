<script setup>
import { Fragment, Text as VNodeText, h, useSlots } from 'vue'
import { useInfo } from '@/common/events'
import { useTouchEvents } from '@/common/useTouchEvents'
// 文本
// https://developers.weixin.qq.com/miniprogram/dev/component/text.html

const props = defineProps({
	/** @deprecated 请使用 user-select */
	selectable: {
		type: Boolean,
		default: false,
	},
	/**
	 * 文本是否可选，该属性会使文本节点显示为 inline-block
	 */
	userSelect: {
		type: Boolean,
		default: false,
	},
	/**
	 * 显示连续空格
	 * ensp	中文字符空格一半大小
	 * emsp	中文字符空格大小
	 * nbsp	根据字体设置的空格大小
	 */
	space: {
		type: String,
		validator: (value) => {
			return ['ensp', 'emsp', 'nbsp'].includes(value)
		},
	},
	/**
	 * 是否解码
	 * decode可以解析的有 &nbsp; &lt; &gt; &amp; &apos; &ensp; &emsp;
	 */
	decode: {
		type: Boolean,
		default: false,
	},
})

const textRef = ref(null)
const slots = useSlots()

function htmlDecode(e) {
	// 处理空格替换
	const spaces = {
		nbsp: '\u00A0',
		ensp: '\u2002',
		emsp: '\u2003',
	}
	if (spaces[props.space]) {
		e = e.replace(/ /g, spaces[props.space])
	}

	// 处理解码
	if (props.decode) {
		e = e
			.replace(/&nbsp;/g, '\u00A0')
			.replace(/&ensp;/g, '\u2002')
			.replace(/&emsp;/g, '\u2003')
			.replace(/&lt;/g, '<')
			.replace(/&gt;/g, '>')
			.replace(/&quot;/g, '"')
			.replace(/&apos;/g, '\'')
			.replace(/&amp;/g, '&')
	}

	return e
}

function formatTextString(text) {
	const decodedText = htmlDecode(text)
	const parts = decodedText.split(/\\n|\r?\n/)
	if (parts.length <= 1) {
		return [decodedText]
	}
	const nodes = []
	for (let i = 0; i < parts.length; i++) {
		if (parts[i]) {
			nodes.push(parts[i])
		}
		if (i < parts.length - 1) {
			nodes.push(h('br'))
		}
	}
	return nodes
}

function formatVNodes(vnodes) {
	const result = []
	for (const vnode of vnodes || []) {
		if (vnode == null) {
			continue
		}
		if (typeof vnode === 'string' || typeof vnode === 'number') {
			result.push(...formatTextString(String(vnode)))
		}
		else if (vnode.type === VNodeText && typeof vnode.children === 'string') {
			result.push(...formatTextString(vnode.children))
		}
		else if (vnode.type === Fragment && Array.isArray(vnode.children)) {
			result.push(...formatVNodes(vnode.children))
		}
		else {
			result.push(vnode)
		}
	}
	return result
}

const FormattedTextContent = () => formatVNodes(slots.default?.() || [])

const info = useInfo()

// owner 常驻，运行期新增或切换 bind/catch 时无需等待组件重建。
useTouchEvents(info, textRef)

const canSelect = computed(() => props.userSelect || props.selectable)
</script>

<template>
	<span
		ref="textRef" v-bind="$attrs" class="dd-text" :class="{ 'dd-text-selectable': canSelect }"
	>
		<FormattedTextContent />
	</span>
</template>

<style lang="scss">
.dd-text {
	user-select: none;
	display: inline;

	&[hidden] {
		display: none;
	}
}

.dd-text-selectable {
	cursor: auto;
	display: inline-block;
	user-select: text;
}
</style>
