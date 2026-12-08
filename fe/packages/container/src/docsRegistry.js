import architectureDiagramUrl from '../../../../docs/Dimina-Architecture-Diagram.svg?url'

const GITHUB_BLOB_BASE = 'https://github.com/didi/dimina/blob/HEAD/'
const GITHUB_RAW_BASE = 'https://raw.githubusercontent.com/didi/dimina/HEAD/'

const LOCAL_ASSETS = new Map([
	['docs/Dimina-Architecture-Diagram.svg', architectureDiagramUrl],
])

export const DOC_GROUPS = [
	{
		id: 'start',
		label: '快速开始',
		items: [
			{ slug: 'overview', title: '文档总览', repoPath: 'docs/README.md', load: () => import('../../../../docs/README.md?raw') },
			{ slug: 'integration', title: '小程序接入指南', repoPath: 'docs/MiniProgram-Integration.md', load: () => import('../../../../docs/MiniProgram-Integration.md?raw') },
			{ slug: 'api-reference', title: '能力参考', repoPath: 'docs/API-Reference.md', load: () => import('../../../../docs/API-Reference.md?raw') },
			{ slug: 'troubleshooting', title: '接入与排查', repoPath: 'docs/Integration-Troubleshooting.md', load: () => import('../../../../docs/Integration-Troubleshooting.md?raw') },
		],
	},
	{
		id: 'platforms',
		label: '五端接入',
		items: [
			{ slug: 'web-sdk', title: 'Web 容器 SDK', repoPath: 'fe/packages/container-sdk/README.md', load: () => import('../../container-sdk/README.md?raw') },
			{ slug: 'android', title: 'Android SDK', repoPath: 'android/README.md', load: () => import('../../../../android/README.md?raw') },
			{ slug: 'ios', title: 'iOS SDK', repoPath: 'iOS/README.md', load: () => import('../../../../iOS/README.md?raw') },
			{ slug: 'harmony', title: 'Harmony SDK', repoPath: 'harmony/dimina/README.md', load: () => import('../../../../harmony/dimina/README.md?raw') },
			{ slug: 'desktop', title: 'Desktop 独立窗口 SDK', repoPath: 'desktop/sdk/README.md', load: () => import('../../../../desktop/sdk/README.md?raw') },
			{ slug: 'desktop-integration', title: '桌面客户端接入', repoPath: 'docs/Desktop-Integration.md', load: () => import('../../../../docs/Desktop-Integration.md?raw') },
			{ slug: 'flutter', title: 'Flutter 宿主接入', repoPath: 'docs/Flutter-Integration.md', load: () => import('../../../../docs/Flutter-Integration.md?raw') },
		],
	},
	{
		id: 'architecture',
		label: '架构与机制',
		items: [
			{ slug: 'architecture', title: '架构总览', repoPath: 'docs/Architecture-Diagram.md', load: () => import('../../../../docs/Architecture-Diagram.md?raw') },
			{ slug: 'architecture-details', title: '实现细节', repoPath: 'docs/Architecture-Details.md', load: () => import('../../../../docs/Architecture-Details.md?raw') },
			{ slug: 'lifecycle', title: '生命周期', repoPath: 'docs/Architecture-Lifecycle.md', load: () => import('../../../../docs/Architecture-Lifecycle.md?raw') },
			{ slug: 'runtime-behavior', title: '运行时行为参考', repoPath: 'docs/Runtime-Behavior-Review.md', load: () => import('../../../../docs/Runtime-Behavior-Review.md?raw') },
			{ slug: 'multi-mini-program', title: '多小程序运行', repoPath: 'docs/Multi-Mini-Program.md', load: () => import('../../../../docs/Multi-Mini-Program.md?raw') },
			{ slug: 'update', title: '小程序包更新', repoPath: 'docs/MiniProgram-Update.md', load: () => import('../../../../docs/MiniProgram-Update.md?raw') },
			{ slug: 'ai-web', title: 'Web AI 小程序生成', repoPath: 'docs/AI-MiniProgram-Web.md', load: () => import('../../../../docs/AI-MiniProgram-Web.md?raw') },
		],
	},
	{
		id: 'capabilities',
		label: '专题能力',
		items: [
			{ slug: 'canvas', title: 'Canvas 运行架构', repoPath: 'docs/canvas-architecture.md', load: () => import('../../../../docs/canvas-architecture.md?raw') },
			{ slug: 'map', title: '地图接入', repoPath: 'docs/Map-Integration.md', load: () => import('../../../../docs/Map-Integration.md?raw') },
			{ slug: 'websocket', title: 'WebSocket 能力', repoPath: 'docs/websocket-architecture.md', load: () => import('../../../../docs/websocket-architecture.md?raw') },
			{ slug: 'touch', title: '触摸事件与手势', repoPath: 'docs/touch-event-architecture.md', load: () => import('../../../../docs/touch-event-architecture.md?raw') },
			{ slug: 'web-view', title: 'web-view 局部嵌入', repoPath: 'docs/Web-View.md', load: () => import('../../../../docs/Web-View.md?raw') },
			{ slug: 'file-system', title: 'FileSystemManager', repoPath: 'docs/FileSystemManager.md', load: () => import('../../../../docs/FileSystemManager.md?raw') },
			{ slug: 'wasm', title: 'WXWebAssembly', repoPath: 'docs/WXWebAssembly.md', load: () => import('../../../../docs/WXWebAssembly.md?raw') },
			{ slug: 'video-decoder', title: 'VideoDecoder', repoPath: 'docs/VideoDecoder.md', load: () => import('../../../../docs/VideoDecoder.md?raw') },
			{ slug: 'mini-game', title: '微信小游戏运行', repoPath: 'docs/Mini-Game.md', load: () => import('../../../../docs/Mini-Game.md?raw') },
		],
	},
	{
		id: 'releases',
		label: '发布记录',
		items: [
			{ slug: 'changelog', title: '更新日志', repoPath: 'CHANGELOG.md', load: () => import('../../../../CHANGELOG.md?raw') },
		],
	},
]

