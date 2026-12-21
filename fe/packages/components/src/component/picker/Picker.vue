<script setup>
// 从底部弹起的滚动选择器
// https://developers.weixin.qq.com/miniprogram/dev/component/picker.html

import { triggerComponentEvent, triggerEvent, useInfo } from '@/common/events'
import { attachTouchEvents } from '@/common/touchGestures'
import { useTouchEvents } from '@/common/useTouchEvents'
import PickerColumn from './PickerColumn.vue'
import { useRegionPicker } from './region'

const props = defineProps({
	/**
	 * 选择器的标题
	 */
	headerText: {
		type: String,
	},
	/**
	 * 选择器类型
	 */
	mode: {
		type: String,
		default: 'selector',
		validator: (value) => {
			return ['selector', 'multiSelector', 'time', 'date', 'region'].includes(value)
		},
	},
	/**
	 * 是否禁用
	 */
	disabled: {
		type: Boolean,
		default: false,
	},
	// 普通选择器：mode = selector, 多列选择器：mode = multiSelector
	/**
	 * mode 为 selector 或 multiSelector 时，range 有效
	 */
	range: {
		type: [Array, Object],
		default: () => [],
	},
	/**
	 * 当 range 是一个 Object Array 时，通过 range-key 来指定 Object 中 key 的值作为选择器显示内容
	 */
	rangeKey: {
		type: String,
	},
	// 时间选择器：mode = time, 日期选择器：mode = date
	/**
	 * 表示有效时间范围的开始，字符串格式为"hh:mm"
	 * 表示有效日期范围的开始，字符串格式为"YYYY-MM-DD"
	 */
	start: {
		type: String,
	},
	/**
	 * 表示有效时间范围的结束，字符串格式为"hh:mm"
	 * 表示有效日期范围的结束，字符串格式为"YYYY-MM-DD"
	 */
	end: {
		type: String,
	},
	/**
	 * 有效值 year,month,day，表示选择器的粒度
	 */
	fields: {
		type: String,
		default: 'day',
		validator: (value) => {
			return ['year', 'month', 'day'].includes(value)
		},
	},
	value: {
		type: [Number, String, Array],
	},
	customItem: {
		type: String,
		default: '',
	},
	level: {
		type: String,
		default: 'region',
	},
	name: {
		type: String,
	},
	autoFill: {
		type: String,
	},
})


function today() {
	const now = new Date()
	const month = String(now.getMonth() + 1).padStart(2, '0')
	const day = String(now.getDate()).padStart(2, '0')
	return `${now.getFullYear()}-${month}-${day}`
}

function defaultValue(mode) {
	switch (mode) {
		case 'selector': return 0
		case 'multiSelector':
		case 'region': return []
		case 'date': return today()
		case 'time': return ''
	}
}

const showPicker = ref(false)
const currentValue = ref()
const tempValue = ref()

// Vue 会缓存 prop 工厂的返回值，切换 mode 时需要重新选择默认值。
watch([() => props.mode, () => props.value], ([mode, value]) => {
	currentValue.value = value ?? defaultValue(mode)
	tempValue.value = currentValue.value
}, { deep: true, immediate: true })

const dateTimeRange = computed(() => {
	if (props.mode === 'time') {
		const start = normalizeTime(props.start) ?? '00:00'
		const end = normalizeTime(props.end) ?? '23:59'
		return { start, end: end < start ? start : end }
	}

	let start = normalizeDate(props.start)
	let end = normalizeDate(props.end, true)
	if (!start || !end) {
		// 默认年份窗口应覆盖已确认的日期、正在选择的日期和另一侧边界。
		const currentYear = new Date().getFullYear()
		const dates = [start, end, normalizeDate(currentValue.value)]
		if (showPicker.value) dates.push(normalizeDate(tempValue.value))
		const years = dates.filter(Boolean).map(date => Number(date.slice(0, 4)))
		start ??= `${String(Math.min(currentYear - 10, ...years)).padStart(4, '0')}-01-01`
		end ??= `${Math.max(currentYear + 10, ...years)}-12-31`
	}
	return { start, end: end < start ? start : end }
})
const dateTimeSeparator = computed(() => props.mode === 'time' ? ':' : '-')
const selectedValue = computed(() => {
	const value = tempValue.value
	if (props.mode === 'selector') {
		const index = optionIndex(value, displayOptions.value)
		return typeof value === 'string' ? String(index) : index
	}
	if (props.mode === 'multiSelector') {
		const indices = Array.isArray(value) ? value : []
		return displayOptions.value.map((column, index) => optionIndex(indices[index], column))
	}
	return normalizePickerValue(value)
})
const selectedParts = computed(() => selectedValue.value.split(dateTimeSeparator.value))

