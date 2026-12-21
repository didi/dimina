import towns from 'province-city-china/dist/town.json' with { type: 'json' }

// 区县码 + 乡镇码前三位构成九位街道码。同码异名只保留首条。
// 按区县存为紧凑字符串，打开第四列时只需展开当前区县。
const streets = {}
const seen = new Set()
for (const { code, town, name } of towns) {
	const suffix = town.slice(0, 3)
	if (seen.has(code + suffix)) continue
	seen.add(code + suffix)
	streets[code] = (streets[code] ? streets[code] + '|' : '') + suffix + name
}

export default streets