export const ALL_DOCS = DOC_GROUPS.flatMap(group =>
	group.items.map(item => ({ ...item, groupId: group.id, groupLabel: group.label })),
)

const DOC_BY_SLUG = new Map(ALL_DOCS.map(doc => [doc.slug, doc]))
const DOC_BY_PATH = new Map(ALL_DOCS.map(doc => [doc.repoPath.toLowerCase(), doc]))

export function getDocBySlug(slug) {
	return DOC_BY_SLUG.get(slug) || DOC_BY_SLUG.get('overview')
}

export function getDocNeighbors(slug) {
	const index = ALL_DOCS.findIndex(doc => doc.slug === slug)
	if (index < 0) return { prev: null, next: null }
	return {
		prev: index > 0 ? ALL_DOCS[index - 1] : null,
		next: index < ALL_DOCS.length - 1 ? ALL_DOCS[index + 1] : null,
	}
}

export function getGithubSourceUrl(repoPath) {
	return `${GITHUB_BLOB_BASE}${repoPath}`
}

export function normalizeRepoPath(baseRepoPath, relativeHref) {
	const baseSegments = baseRepoPath.split('/').slice(0, -1)
	const parts = relativeHref.split('/')
	const resolved = [...baseSegments]
	for (const part of parts) {
		if (!part || part === '.') continue
		if (part === '..') resolved.pop()
		else resolved.push(part)
	}
	return resolved.join('/')
}

export function resolveDocHref(href, currentRepoPath) {
	if (!href) return { type: 'hash', url: '#' }
	if (href.startsWith('#')) return { type: 'hash', url: href }
	if (/^(?:https?:|mailto:)/i.test(href)) return { type: 'external', url: href }

	const [rawPath, rawHash] = href.split('#')
	const hash = rawHash ? `#${rawHash}` : ''
	const repoPath = normalizeRepoPath(currentRepoPath, rawPath)
	const targetDoc = DOC_BY_PATH.get(repoPath.toLowerCase())
	if (targetDoc) {
		return {
			type: 'doc',
			slug: targetDoc.slug,
			hash,
			url: `./docs.html?doc=${encodeURIComponent(targetDoc.slug)}${hash}`,
		}
	}

	return {
		type: 'external',
		url: `${GITHUB_BLOB_BASE}${repoPath}${hash}`,
	}
}

export function resolveDocImage(src, currentRepoPath) {
	if (!src) return ''
	if (/^(?:https?:|data:)/i.test(src)) return src
	const repoPath = normalizeRepoPath(currentRepoPath, src)
	if (LOCAL_ASSETS.has(repoPath)) return LOCAL_ASSETS.get(repoPath)
	return `${GITHUB_RAW_BASE}${repoPath}`
}
