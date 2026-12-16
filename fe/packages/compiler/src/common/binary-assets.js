import fs from 'node:fs'
import path from 'node:path'
import { copyImageAsset, isCollectableImageAsset } from './utils.js'

export function isBinaryRuntimeAsset(filename) {
	return /\.(?:wasm(?:\.br)?|pag|mp4)$/i.test(filename)
}

function matchesPackRule(relative, rule) {
	if (typeof rule?.value !== 'string' || !rule.value) return false
	const pattern = rule.value.replaceAll('\\', '/').replace(/^(?:\.\/|\/)+/, '')
	switch (rule.type) {
		case 'file': return relative === pattern
		case 'folder': return relative.startsWith(`${pattern.replace(/\/+$/, '')}/`)
		case 'prefix': return relative.startsWith(pattern)
		case 'suffix': return relative.endsWith(pattern)
		case 'glob': return path.matchesGlob?.(relative, pattern)
		default: return false
	}
}

// WXML bindings can assemble a path without leaving any static reference.
// Keep the original package path as a key and share the static image file.
export function copyRuntimeAssets(workPath, targetPath, subPackages = [], dependencyGraph, {
	ignoredPaths = [], owner = 'app', collectImages = true, packOptions,
} = {}) {
	const sourceRoot = path.resolve(workPath)
	const targetRoot = path.resolve(targetPath)
	const ignoredRoots = new Set([targetRoot, ...ignoredPaths.map(directory => path.resolve(directory))])
	const roots = subPackages.map(pkg => pkg.root.replace(/\/+$/, ''))
	const ignore = Array.isArray(packOptions?.ignore) ? packOptions.ignore : []
	const include = Array.isArray(packOptions?.include) ? packOptions.include : []
	const imageAssets = Object.create(null)
	function visit(directory, npm = false) {
		for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
			const source = path.join(directory, entry.name)
			if (ignoredRoots.has(source)) continue
			if (entry.isDirectory()) {
				if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
				// The npm builder already copies package-relative binaries.
				const inNpm = npm || entry.name === 'miniprogram_npm'
				if (!inNpm || collectImages) visit(source, inNpm)
				continue
			}
			if (!entry.isFile()) continue
			const image = collectImages && !entry.name.startsWith('.') && !/[?#]/.test(entry.name) && isCollectableImageAsset(entry.name)
			if (!image && (npm || !isBinaryRuntimeAsset(entry.name))) continue
			const relative = path.relative(sourceRoot, source).split(path.sep).join('/')
			if (image) {
				if (ignore.some(rule => matchesPackRule(relative, rule))
					&& !include.some(rule => matchesPackRule(relative, rule))) continue
				imageAssets[relative] = copyImageAsset(source, targetRoot)
				// The index has no page dependencies. Static references separately
				// record the pages that actually need recompilation.
				dependencyGraph?.addFile('app-config.json', source, 'config')
			}
			else {
				const subpackage = roots.some(root => relative.startsWith(`${root}/`))
				const target = path.join(targetRoot, subpackage ? '' : 'main', relative)
				fs.mkdirSync(path.dirname(target), { recursive: true })
				fs.copyFileSync(source, target, fs.constants?.COPYFILE_FICLONE || 0)
				dependencyGraph?.addFile(owner, source, 'config')
			}
		}
	}
	visit(sourceRoot)
	return imageAssets
}
