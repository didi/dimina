import provinces from 'province-city-china/dist/level.json' with { type: 'json' }

const regions = { root: [] }
for (const { code, name, children = [] } of provinces) {
	regions.root.push([code, name])
	// 直辖市的区县直接挂在省级节点下，选择器使用「北京市 / 北京市 / 东城区」。
	if (name.endsWith('市')) {
		const city = code.slice(0, 2) + '0100'
		regions[code] = [[city, name]]
		regions[city] = children.map(area => [area.code, area.name])
		continue
	}
	regions[code] = []
	for (const city of children) {
		// 直辖县级分组在原始数据里重复带有省名，部分省份还被标成了自治区。
		const cityName = city.code.endsWith('9000')
			? (name.endsWith('自治区') ? '自治区直辖县级行政区划' : '省直辖县级行政区划')
			: city.name
		regions[code].push([city.code, cityName])
		if (city.children) regions[city.code] = city.children.map(area => [area.code, area.name])
	}
}

export default regions