function optionIndex(value, options) {
	if (typeof value !== 'number' && typeof value !== 'string') return 0
	const index = Number(value)
	return Number.isInteger(index) ? Math.max(0, Math.min(index, options.length - 1)) : 0
}

watch([() => props.disabled, () => props.mode === 'region'], () => {
	showPicker.value = false
})

const { region, changeRegion } = useRegionPicker(props, showPicker, tempValue, error => {
	showPicker.value = false
	triggerComponentEvent('error', {
		info,
		element: rootRef.value,
		detail: { errMsg: `picker:fail loading region data: ${error.message}` },
	})
})

// 点击触发选择器显示
const handleTrigger = () => {
	if (props.disabled) return
	tempValue.value = currentValue.value
	showPicker.value = true
}

// 取消选择
const handleCancel = () => {
	showPicker.value = false

	triggerComponentEvent('cancel', {
		info,
		element: rootRef.value,
		detail: {},
	})
}

const info = useInfo()
// 确认选择
const handleConfirm = () => {
	const regionDetail = props.mode === 'region' ? region.value?.detail : undefined
	if (props.mode === 'region' && !regionDetail) return
	const value = regionDetail?.value ?? selectedValue.value
	currentValue.value = value
	collectFormValue?.(props.name, value)
	showPicker.value = false
	triggerComponentEvent('change', {
		info,
		element: rootRef.value,
		detail: regionDetail ?? {
			value: props.mode === 'selector' ? String(value) : value,
		},
	})
}

const collectFormValue = inject('collectFormValue', undefined)
const registerFormControl = inject('registerFormControl', undefined)
// 表单只读取已确认的值，范围变化时也要校正日期和时间，保留 reset 后的空值。
const formValue = computed(() => currentValue.value === '' ? '' : normalizePickerValue(currentValue.value))
watch(formValue, value => collectFormValue?.(props.name, value), { deep: true, immediate: true })
const unregisterFormControl = registerFormControl?.({
	getName: () => props.name,
	getValue: () => formValue.value,
	reset: () => {
		currentValue.value = props.mode === 'selector' ? -1 : ''
		tempValue.value = currentValue.value
		collectFormValue?.(props.name, currentValue.value)
	},
})
onBeforeUnmount(() => unregisterFormControl?.())

// 计算显示的选项数据
const displayOptions = computed(() => {
	switch (props.mode) {
		case 'selector':
			return getDisplayRange(props.range)
		case 'multiSelector':
			return rangeItems(props.range).map(getDisplayRange)
		case 'time':
			return getTimeOptions()
		case 'date':
			return getDateOptions()
		default:
			return []
	}
})

// 框架可能将数组转为以数字下标为键的对象。
function rangeItems(range) {
	if (Array.isArray(range)) return range
	return range && typeof range === 'object' ? Object.values(range) : []
}

function getDisplayRange(range) {
	const items = rangeItems(range)
	if (typeof items[0] !== 'object') return items
	if (props.rangeKey) return items.map(item => item?.[props.rangeKey] ?? '')
	return items.map(item => item?.name ?? item?.label ?? item?.text ?? item?.value ?? String(item ?? ''))
}

function normalizeTime(value) {
	const match = /^([01]?\d|2[0-3]):([0-5]?\d)$/.exec(value)
	if (!match) return
	return `${match[1].padStart(2, '0')}:${match[2].padStart(2, '0')}`
}

function daysInMonth(year, month) {
	const lastDay = new Date(0)
	lastDay.setUTCFullYear(Number(year), month, 0)
	return lastDay.getUTCDate()
}

