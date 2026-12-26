import '../tokens.css'
import './styles/docs.scss'
import diminaLogo from '@/assets/dimina-logo.png'
import { bindThemeToggle, getCurrentTheme } from './theme.js'
import {
	DOC_GROUPS,
	getDocBySlug,
	getDocNeighbors,
	getGithubSourceUrl,
	resolveDocHref,
	resolveDocImage,
} from './docsRegistry.js'
import { escapeHtml, renderMarkdown } from './markdownRenderer.js'

const MERMAID_THEMES = {
	light: {
		primaryColor: '#eef5fd',
		primaryTextColor: '#0a0e12',
		primaryBorderColor: '#0069c2',
		lineColor: '#5f6469',
		secondaryColor: '#f4f5f6',
		tertiaryColor: '#ffffff',
		background: '#f4f5f6',
		mainBkg: '#ffffff',
		secondBkg: '#f4f5f6',
		clusterBkg: '#f8fafc',
		clusterBorder: '#cbd5e1',
		actorBkg: '#ffffff',
		actorBorder: '#0069c2',
		actorTextColor: '#0a0e12',
		signalColor: '#44484d',
		signalTextColor: '#0a0e12',
		noteBkgColor: '#eef5fd',
		noteTextColor: '#0a0e12',
		noteBorderColor: '#93c5fd',
		labelBoxBkgColor: '#ffffff',
		labelBoxBorderColor: '#dcdee0',
		labelTextColor: '#0a0e12',
		edgeLabelBackground: '#ffffff',
		fontFamily: '"Geist", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
	},
	dark: {
		primaryColor: '#162331',
		primaryTextColor: '#eceff2',
		primaryBorderColor: '#40a4f9',
		lineColor: '#82878c',
		secondaryColor: '#13161b',
		tertiaryColor: '#0d1013',
		background: '#0d1013',
		mainBkg: '#13161b',
		secondBkg: '#1c2025',
		clusterBkg: '#13161b',
		clusterBorder: '#3c4046',
		actorBkg: '#13161b',
		actorBorder: '#40a4f9',
		actorTextColor: '#eceff2',
		signalColor: '#adb1b6',
		signalTextColor: '#eceff2',
		noteBkgColor: '#162331',
		noteTextColor: '#eceff2',
		noteBorderColor: '#40a4f9',
		labelBoxBkgColor: '#13161b',
		labelBoxBorderColor: '#3c4046',
		labelTextColor: '#eceff2',
		edgeLabelBackground: '#13161b',
		fontFamily: '"Geist", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
	},
}

let mermaidLoader = null
let mermaidRenderSeq = 0

async function loadMermaid() {
	const [{ createMermaid }, { htmlLabels }] = await Promise.all([
		import('mermaid'),
		import('@mermaid-js/plugin-html-labels'),
	])
	const mermaid = createMermaid()
	await mermaid.registerPlugins([htmlLabels])
	mermaid.initialize({
		startOnLoad: false,
		securityLevel: 'strict',
		theme: 'base',
		html: { labels: true },
		flowchart: { useMaxWidth: true },
		sequence: { useMaxWidth: true },
	})
	return mermaid
}

async function renderMermaidDiagrams(container, isStale) {
	const figures = [...container.querySelectorAll('.docs-mermaid[data-mermaid-source]')]
	if (!figures.length) return

	let mermaid
	try {
		mermaidLoader ??= loadMermaid()
		mermaid = await mermaidLoader
	}
	catch (error) {
		mermaidLoader = null
		if (isStale()) return
		console.error('[docs] mermaid load failed:', error)
		for (const figure of figures) figure.dataset.state = 'error'
		return
	}
	if (isStale()) return

	const config = { themeVariables: MERMAID_THEMES[getCurrentTheme()] }
	for (const figure of figures) {
		if (isStale()) return
		const source = figure.dataset.mermaidSource
		const canvas = figure.querySelector('.docs-mermaid__canvas')
		if (!source || !canvas) continue
		try {
			const id = `dimina-mermaid-${++mermaidRenderSeq}`
			const { svg, bindFunctions } = await mermaid.render(id, source, { config })
			if (isStale()) return
			canvas.innerHTML = svg
			bindFunctions?.(canvas)
			figure.dataset.state = 'rendered'
		}
		catch (error) {
			if (isStale()) return
			console.error('[docs] mermaid render failed:', error)
			figure.dataset.state = 'error'
		}
	}
}

