import heroSvgUrl from '../../../../assets/hero.svg?url'
import heroEnSvgUrl from '../../../../assets/hero-en.svg?url'
import runtimeSvgUrl from '../../../../assets/runtime.svg?url'
import runtimeEnSvgUrl from '../../../../assets/runtime-en.svg?url'
import architectureDiagramUrl from '../../../../docs/Dimina-Architecture-Diagram.svg?url'
import sourceToPlatformsSvgUrl from '../../../../docs/diagrams/source-to-five-platforms.svg?url'
import containerInternalsSvgUrl from '../../../../docs/diagrams/container-internals.svg?url'
import interactionDataFlowSvgUrl from '../../../../docs/diagrams/interaction-data-flow.svg?url'
import compilerPipelineSvgUrl from '../../../../docs/diagrams/compiler-pipeline.svg?url'
import pageLaunchLifecycleSvgUrl from '../../../../docs/diagrams/page-launch-lifecycle.svg?url'
import pageStateMachineSvgUrl from '../../../../docs/diagrams/page-state-machine.svg?url'
import websocketArchitectureSvgUrl from '../../../../docs/diagrams/websocket-architecture.svg?url'
import touchEventArchitectureSvgUrl from '../../../../docs/diagrams/touch-event-architecture.svg?url'
import androidScreenshotUrl from '../../../../static/android.jpg?url'
import iosScreenshotUrl from '../../../../static/ios.jpg?url'
import harmonyScreenshotUrl from '../../../../static/harmony.jpg?url'
import wechatQrUrl from '../../../../static/wechat.jpg?url'
import donateQrUrl from '../../../../static/donate.png?url'

export const DOCS_SITE_ORIGIN = 'https://didi.github.io'
export const DOCS_SITE_PATH = '/dimina/docs.html'
export const DOCS_SITE_BASE = `${DOCS_SITE_ORIGIN}${DOCS_SITE_PATH}`

