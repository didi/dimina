import Prism from 'prismjs'

Prism.manual = true

// Register lightweight syntax grammars directly on the ESM Prism instance so
// production bundlers never rely on global `window.Prism` side-effect ordering.
Prism.languages.json ||= {
	property: { pattern: /(^|[^\\])"(?:\\.|[^\\"\r\n])*"(?=\s*:)/, lookbehind: true, greedy: true },
	string: { pattern: /(^|[^\\])"(?:\\.|[^\\"\r\n])*"(?!\s*:)/, lookbehind: true, greedy: true },
	comment: { pattern: /\/\/.*|\/\*[\s\S]*?(?:\*\/|$)/, greedy: true },
	number: /-?\b\d+(?:\.\d+)?(?:e[+-]?\d+)?\b/i,
	punctuation: /[{}[\],]/,
	operator: /:/,
	boolean: /\b(?:false|true)\b/,
	null: { pattern: /\bnull\b/, alias: 'keyword' },
}

Prism.languages.bash ||= {
	comment: { pattern: /(^|[^"{\\$])#.*/, lookbehind: true },
	string: { pattern: /(["'])(?:\\[\s\S]|(?!\1)[^\\])*\1/, greedy: true },
	keyword: /\b(?:if|then|else|elif|fi|for|in|do|done|while|case|esac|export|local|return|cd|pnpm|npm|npx|node|git|sh|bash|curl)\b/,
	operator: /&&|\|\||[|><=]/,
	punctuation: /[;()[\]{}]/,
}

Prism.languages.yaml ||= {
	comment: /#.*/,
	property: { pattern: /(^\s*)[a-zA-Z0-9_.-]+(?=\s*:)/m, lookbehind: true },
	string: { pattern: /(["'])(?:\\.|(?!\1)[^\\])*\1/, greedy: true },
	boolean: /\b(?:true|false|yes|no|null)\b/i,
	number: /\b-?\d+(?:\.\d+)?\b/,
	punctuation: /[:[\]{},-]/,
}

Prism.languages.typescript ||= Prism.languages.extend('javascript', {
	keyword: /\b(?:as|async|await|break|case|catch|class|const|continue|debugger|default|delete|do|else|enum|export|extends|finally|for|from|function|get|if|implements|import|in|instanceof|interface|keyof|let|module|namespace|new|null|of|package|private|protected|public|readonly|return|set|static|super|switch|this|throw|try|type|typeof|undefined|var|void|while|with|yield)\b/,
})

Prism.languages.kotlin ||= Prism.languages.extend('clike', {
	keyword: /\b(?:abstract|actual|annotation|as|break|by|catch|class|companion|const|constructor|continue|crossinline|data|do|else|enum|expect|external|final|finally|for|fun|get|if|import|in|infix|init|inline|inner|interface|internal|is|lateinit|noinline|null|object|open|operator|out|override|package|private|protected|public|reified|return|sealed|set|super|suspend|tailrec|this|throw|try|typealias|val|var|vararg|when|where|while)\b/,
})

Prism.languages.swift ||= Prism.languages.extend('clike', {
	keyword: /\b(?:actor|as|async|await|break|case|catch|class|continue|default|defer|do|else|enum|extension|fallthrough|fileprivate|for|func|guard|if|import|in|init|inout|internal|is|let|mutating|nil|nonisolated|open|operator|override|private|protocol|public|repeat|rethrows|return|self|Self|some|static|struct|subscript|super|switch|throw|throws|try|typealias|var|where|while)\b/,
})

Prism.languages.java ||= Prism.languages.extend('clike', {
	keyword: /\b(?:abstract|assert|boolean|break|byte|case|catch|char|class|const|continue|default|do|double|else|enum|exports|extends|final|finally|float|for|if|implements|import|instanceof|int|interface|long|module|native|new|null|package|private|protected|public|record|requires|return|short|static|strictfp|super|switch|synchronized|this|throw|throws|transient|try|var|void|volatile|while)\b/,
})

const LANGUAGE_MAP = {
	js: 'javascript',
	mjs: 'javascript',
	cjs: 'javascript',
	javascript: 'javascript',
	ts: 'typescript',
	typescript: 'typescript',
	json: 'json',
	jsonc: 'json',
	sh: 'bash',
	shell: 'bash',
	bash: 'bash',
	zsh: 'bash',
	html: 'markup',
	xml: 'markup',
	wxml: 'markup',
	svg: 'markup',
	css: 'css',
	wxss: 'css',
	scss: 'css',
	kt: 'kotlin',
	kotlin: 'kotlin',
	swift: 'swift',
	java: 'java',
	groovy: 'java',
	gradle: 'java',
	yml: 'yaml',
	yaml: 'yaml',
	ets: 'typescript',
	arkts: 'typescript',
	objc: 'clike',
	c: 'clike',
	cpp: 'clike',
	cs: 'clike',
	csharp: 'clike',
	dart: 'clike',
}

export function escapeHtml(value = '') {
	return String(value)
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;')
}

export function slugifyHeading(text, seen = new Map()) {
	const base = text
		.replace(/`([^`]+)`/g, '$1')
		.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
		.replace(/[*_~]/g, '')
		.trim()
		.toLowerCase()
		.replace(/[^\p{L}\p{N}\s-]/gu, '')
		.replace(/\s+/g, '-')
		.replace(/-+/g, '-')
		.replace(/^-|-$/g, '') || 'section'
	const count = seen.get(base) || 0
	seen.set(base, count + 1)
	return count === 0 ? base : `${base}-${count}`
}

function highlightCode(code, rawLang = '') {
	const key = rawLang.trim().toLowerCase()
	const mapped = LANGUAGE_MAP[key]
	if (mapped && Prism.languages[mapped]) {
		return Prism.highlight(code, Prism.languages[mapped], mapped)
	}
	return escapeHtml(code)
}

const DOC_PATH_LABEL_RE = /^(?:\.{1,2}\/|\/)?[A-Za-z0-9_./-]+\.md(?:#[^\s]*)?$/i

function isRawDocPathLabel(rawLabel) {
	const cleaned = rawLabel.replace(/`/g, '').trim()
	return DOC_PATH_LABEL_RE.test(cleaned)
}

let inlineTokenSeq = 0

function renderInline(text, { currentRepoPath, resolveHref, resolveImage }) {
	const prefix = `@@DIMINA_MD_${++inlineTokenSeq}_`
	const placeholders = []
	const hold = html => {
		const token = `${prefix}${placeholders.length}@@`
		placeholders.push(html)
		return token
	}

	let out = escapeHtml(text)

	// Inline code first so markdown syntax inside backticks is preserved literally.
	out = out.replace(/`([^`]+)`/g, (_, code) => hold(`<code>${code}</code>`))

	// Images ![alt](src)
	out = out.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;([^&]*)&quot;)?\)/g, (_, alt, src, title) => {
		const resolved = resolveImage ? resolveImage(src, currentRepoPath) : src
		const titleAttr = title ? ` title="${title}"` : ''
		return hold(`<img src="${escapeHtml(resolved)}" alt="${alt}" loading="lazy"${titleAttr}>`)
	})

	// Links [label](href)
	out = out.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;([^&]*)&quot;)?\)/g, (_, label, href, title) => {
		const resolved = resolveHref ? resolveHref(href, currentRepoPath) : { type: 'external', url: href }
		const restoredLabelText = label.replace(new RegExp(`${prefix}(\\d+)@@`, 'g'), (match, idx) => {
			const val = placeholders[Number(idx)]
			return val ? val.replace(/<[^>]+>/g, '') : match
		})
		const useResolvedTitle = resolved.type === 'doc' && resolved.title && isRawDocPathLabel(restoredLabelText)
		const renderedLabel = useResolvedTitle
			? escapeHtml(resolved.title)
			: renderInline(label, { currentRepoPath, resolveHref, resolveImage })
		const titleAttr = title ? ` title="${title}"` : ''
		if (resolved.type === 'doc') {
			return hold(`<a href="${escapeHtml(resolved.url)}" data-doc-slug="${escapeHtml(resolved.slug)}" data-doc-hash="${escapeHtml(resolved.hash || '')}"${titleAttr}>${renderedLabel}</a>`)
		}
		if (resolved.type === 'hash') {
			return hold(`<a href="${escapeHtml(resolved.url)}"${titleAttr}>${renderedLabel}</a>`)
		}
		return hold(`<a href="${escapeHtml(resolved.url)}" target="_blank" rel="noreferrer"${titleAttr}>${renderedLabel}</a>`)
	})

	// Strong, emphasis, strikethrough
	out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
	out = out.replace(/~~([^~]+)~~/g, '<del>$1</del>')
	out = out.replace(/(^|[\s(（])\*([^*\n]+)\*(?=[\s).,，。；：！？]|$)/g, '$1<em>$2</em>')

	// Restore placeholders scoped to this renderInline invocation (supports nested images/code inside links).
	const restoreRe = new RegExp(`${prefix}(\\d+)@@`, 'g')
	let previous
	do {
		previous = out
		out = out.replace(restoreRe, (_, idx) => placeholders[Number(idx)])
	} while (out !== previous)

	return out
}

function splitTableCells(line) {
	let trimmed = line.trim()
	if (trimmed.startsWith('|')) trimmed = trimmed.slice(1)
	if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1)
	const cells = []
	let current = ''
	let escaped = false
	let inCode = false
	for (const char of trimmed) {
		if (escaped) {
			current += char
			escaped = false
			continue
		}
		if (char === '\\') {
			escaped = true
			continue
		}
		if (char === '`') {
			inCode = !inCode
			current += char
			continue
		}
		if (char === '|' && !inCode) {
			cells.push(current.trim())
			current = ''
			continue
		}
		current += char
	}
	cells.push(current.trim())
	return cells
}

function isTableSeparator(line) {
	const trimmed = line.trim()
	if (!trimmed.includes('-')) return false
	const cells = splitTableCells(trimmed)
	return cells.length > 0 && cells.every(cell => /^:?-{3,}:?$/.test(cell))
}

function parseTableAlignments(line) {
	return splitTableCells(line).map(cell => {
		const left = cell.startsWith(':')
		const right = cell.endsWith(':')
		if (left && right) return 'center'
		if (right) return 'right'
		return 'left'
	})
}

function getHtmlAttr(tag, name) {
	const match = tag.match(new RegExp(`\\b${name}="([^"]*)"`, 'i'))
	return match ? match[1] : ''
}

function renderSafeHtmlImage(imgTag, options) {
	const rawSrc = getHtmlAttr(imgTag, 'src')
	if (!rawSrc) return ''
	const alt = getHtmlAttr(imgTag, 'alt')
	const width = getHtmlAttr(imgTag, 'width').trim()
	const resolved = options.resolveImage ? options.resolveImage(rawSrc, options.currentRepoPath) : rawSrc
	let styleAttr = ''
	if (/^\d+$/.test(width)) {
		styleAttr = ` style="max-width:min(100%, ${width}px)"`
	}
	return `<img src="${escapeHtml(resolved)}" alt="${escapeHtml(alt)}" loading="lazy"${styleAttr}>`
}

function renderSafeHtmlAnchor(anchorHtml, options) {
	const match = anchorHtml.match(/^<a\b([^>]*)>([\s\S]*?)<\/a>$/i)
	if (!match) return ''
	const href = getHtmlAttr(match[1], 'href')
	const inner = match[2].trim()
	const imgMatch = inner.match(/<img\b[^>]*>/i)
	let innerHtml
	if (imgMatch) {
		innerHtml = renderSafeHtmlImage(imgMatch[0], options)
	}
	else {
		const strongMatch = inner.match(/^<strong>([\s\S]*?)<\/strong>$/i)
		innerHtml = strongMatch
			? `<strong>${escapeHtml(strongMatch[1])}</strong>`
			: escapeHtml(inner.replace(/<[^>]+>/g, ''))
	}
	if (!innerHtml) return ''

	// When an anchor simply links to its own image (e.g. QR code / screenshot preview), link to the resolved image URL.
	if (imgMatch && href && href === getHtmlAttr(imgMatch[0], 'src')) {
		const resolvedImg = options.resolveImage ? options.resolveImage(href, options.currentRepoPath) : href
		return `<a href="${escapeHtml(resolvedImg)}" target="_blank" rel="noreferrer">${innerHtml}</a>`
	}

	const resolved = options.resolveHref ? options.resolveHref(href, options.currentRepoPath) : { type: 'external', url: href }
	if (resolved.type === 'doc') {
		const finalInner = !imgMatch && resolved.title && isRawDocPathLabel(inner.replace(/<[^>]+>/g, ''))
			? escapeHtml(resolved.title)
			: innerHtml
		return `<a href="${escapeHtml(resolved.url)}" data-doc-slug="${escapeHtml(resolved.slug)}" data-doc-hash="${escapeHtml(resolved.hash || '')}">${finalInner}</a>`
	}
	if (resolved.type === 'hash') {
		return `<a href="${escapeHtml(resolved.url)}">${innerHtml}</a>`
	}
	return `<a href="${escapeHtml(resolved.url)}" target="_blank" rel="noreferrer">${innerHtml}</a>`
}

function renderSafeHtmlFragment(fragment, options) {
	const tokens = []
	const regex = /<a\b[^>]*>[\s\S]*?<\/a>|<img\b[^>]*>/gi
	let lastIndex = 0
	for (const match of fragment.matchAll(regex)) {
		const before = fragment.slice(lastIndex, match.index).replace(/<[^>]+>/g, '')
		if (before) tokens.push(escapeHtml(before))
		const part = match[0]
		tokens.push(part.toLowerCase().startsWith('<a') ? renderSafeHtmlAnchor(part, options) : renderSafeHtmlImage(part, options))
		lastIndex = match.index + part.length
	}
	const tail = fragment.slice(lastIndex).replace(/<[^>]+>/g, '')
	if (tail) tokens.push(escapeHtml(tail))
	return tokens.join('').trim()
}

/** Convert repository Markdown into styled HTML + TOC headings. */
export function renderMarkdown(markdown = '', options = {}) {
	const lines = String(markdown).replace(/\r\n?/g, '\n').split('\n')
	const seenIds = new Map()
	const toc = []
	const blocks = []
	let i = 0

	const inline = text => renderInline(text, options)

	while (i < lines.length) {
		const line = lines[i]
		const trimmed = line.trim()

		if (!trimmed) {
			i++
			continue
		}

		// Fenced code block
		const fenceMatch = trimmed.match(/^(`{3,}|~{3,})\s*([^\s`]*)/)
		if (fenceMatch) {
			const fenceChar = fenceMatch[1][0]
			const fenceLen = fenceMatch[1].length
			const lang = fenceMatch[2] || ''
			const codeLines = []
			i++
			while (i < lines.length) {
				const closing = lines[i].trim()
				if (closing.startsWith(fenceChar.repeat(fenceLen)) && closing.replaceAll(fenceChar, '').trim() === '') {
					i++
					break
				}
				codeLines.push(lines[i])
				i++
			}
			const rawCode = codeLines.join('\n')
			if (lang.trim().toLowerCase() === 'mermaid') {
				const escapedSource = escapeHtml(rawCode)
				blocks.push(
					`<figure class="docs-mermaid" data-mermaid-source="${escapedSource}">` +
					`<div class="docs-mermaid__canvas"><pre class="docs-mermaid__fallback"><code>${escapedSource}</code></pre></div>` +
					`</figure>`,
				)
				continue
			}
			const displayLang = lang ? escapeHtml(lang) : 'text'
			const highlighted = highlightCode(rawCode, lang)
			blocks.push(
				`<div class="docs-code">` +
				`<div class="docs-code__bar"><span class="docs-code__lang">${displayLang}</span><button type="button" class="docs-code__copy">复制</button></div>` +
				`<pre><code>${highlighted}</code></pre>` +
				`</div>`,
			)
			continue
		}

		// ATX Headings
		const headingMatch = trimmed.match(/^(#{1,4})\s+(.+?)\s*#*$/)
		if (headingMatch) {
			const level = headingMatch[1].length
			const rawText = headingMatch[2]
			const id = slugifyHeading(rawText, seenIds)
			const plainText = rawText
				.replace(/`([^`]+)`/g, '$1')
				.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
				.replace(/[*_~]/g, '')
				.trim()
			if (level === 2 || level === 3) {
				toc.push({ level, text: plainText, id })
			}
			const anchor = (level === 2 || level === 3)
				? `<a class="docs-heading-anchor" href="#${escapeHtml(id)}" aria-label="${escapeHtml(plainText)} 章节链接">#</a>`
				: ''
			blocks.push(`<h${level} id="${escapeHtml(id)}">${inline(rawText)}${anchor}</h${level}>`)
			i++
			continue
		}

		// Horizontal rule
		if (/^(?:[-*_]\s*){3,}$/.test(trimmed)) {
			blocks.push('<hr>')
			i++
			continue
		}

		// Blockquote
		if (trimmed.startsWith('>')) {
			const quoteLines = []
			while (i < lines.length && lines[i].trim().startsWith('>')) {
				quoteLines.push(lines[i].trim().replace(/^>\s?/, ''))
				i++
			}
			const inner = renderMarkdown(quoteLines.join('\n'), options).html
			blocks.push(`<blockquote>${inner}</blockquote>`)
			continue
		}

		// GFM Pipe table
		if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
			const headers = splitTableCells(line)
			const alignments = parseTableAlignments(lines[i + 1])
			i += 2
			const rows = []
			while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
				rows.push(splitTableCells(lines[i]))
				i++
			}
			const headHtml = headers
				.map((cell, idx) => `<th style="text-align:${alignments[idx] || 'left'}">${inline(cell)}</th>`)
				.join('')
			const bodyHtml = rows
				.map(row => `<tr>${headers.map((_, idx) => `<td style="text-align:${alignments[idx] || 'left'}">${inline(row[idx] || '')}</td>`).join('')}</tr>`)
				.join('')
			blocks.push(`<div class="docs-table-wrap"><table><thead><tr>${headHtml}</tr></thead><tbody>${bodyHtml}</tbody></table></div>`)
			continue
		}

		// Unordered / ordered list
		const listMatch = line.match(/^(\s*)([-*+]|\d+\.)\s+(.+)$/)
		if (listMatch) {
			const ordered = /\d+\./.test(listMatch[2])
			const tag = ordered ? 'ol' : 'ul'
			const items = []
			while (i < lines.length) {
				const itemMatch = lines[i].match(/^(\s*)([-*+]|\d+\.)\s+(.+)$/)
				if (!itemMatch) break
				const isCurrentOrdered = /\d+\./.test(itemMatch[2])
				if (isCurrentOrdered !== ordered) break
				const itemLines = [itemMatch[3]]
				i++
				while (i < lines.length && lines[i].trim() && !lines[i].match(/^\s*(?:[-*+]|\d+\.)\s+/) && !lines[i].trim().startsWith('#') && !lines[i].trim().startsWith('```')) {
					if (/^\s{2,}/.test(lines[i])) {
						itemLines.push(lines[i].trim())
						i++
					}
					else {
						break
					}
				}
				items.push(`<li>${inline(itemLines.join(' '))}</li>`)
			}
			blocks.push(`<${tag}>${items.join('')}</${tag}>`)
			continue
		}

		// Raw HTML blocks used in repository READMEs (<details>, <table>, <p>, standalone <img>/<a>)
		if (/^<details\b/i.test(trimmed)) {
			const isOpen = /\bopen\b/i.test(trimmed)
			const innerLines = []
			let summaryText = ''
			i++
			while (i < lines.length) {
				const currTrim = lines[i].trim()
				if (/^<\/details>/i.test(currTrim)) {
					i++
					break
				}
				const sumMatch = currTrim.match(/^<summary\b[^>]*>([\s\S]*?)<\/summary>$/i)
				if (sumMatch) {
					summaryText = sumMatch[1].replace(/<[^>]+>/g, '').trim()
				}
				else {
					innerLines.push(lines[i])
				}
				i++
			}
			const innerHtml = renderMarkdown(innerLines.join('\n'), options).html
			blocks.push(`<details class="docs-details"${isOpen ? ' open' : ''}><summary>${escapeHtml(summaryText || '展开详情')}</summary>${innerHtml}</details>`)
			continue
		}

		if (/^<table\b/i.test(trimmed)) {
			const tableLines = [trimmed]
			i++
			while (i < lines.length && !/<\/table>/i.test(tableLines[tableLines.length - 1])) {
				tableLines.push(lines[i].trim())
				i++
			}
			const rawTable = tableLines.join('\n')
			const headers = [...rawTable.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/gi)].map(m => renderSafeHtmlFragment(m[1], options))
			const bodyMatch = rawTable.match(/<tbody\b[^>]*>([\s\S]*?)<\/tbody>/i)
			const rowSource = bodyMatch ? bodyMatch[1] : rawTable
			const rows = [...rowSource.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)]
				.map(m => [...m[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(cell => renderSafeHtmlFragment(cell[1], options)))
				.filter(cells => cells.length > 0)
			if (headers.length || rows.length) {
				const headHtml = headers.length
					? `<thead><tr>${headers.map(cell => `<th style="text-align:center">${cell}</th>`).join('')}</tr></thead>`
					: ''
				const bodyHtml = rows.length
					? `<tbody>${rows.map(row => `<tr>${row.map(cell => `<td style="text-align:center">${cell}</td>`).join('')}</tr>`).join('')}</tbody>`
					: ''
				blocks.push(`<div class="docs-table-wrap"><table>${headHtml}${bodyHtml}</table></div>`)
			}
			continue
		}

		if (/^<p\b/i.test(trimmed)) {
			const align = getHtmlAttr(trimmed, 'align').toLowerCase()
			const pLines = [trimmed]
			if (!/<\/p>/i.test(trimmed)) {
				i++
				while (i < lines.length) {
					pLines.push(lines[i].trim())
					if (/<\/p>/i.test(lines[i])) {
						i++
						break
					}
					i++
				}
			}
			else {
				i++
			}
			const rawInner = pLines.join('\n').replace(/^<p\b[^>]*>/i, '').replace(/<\/p>\s*$/i, '').trim()
			const rendered = renderSafeHtmlFragment(rawInner, options)
			if (rendered) {
				const imgCount = (rendered.match(/<img\b/gi) || []).length
				const nonTagText = rendered.replace(/<[^>]+>/g, '').trim()
				if (imgCount === 1 && !nonTagText) {
					blocks.push(`<figure class="docs-figure">${rendered}</figure>`)
				}
				else if (imgCount > 1 && !nonTagText) {
					blocks.push(`<p class="docs-badges">${rendered}</p>`)
				}
				else {
					const alignClass = align === 'right' ? ' docs-html-links--right' : ''
					blocks.push(`<p class="docs-html-links${alignClass}">${rendered}</p>`)
				}
			}
			continue
		}

		if (/^<(?:img|a)\b/i.test(trimmed) && /<img\b/i.test(trimmed)) {
			const rendered = renderSafeHtmlFragment(trimmed, options)
			if (rendered) blocks.push(`<figure class="docs-figure">${rendered}</figure>`)
			i++
			continue
		}

		if (/^<\/?(?:p|div|table|thead|tbody|tr|td|th|details|summary|br|hr)\b/i.test(trimmed)) {
			i++
			continue
		}

		// Paragraph
		const paraLines = []
		while (i < lines.length) {
			const curr = lines[i]
			const currTrim = curr.trim()
			if (!currTrim) break
			if (/^(?:#{1,4}\s|`{3,}|~{3,}|>|[-*+]\s|\d+\.\s|(?:[-*_]\s*){3,}$)/.test(currTrim)) break
			if (curr.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) break
			paraLines.push(currTrim)
			i++
		}
		blocks.push(`<p>${inline(paraLines.join(' '))}</p>`)
	}

	return {
		html: blocks.join('\n'),
		toc,
	}
}