function readCurrentSlug() {
	const params = new URLSearchParams(window.location.search)
	return params.get('doc') || 'overview'
}

function renderSidebarNav(groups, activeSlug, query = '') {
	const normalized = query.trim().toLowerCase()
	const sections = []
	for (const group of groups) {
		const matched = normalized
			? group.items.filter(item =>
				item.title.toLowerCase().includes(normalized) ||
				item.slug.toLowerCase().includes(normalized) ||
				item.repoPath.toLowerCase().includes(normalized),
			)
			: group.items
		if (!matched.length) continue
		const links = matched.map(item => {
			const current = item.slug === activeSlug ? ' aria-current="page"' : ''
			return `<li><a class="docs-nav__link" href="./docs.html?doc=${encodeURIComponent(item.slug)}" data-doc-slug="${escapeHtml(item.slug)}"${current}>${escapeHtml(item.title)}</a></li>`
		}).join('')
		sections.push(`<div class="docs-nav__group"><p class="docs-nav__heading">${escapeHtml(group.label)}</p><ul>${links}</ul></div>`)
	}
	return sections.length
		? sections.join('')
		: '<p class="docs-nav__empty">没有找到匹配的文档。</p>'
}

function renderToc(toc) {
	if (!toc.length) return ''
	const items = toc
		.map(entry => `<li class="docs-toc__item docs-toc__item--l${entry.level}"><a href="#${escapeHtml(entry.id)}">${escapeHtml(entry.text)}</a></li>`)
		.join('')
	return `<p class="docs-toc__title">本页目录</p><ul>${items}</ul>`
}

function renderPager(slug) {
	const { prev, next } = getDocNeighbors(slug)
	if (!prev && !next) return ''
	const prevHtml = prev
		? `<a class="docs-pager__card" href="./docs.html?doc=${encodeURIComponent(prev.slug)}" data-doc-slug="${escapeHtml(prev.slug)}"><span class="docs-pager__label">← 上一篇</span><span class="docs-pager__title">${escapeHtml(prev.title)}</span></a>`
		: '<span></span>'
	const nextHtml = next
		? `<a class="docs-pager__card docs-pager__card--next" href="./docs.html?doc=${encodeURIComponent(next.slug)}" data-doc-slug="${escapeHtml(next.slug)}"><span class="docs-pager__label">下一篇 →</span><span class="docs-pager__title">${escapeHtml(next.title)}</span></a>`
		: '<span></span>'
	return `<nav class="docs-pager" aria-label="上下篇文档">${prevHtml}${nextHtml}</nav>`
}