const GITHUB_BLOB_BASE = 'https://github.com/didi/dimina/blob/HEAD/'
const GITHUB_RAW_BASE = 'https://raw.githubusercontent.com/didi/dimina/HEAD/'
const GITHUB_BLOB_RE = /^https:\/\/github\.com\/didi\/dimina\/blob\/(?:HEAD|main)\/([^#?]+)(#.*)?$/i

const LOCAL_ASSETS = new Map([
	['assets/hero.svg', heroSvgUrl],
	['assets/hero-en.svg', heroEnSvgUrl],
	['assets/runtime.svg', runtimeSvgUrl],
	['assets/runtime-en.svg', runtimeEnSvgUrl],
	['docs/Dimina-Architecture-Diagram.svg', architectureDiagramUrl],
	['docs/diagrams/source-to-five-platforms.svg', sourceToPlatformsSvgUrl],
	['docs/diagrams/container-internals.svg', containerInternalsSvgUrl],
	['docs/diagrams/interaction-data-flow.svg', interactionDataFlowSvgUrl],
	['docs/diagrams/compiler-pipeline.svg', compilerPipelineSvgUrl],
	['docs/diagrams/page-launch-lifecycle.svg', pageLaunchLifecycleSvgUrl],
	['docs/diagrams/page-state-machine.svg', pageStateMachineSvgUrl],
	['docs/diagrams/websocket-architecture.svg', websocketArchitectureSvgUrl],
	['docs/diagrams/touch-event-architecture.svg', touchEventArchitectureSvgUrl],
	['static/android.jpg', androidScreenshotUrl],
	['static/ios.jpg', iosScreenshotUrl],
	['static/harmony.jpg', harmonyScreenshotUrl],
	['static/wechat.jpg', wechatQrUrl],
	['static/donate.png', donateQrUrl],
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
			{ slug: 'desktop-host', title: '桌面容器说明', repoPath: 'desktop/README.md', load: () => import('../../../../desktop/README.md?raw') },
			{ slug: 'desktop-native-apis', title: '桌面原生 API 接入', repoPath: 'desktop/sdk/Native-APIs.md', load: () => import('../../../../desktop/sdk/Native-APIs.md?raw') },
			{ slug: 'desktop-tauri', title: 'Tauri 插件接入', repoPath: 'desktop/sdk/tauri/README.md', load: () => import('../../../../desktop/sdk/tauri/README.md?raw') },
			{ slug: 'flutter', title: 'Flutter 宿主接入', repoPath: 'docs/Flutter-Integration.md', load: () => import('../../../../docs/Flutter-Integration.md?raw') },
			{ slug: 'flutter-example', title: 'Flutter 示例工程', repoPath: 'examples/flutter/README.md', load: () => import('../../../../examples/flutter/README.md?raw') },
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
			{ slug: 'miniprogram-retention', title: '小程序保活机制', repoPath: 'docs/MiniProgram-Retention.md', load: () => import('../../../../docs/MiniProgram-Retention.md?raw') },
			{ slug: 'update', title: '小程序包更新', repoPath: 'docs/MiniProgram-Update.md', load: () => import('../../../../docs/MiniProgram-Update.md?raw') },
			{ slug: 'host-package-management', title: '宿主包管理', repoPath: 'docs/Host-Package-Management.md', load: () => import('../../../../docs/Host-Package-Management.md?raw') },
			{ slug: 'slot-event-ownership', title: 'Slot 事件归属', repoPath: 'docs/Slot-Event-Ownership.md', load: () => import('../../../../docs/Slot-Event-Ownership.md?raw') },
			{ slug: 'ai-web', title: 'Web AI 小程序生成', repoPath: 'docs/AI-MiniProgram-Web.md', load: () => import('../../../../docs/AI-MiniProgram-Web.md?raw') },
		],
	},
	{
		id: 'capabilities',
		label: '专题能力',
		items: [
			{ slug: 'canvas', title: 'Canvas 运行架构', repoPath: 'docs/canvas-architecture.md', load: () => import('../../../../docs/canvas-architecture.md?raw') },
			{ slug: 'map', title: '地图接入', repoPath: 'docs/Map-Integration.md', load: () => import('../../../../docs/Map-Integration.md?raw') },
			{ slug: 'ios-map-amap', title: 'iOS 高德地图扩展', repoPath: 'iOS/MapAMap/README.md', load: () => import('../../../../iOS/MapAMap/README.md?raw') },
			{ slug: 'websocket', title: 'WebSocket 能力', repoPath: 'docs/websocket-architecture.md', load: () => import('../../../../docs/websocket-architecture.md?raw') },
			{ slug: 'touch', title: '触摸事件与手势', repoPath: 'docs/touch-event-architecture.md', load: () => import('../../../../docs/touch-event-architecture.md?raw') },
			{ slug: 'web-view', title: 'web-view 局部嵌入', repoPath: 'docs/Web-View.md', load: () => import('../../../../docs/Web-View.md?raw') },
			{ slug: 'native-component-backend', title: '原生组件承载后端', repoPath: 'docs/Native-Component-Backend.md', load: () => import('../../../../docs/Native-Component-Backend.md?raw') },
			{ slug: 'host-fonts', title: '宿主字体配置', repoPath: 'docs/Host-Fonts.md', load: () => import('../../../../docs/Host-Fonts.md?raw') },
			{ slug: 'host-images', title: '宿主图片加载', repoPath: 'docs/Host-Images.md', load: () => import('../../../../docs/Host-Images.md?raw') },
			{ slug: 'file-system', title: 'FileSystemManager', repoPath: 'docs/FileSystemManager.md', load: () => import('../../../../docs/FileSystemManager.md?raw') },
			{ slug: 'wasm', title: 'WXWebAssembly', repoPath: 'docs/WXWebAssembly.md', load: () => import('../../../../docs/WXWebAssembly.md?raw') },
			{ slug: 'video-decoder', title: 'VideoDecoder', repoPath: 'docs/VideoDecoder.md', load: () => import('../../../../docs/VideoDecoder.md?raw') },
			{ slug: 'mini-game', title: '微信小游戏运行', repoPath: 'docs/Mini-Game.md', load: () => import('../../../../docs/Mini-Game.md?raw') },
			{ slug: 'js-debugging', title: 'Harmony JS 断点调试', repoPath: 'docs/JavaScript-Debugging.md', load: () => import('../../../../docs/JavaScript-Debugging.md?raw') },
		],
	},
	{
		id: 'engineering',
		label: '工程与工具',
		items: [
			{ slug: 'fe-workspace', title: '前端工程说明', repoPath: 'fe/README.md', load: () => import('../../../README.md?raw') },
			{ slug: 'compiler', title: 'DMCC 编译器', repoPath: 'fe/packages/compiler/README.md', load: () => import('../../compiler/README.md?raw') },
			{ slug: 'compiler-ts-styles', title: 'TypeScript 与样式预处理', repoPath: 'fe/packages/compiler/docs/typescript-less-scss-support.md', load: () => import('../../compiler/docs/typescript-less-scss-support.md?raw') },
			{ slug: 'compiler-npm', title: '编译器 npm 依赖', repoPath: 'fe/packages/compiler/docs/npm-support.md', load: () => import('../../compiler/docs/npm-support.md?raw') },
			{ slug: 'benchmark', title: '性能基准测试', repoPath: 'fe/packages/benchmark/README.md', load: () => import('../../benchmark/README.md?raw') },
			{ slug: 'shared-assets', title: '共享资源说明', repoPath: 'shared/README.md', load: () => import('../../../../shared/README.md?raw') },
			{ slug: 'native-wasm', title: 'Native Wasm 引擎', repoPath: 'native/wasm/README.md', load: () => import('../../../../native/wasm/README.md?raw') },
			{ slug: 'desktop-releasing', title: '桌面 SDK 发布', repoPath: 'docs/Desktop-Releasing.md', load: () => import('../../../../docs/Desktop-Releasing.md?raw') },
		],
	},
	{
		id: 'releases',
		label: '发布与贡献',
		items: [
			{ slug: 'changelog', title: '更新日志', repoPath: 'CHANGELOG.md', load: () => import('../../../../CHANGELOG.md?raw') },
			{ slug: 'contributing', title: '贡献指南', repoPath: 'CONTRIBUTING.md', load: () => import('../../../../CONTRIBUTING.md?raw') },
		],
	},
]

const EXTRA_DOCS = [
	{ slug: 'readme', title: '项目首页', groupId: 'start', groupLabel: '项目说明', repoPath: 'README.md', load: () => import('../../../../README.md?raw') },
	{ slug: 'readme-en', title: 'Project Overview', groupId: 'start', groupLabel: 'Project', repoPath: 'README_EN.md', load: () => import('../../../../README_EN.md?raw') },
	{ slug: 'contributing-en', title: 'Contributing Guide', groupId: 'releases', groupLabel: '发布与贡献', repoPath: 'CONTRIBUTING_EN.md', load: () => import('../../../../CONTRIBUTING_EN.md?raw') },
]

export const ALL_DOCS = DOC_GROUPS.flatMap(group =>
	group.items.map(item => ({ ...item, groupId: group.id, groupLabel: group.label })),
)

const ROUTABLE_DOCS = [...ALL_DOCS, ...EXTRA_DOCS]
const DOC_BY_SLUG = new Map(ROUTABLE_DOCS.map(doc => [doc.slug, doc]))
const DOC_BY_PATH = new Map(ROUTABLE_DOCS.map(doc => [doc.repoPath.toLowerCase(), doc]))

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

function buildDocLinkResult(targetDoc, hash = '') {
	return {
		type: 'doc',
		slug: targetDoc.slug,
		title: targetDoc.title,
		hash,
		url: `./docs.html?doc=${encodeURIComponent(targetDoc.slug)}${hash}`,
	}
}

function resolveDocsSiteUrl(href) {
	try {
		const parsed = new URL(href, `${DOCS_SITE_ORIGIN}/dimina/`)
		const isDocsPage = parsed.origin === DOCS_SITE_ORIGIN
			&& (parsed.pathname === DOCS_SITE_PATH || parsed.pathname === '/docs.html')
		if (!isDocsPage) return null
		const slug = parsed.searchParams.get('doc') || 'overview'
		const targetDoc = DOC_BY_SLUG.get(slug)
		if (!targetDoc) return null
		return buildDocLinkResult(targetDoc, parsed.hash || '')
	}
	catch {
		return null
	}
}

export function resolveDocHref(href, currentRepoPath) {
	if (!href) return { type: 'hash', url: '#' }
	if (href.startsWith('#')) return { type: 'hash', url: href }

	const docsSiteMatch = resolveDocsSiteUrl(href)
	if (docsSiteMatch) return docsSiteMatch

	const githubBlobMatch = href.match(GITHUB_BLOB_RE)
	if (githubBlobMatch) {
		const targetDoc = DOC_BY_PATH.get(githubBlobMatch[1].toLowerCase())
		if (targetDoc) return buildDocLinkResult(targetDoc, githubBlobMatch[2] || '')
	}

	if (/^(?:https?:|mailto:)/i.test(href)) return { type: 'external', url: href }

	const [rawPath, rawHash] = href.split('#')
	const hash = rawHash ? `#${rawHash}` : ''
	const repoPath = normalizeRepoPath(currentRepoPath, rawPath)
	const targetDoc = DOC_BY_PATH.get(repoPath.toLowerCase())
	if (targetDoc) return buildDocLinkResult(targetDoc, hash)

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