// 先限制到当月的最后一天，避免 Date 将 2 月 31 日进位到 3 月。
function normalizeDate(value, isEnd = false) {
	const match = /^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?$/.exec(value)
	if (!match) return
	const [, year, rawMonth = isEnd ? 12 : 1, rawDay = isEnd ? 31 : 1] = match
	const month = Math.max(1, Math.min(12, Number(rawMonth)))
	const day = Math.max(1, Math.min(daysInMonth(year, month), Number(rawDay)))
	return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

// 统一为 YYYY-MM-DD 或 HH:mm 后可以直接比较，先限制完整值，再按粒度截取。
function normalizePickerValue(value) {
	if (props.mode !== 'date' && props.mode !== 'time') return value
	const { start, end } = dateTimeRange.value
	const normalized = props.mode === 'time' ? normalizeTime(value) : normalizeDate(value || today())
	const selected = !normalized || normalized < start ? start : normalized > end ? end : normalized
	if (props.mode === 'date') {
		if (props.fields === 'year') return selected.slice(0, 4)
		if (props.fields === 'month') return selected.slice(0, 7)
	}
	return selected
}

function numberColumn(first, last, width = 2) {
	return Array.from({ length: last - first + 1 }, (_, i) => String(first + i).padStart(width, '0'))
}

function getTimeOptions() {
	const { start, end } = dateTimeRange.value
	const [startHour, startMinute] = start.split(':').map(Number)
	const [endHour, endMinute] = end.split(':').map(Number)
	const hour = Number(selectedParts.value[0])
	const first = hour === startHour ? startMinute : 0
	const last = hour === endHour ? endMinute : 59
	return [numberColumn(startHour, endHour), numberColumn(first, last)]
}

function getDateOptions() {
	const { start, end } = dateTimeRange.value
	const [year, month] = selectedParts.value.map(Number)
	const [startYear, startMonth, startDay] = start.split('-').map(Number)
	const [endYear, endMonth, endDay] = end.split('-').map(Number)
	const columns = [numberColumn(startYear, endYear, 4)]
	if (selectedParts.value.length >= 2) {
		columns.push(numberColumn(year === startYear ? startMonth : 1, year === endYear ? endMonth : 12))
	}
	if (selectedParts.value.length === 3) {
		const first = year === startYear && month === startMonth ? startDay : 1
		const last = year === endYear && month === endMonth ? endDay : daysInMonth(year, month)
		columns.push(numberColumn(first, last))
	}
	return columns
}

// 处理列变化（多列选择器）
const handleColumnChange = (columnIndex, value) => {
	if (props.mode !== 'multiSelector' || selectedValue.value[columnIndex] === value) return
	// 联动更新选项或 value 后，以当前显示的各列下标为准，不改写传入的数组。
	const indices = [...selectedValue.value]
	indices[columnIndex] = value
	tempValue.value = indices
	triggerComponentEvent('columnchange', {
		info,
		element: rootRef.value,
		detail: { column: columnIndex, value },
	})
}

// 处理单列变化
const handleSingleChange = (_event, value) => {
	if (props.mode === 'selector') {
		tempValue.value = value
	}
}

// 受范围限制的列不一定从 0 开始，按当前选项将滚轮下标映射回实际值。
const handleDateTimeChange = (index, value) => {
	const parts = [...selectedParts.value]
	parts[index] = displayOptions.value[index][value]
	tempValue.value = normalizePickerValue(parts.join(dateTimeSeparator.value))
}

const rootRef = ref(null)
function handleTap({ event }) {
	if (props.disabled) return
	triggerEvent('tap', { event, info })
	handleTrigger()
}

useTouchEvents(info, rootRef, { tapHandler: handleTap })

const portal = inject('dimina-portal', null)
const popupRef = ref(null)
const cancelRef = ref(null)
const confirmRef = ref(null)
watch(popupRef, (element, _previous, onCleanup) => {
	if (!element) return
	// 弹层在 touchend 后创建，浏览器补发的 click 可能重新命中遮罩或按钮。
	// 复用手势状态机，只响应在弹层上开始的完整操作，不把开启动作当成取消或确认。
	const detach = attachTouchEvents({ attrs: {} }, element, {
		tapHandler: ({ event }) => {
			if (event.target === element || cancelRef.value?.contains(event.target)) {
				handleCancel()
			} else if (confirmRef.value?.contains(event.target)) {
				handleConfirm()
			}
		},
	})
	onCleanup(detach)
}, { flush: 'post' })
</script>

<template>
	<div ref="rootRef" v-bind="$attrs" class="dd-picker">
		<slot />

		<!-- 指令作用于唯一的触发区根节点，弹层移出其布局和手势范围。 -->
		<Teleport v-if="showPicker" :to="portal?.getTarget() ?? 'body'">
			<div ref="popupRef" class="dd-picker-overlay" @click.stop>
				<div class="dd-picker-container">
					<!-- 标题栏 -->
					<div class="dd-picker-header">
						<div ref="cancelRef" class="dd-picker-action dd-picker-cancel">取消</div>
						<div class="dd-picker-title">{{ headerText || '' }}</div>
						<div ref="confirmRef" class="dd-picker-action dd-picker-confirm" :aria-disabled="mode === 'region' && !region">确定</div>
					</div>

					<!-- 选择器内容 -->
					<div class="dd-picker-body">
						<!-- 普通选择器 -->
						<template v-if="mode === 'selector'">
							<PickerColumn
								:options="displayOptions"
								:value="Number(selectedValue)"
								@change="handleSingleChange"
							/>
						</template>

						<!-- 多列选择器 -->
						<template v-else-if="mode === 'multiSelector'">
							<div class="dd-picker-columns">
								<PickerColumn
									v-for="(column, index) in displayOptions"
									:key="`column-${index}`"
									:options="column"
									:value="selectedValue[index]"
									@change="(_event, value) => handleColumnChange(index, value)"
								/>
							</div>
						</template>

						<template v-else-if="mode === 'region'">
							<div v-if="region" class="dd-picker-columns">
								<PickerColumn
									v-for="(column, index) in region.columns"
									:key="column.key"
									class="dd-picker-region-column"
									:options="column.options"
									:value="column.index"
									@change="(_event, value) => changeRegion(index, value)"
								/>
							</div>
							<div v-else class="dd-picker-loading" role="status">加载中…</div>
						</template>

						<!-- 日期、时间选择器 -->
						<template v-else-if="mode === 'date' || mode === 'time'">
							<div :key="mode" class="dd-picker-columns">
								<PickerColumn
									v-for="(column, index) in displayOptions"
									:key="index"
									:options="column"
									:value="column.indexOf(selectedParts[index])"
									@change="(_event, value) => handleDateTimeChange(index, value)"
								/>
							</div>
						</template>
					</div>
				</div>
			</div>
		</Teleport>
	</div>
</template>

<style lang="scss">
.dd-picker {
	display: block;
	cursor: pointer;

	&[hidden] {
		display: none;
	}
}

// 选择器弹窗样式
.dd-picker-overlay {
	position: fixed;
	top: 0;
	left: 0;
	right: 0;
	bottom: 0;
	background-color: rgba(0, 0, 0, 0.6);
	z-index: 1000;
	display: flex;
	align-items: flex-end;
	animation: fadeIn 0.3s ease;
}

.dd-picker-container {
	width: 100%;
	background-color: #ffffff;
	border-radius: 12px 12px 0 0;
	max-height: 80vh;
	animation: slideUp 0.3s ease;
}

.dd-picker-header {
	position: relative;
	display: flex;
	align-items: center;
	justify-content: space-between;
	padding: 16px 20px;
	background-color: #fafafa;
	border-radius: 12px 12px 0 0;

	&::after {
		content: '';
		position: absolute;
		left: 0;
		right: 0;
		bottom: 0;
		height: 1px;
		border-bottom: 1px solid rgba(0, 0, 0, 0.1);
		transform: scaleY(0.5);
		transform-origin: 0 100%;
		pointer-events: none;
	}
}

.dd-picker-action {
	font-size: 16px;
	cursor: pointer;
	padding: 4px 8px;
	border-radius: 4px;
	transition: background-color 0.2s ease;
	
	&:hover {
		background-color: rgba(0, 0, 0, 0.05);
	}
}

.dd-picker-cancel {
	color: #999999;
}

.dd-picker-confirm {
	color: #09bb07;
	font-weight: 500;

	&[aria-disabled='true'] {
		opacity: 0.5;
	}
}

.dd-picker-loading {
	text-align: center;
	line-height: 220px;
	color: #999;
}

.dd-picker-title {
	font-size: 16px;
	font-weight: 500;
	color: #333333;
}

.dd-picker-body {
	padding: 20px 0;
	background-color: #ffffff;
}

.dd-picker-columns {
	display: flex;
	align-items: center;
	gap: 0;
}

// 动画效果
@keyframes fadeIn {
	from {
		opacity: 0;
	}
	to {
		opacity: 1;
	}
}

@keyframes slideUp {
	from {
		transform: translateY(100%);
	}
	to {
		transform: translateY(0);
	}
}
</style>