function initDocsPage() {
	const root = document.querySelector('#docs-root')
	if (!root) return

	root.innerHTML = `
		<div class="docs-shell">
			<header class="docs-header">
				<a class="docs-brand" href="./" aria-label="返回星河小程序首页">
					<span class="docs-brand__mark" aria-hidden="true">
						<img class="docs-brand__logo" src="${diminaLogo}" width="112" height="112" alt="">
					</span>
					<span class="docs-brand__wordmark">
						<strong>星河</strong><span>Dimina</span>
					</span>
				</a>

				<nav class="docs-pill" aria-label="站点导航">
					<a class="docs-pill__item" href="./">组件演示</a>
					<a class="docs-pill__item" href="./?workspace=generator">AI 创建</a>
					<a class="docs-pill__item" href="./docs.html" aria-current="page">文档</a>
				</nav>

				<div class="docs-header__end">
					<button type="button" class="docs-theme" data-theme-toggle aria-label="切换为深色模式" aria-pressed="false" title="切换为深色模式">
						<svg class="docs-theme__icon docs-theme__icon--moon" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
							<path d="M16.5 11.8A6.8 6.8 0 0 1 8.2 3.5a6.8 6.8 0 1 0 8.3 8.3Z" />
						</svg>
						<svg class="docs-theme__icon docs-theme__icon--sun" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
							<circle cx="10" cy="10" r="3.4" />
							<path d="M10 2.5v1.6M10 15.9v1.6M4.7 4.7l1.1 1.1M14.2 14.2l1.1 1.1M2.5 10h1.6M15.9 10h1.6M4.7 15.3l1.1-1.1M14.2 5.8l1.1-1.1" />
						</svg>
					</button>
					<a class="docs-ext" href="https://github.com/didi/dimina" target="_blank" rel="noreferrer">GitHub ↗</a>
				</div>
			</header>

			<div class="docs-body">
				<aside class="docs-sidebar" aria-label="文档目录">
					<label class="docs-search">
						<span class="sr-only">搜索文档</span>
						<input id="docs-filter" type="search" placeholder="筛选文档… (/)" autocomplete="off" spellcheck="false">
					</label>
					<nav id="docs-sidebar-nav" class="docs-nav"></nav>
				</aside>

				<details id="docs-mobile-drawer" class="docs-mobile-nav">
					<summary>
						<span class="docs-mobile-nav__label">文档目录</span>
						<span class="docs-mobile-nav__meta">
							<span id="docs-mobile-current" class="docs-mobile-nav__current"></span>
							<svg class="docs-mobile-nav__caret" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
								<path d="M4 6l4 4 4-4" />
							</svg>
						</span>
					</summary>
					<div class="docs-mobile-nav__body">
						<nav id="docs-mobile-nav-list" class="docs-nav"></nav>
					</div>
				</details>

				<main class="docs-main">
					<div class="docs-meta">
						<span id="docs-breadcrumb" class="docs-meta__crumb"></span>
						<a id="docs-source-link" class="docs-meta__source" target="_blank" rel="noreferrer">GitHub 源文件 ↗</a>
					</div>
					<article id="docs-article" class="docs-article" aria-live="polite"></article>
					<div id="docs-pager-slot"></div>
				</main>

				<aside id="docs-toc" class="docs-toc" aria-label="本页目录"></aside>
			</div>
		</div>
	`

	const sidebarNav = root.querySelector('#docs-sidebar-nav')
	const mobileNav = root.querySelector('#docs-mobile-nav-list')
	const mobileDrawer = root.querySelector('#docs-mobile-drawer')
	const mobileCurrent = root.querySelector('#docs-mobile-current')
	const filterInput = root.querySelector('#docs-filter')
	const breadcrumb = root.querySelector('#docs-breadcrumb')
	const sourceLink = root.querySelector('#docs-source-link')
	const article = root.querySelector('#docs-article')
	const pagerSlot = root.querySelector('#docs-pager-slot')
	const tocEl = root.querySelector('#docs-toc')

	let activeSlug = readCurrentSlug()
	let loadRevision = 0
	let tocHeadings = []
	let tocLinks = []
	let tocRaf = 0

	const setActiveTocId = (id) => {
		for (const link of tocLinks) {
			if (link.getAttribute('href') === `#${id}`) {
				link.setAttribute('aria-current', 'location')
			}
			else {
				link.removeAttribute('aria-current')
			}
		}
	}

	const syncActiveToc = () => {
		tocRaf = 0
		if (!tocHeadings.length || !tocLinks.length) return
		const threshold = 136
		let current = tocHeadings[0]
		for (const heading of tocHeadings) {
			if (heading.getBoundingClientRect().top <= threshold) {
				current = heading
			}
			else {
				break
			}
		}
		if (current?.id) setActiveTocId(current.id)
	}

	const scheduleTocSync = () => {
		if (tocRaf) return
		tocRaf = window.requestAnimationFrame(syncActiveToc)
	}

	const updateNavs = ({ scrollActive = false } = {}) => {
		const query = filterInput.value
		sidebarNav.innerHTML = renderSidebarNav(DOC_GROUPS, activeSlug, query)
		mobileNav.innerHTML = renderSidebarNav(DOC_GROUPS, activeSlug, '')
		if (scrollActive) {
			sidebarNav.querySelector('.docs-nav__link[aria-current="page"]')?.scrollIntoView({ block: 'nearest' })
		}
	}

	let diagramRevision = 0
	const renderDiagrams = () => {
		const rev = ++diagramRevision
		const docRev = loadRevision
		void renderMermaidDiagrams(article, () => rev !== diagramRevision || docRev !== loadRevision)
	}

	async function openDoc(slug, { pushState = false, hash = '' } = {}) {
		const doc = getDocBySlug(slug)
		const rev = ++loadRevision
		activeSlug = doc.slug

		if (pushState) {
			const nextUrl = `./docs.html?doc=${encodeURIComponent(doc.slug)}${hash}`
			window.history.pushState({ doc: doc.slug }, '', nextUrl)
		}

		updateNavs({ scrollActive: true })
		mobileDrawer.open = false
		mobileCurrent.textContent = doc.title
		breadcrumb.textContent = `${doc.groupLabel} · ${doc.title}`
		sourceLink.href = getGithubSourceUrl(doc.repoPath)
		document.title = `${doc.title} · 星河小程序 Dimina`
		article.innerHTML = '<p class="docs-loading">正在加载文档…</p>'
		tocEl.innerHTML = ''
		tocHeadings = []
		tocLinks = []
		pagerSlot.innerHTML = ''

		try {
			const mod = await doc.load()
			if (rev !== loadRevision) return
			const markdown = typeof mod === 'string' ? mod : mod.default
			const { html, toc } = renderMarkdown(markdown, {
				currentRepoPath: doc.repoPath,
				resolveHref: resolveDocHref,
				resolveImage: resolveDocImage,
			})
			article.innerHTML = html
			tocEl.innerHTML = renderToc(toc)
			tocEl.hidden = toc.length === 0
			tocHeadings = [...article.querySelectorAll('h2[id], h3[id]')]
			tocLinks = [...tocEl.querySelectorAll('a[href^="#"]')]
			pagerSlot.innerHTML = renderPager(doc.slug)

			renderDiagrams()

			if (hash) {
				let targetId = hash.slice(1)
				try {
					targetId = decodeURIComponent(targetId)
				}
				catch {
					// Keep raw fragment id when percent-decoding fails.
				}
				const target = document.getElementById(targetId)
				if (target) {
					target.scrollIntoView({ block: 'start' })
					syncActiveToc()
					return
				}
			}
			window.scrollTo({ top: 0 })
			syncActiveToc()
		}
		catch (error) {
			if (rev !== loadRevision) return
			article.innerHTML = `<p class="docs-error">文档加载失败：${escapeHtml(error.message)}。请刷新重试，或直接查看 GitHub 源文件。</p>`
		}
	}

	filterInput.addEventListener('input', () => updateNavs())

	window.addEventListener('keydown', (event) => {
		if (event.key === '/' && !event.metaKey && !event.ctrlKey && !event.altKey) {
			const active = document.activeElement
			const isEditable = active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)
			if (!isEditable && filterInput.offsetParent !== null) {
				event.preventDefault()
				window.requestAnimationFrame(() => {
					filterInput.focus()
					filterInput.select()
				})
			}
		}
		else if (event.key === 'Escape' && document.activeElement === filterInput) {
			if (filterInput.value) {
				filterInput.value = ''
				updateNavs()
			}
			filterInput.blur()
		}
	})

	window.addEventListener('scroll', scheduleTocSync, { passive: true })

	root.addEventListener('click', event => {
		const copyBtn = event.target.closest('.docs-code__copy')
		if (copyBtn) {
			const code = copyBtn.closest('.docs-code')?.querySelector('pre code')?.textContent || ''
			navigator.clipboard?.writeText(code).then(() => {
				copyBtn.textContent = '已复制'
				copyBtn.dataset.state = 'copied'
				window.setTimeout(() => {
					copyBtn.textContent = '复制'
					delete copyBtn.dataset.state
				}, 2000)
			}).catch(() => {})
			return
		}

		const docLink = event.target.closest('a[data-doc-slug]')
		if (!docLink || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
		event.preventDefault()
		void openDoc(docLink.dataset.docSlug, { pushState: true, hash: docLink.dataset.docHash || '' })
	})

	window.addEventListener('popstate', () => {
		void openDoc(readCurrentSlug(), { pushState: false, hash: window.location.hash })
	})

	bindThemeToggle(root)

	for (const scroller of root.querySelectorAll('.docs-sidebar, .docs-toc')) {
		let hideTimer = null
		scroller.addEventListener('scroll', () => {
			scroller.classList.add('is-scrolling')
			if (hideTimer) window.clearTimeout(hideTimer)
			hideTimer = window.setTimeout(() => {
				scroller.classList.remove('is-scrolling')
				hideTimer = null
			}, 750)
		}, { passive: true })
	}

	const themeObserver = new MutationObserver(renderDiagrams)
	themeObserver.observe(document.documentElement, {
		attributes: true,
		attributeFilter: ['data-theme'],
	})

	void openDoc(activeSlug, { pushState: false, hash: window.location.hash })
}

initDocsPage()
