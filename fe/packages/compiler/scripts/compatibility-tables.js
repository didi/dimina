export function parseSingleColumnTable(markdown, heading) {
	const section = getSectionContent(markdown, heading)
	const items = []

	for (const row of getMarkdownRows(section)) {
		if (row.length !== 1 || row[0] === heading.replace(/列表$/, '') || isDividerCell(row[0])) {
			continue
		}
		items.push(stripMarkdownCode(row[0]))
	}

	return items
}

export function parseApiTable(markdown) {
	const section = getSectionContent(markdown, 'API 列表')
	const apis = Object.create(null)
	const platforms = ['Android', 'iOS', 'Harmony', 'Web']
	let header

	for (const row of getMarkdownRows(section)) {
		if (row.includes('API 名称')) {
			header = row
			continue
		}

		if (!header || row.some(isDividerCell)) {
			continue
		}

		const apiName = stripMarkdownCode(row[header.indexOf('API 名称')])
		if (apiName) {
			apis[apiName] = Object.fromEntries(platforms.map(platform => {
				const value = row[header.indexOf(platform)]
				return [platform, value === '✓' ? 'supported' : value === '✗' ? 'unavailable' : 'unverified']
			}))
		}
	}

	return apis
}

function getSectionContent(markdown, heading) {
	const sectionStart = markdown.indexOf(`## ${heading}`)
	if (sectionStart === -1) {
		return ''
	}

	const nextSection = markdown.indexOf('\n## ', sectionStart + 1)
	return nextSection === -1
		? markdown.slice(sectionStart)
		: markdown.slice(sectionStart, nextSection)
}

function getMarkdownRows(markdown) {
	return markdown
		.split('\n')
		.map(line => line.trim())
		.filter(line => line.startsWith('|') && line.endsWith('|'))
		.map(line => line.slice(1, -1).split('|').map(cell => cell.trim()))
}

function stripMarkdownCode(value = '') {
	return value.replace(/^`|`$/g, '').trim()
}

function isDividerCell(value = '') {
	return /^:?-{3,}:?$/.test(value.trim())
}
