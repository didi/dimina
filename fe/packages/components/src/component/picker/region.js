import { computed, shallowRef, watch } from 'vue'

const levels = ['province', 'city', 'region', 'sub-district']

function streetOptions(streets, code) {
	return streets?.[code]?.split('|').map(item => [code + item.slice(0, 3), item.slice(3)])
}

// value 是名称数组，滚轮使用下标。沿已选路径逐列查找，离线区划不含邮编。
function selectRegion({ regions, streets }, level, customItem, names) {
	const columns = []
	const detail = { value: [], code: [], postcode: '' }
	let parent = 'root'
	for (const part of levels) {
		let items = part === 'sub-district' ? streetOptions(streets, parent) : regions[parent]
		// 仅在上级选中自定义项时向下延续它，数据缺失的分支到此为止。
		if (parent && !items?.length) break
		if (customItem) items = [['', customItem], ...(items ?? [])]
		const options = items.map(item => item[1])
		const index = Math.max(0, options.indexOf(names[columns.length]))
		const [code, name] = items[index]
		columns.push({ key: part + parent, options, index })
		detail.value.push(name)
		detail.code.push(code)
		if (part === level) break
		parent = code
	}
	return { columns, detail }
}

export function useRegionPicker(props, visible, draft, onError) {
	const data = shallowRef()
	const level = computed(() => levels.includes(props.level) ? props.level : 'region')
	// 弹层关闭、切换模式或层级后，不让较早的加载结果覆盖当前选择。
	watch(() => visible.value && props.mode === 'region' && level.value, async (target, _, onCleanup) => {
		if (!target || (data.value && (target !== 'sub-district' || data.value.streets))) return
		let active = true
		onCleanup(() => { active = false })
		try {
			const [regions, streets] = await Promise.all([
				import('./region-data.js'),
				target === 'sub-district' && import('./region-streets.js'),
			])
			if (active) data.value = { regions: regions.default, streets: streets?.default }
		} catch (error) {
			if (active) onError(error)
		}
	})

	const region = computed(() => {
		if (!data.value || (level.value === 'sub-district' && !data.value.streets)) return
		return selectRegion(data.value, level.value, props.customItem, Array.isArray(draft.value) ? draft.value : [])
	})
	function changeRegion(column, index) {
		const { columns, detail } = region.value
		// 切换上级时丢弃下级草稿，避免同名区县被误选。
		draft.value = [...detail.value.slice(0, column), columns[column].options[index]]
	}
	return { region, changeRegion }
}
