function collectEntryAssets(manifest, entry, visited = new Set()) {
	if (visited.has(entry)) return new Set()
	visited.add(entry)
	const chunk = manifest[entry]
	if (!chunk) throw new Error(`Build manifest is missing ${entry}; rebuild the Web container`)
	const assets = new Set([chunk.file, ...(chunk.css || []), ...(chunk.assets || [])])
	for (const dependency of [...(chunk.imports || []), ...(chunk.dynamicImports || [])]) {
		for (const asset of collectEntryAssets(manifest, dependency, visited)) assets.add(asset)
	}
	return assets
}

function getNativeSdkFiles(manifest) {
	const pageFrame = 'pageFrame.html'
	const files = collectEntryAssets(manifest, pageFrame)
	files.add(pageFrame)
	// The native loaders evaluate this standalone IIFE outside the render graph.
	files.add('assets/service.js')
	return files
}

module.exports = { getNativeSdkFiles }
