import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parentPort, workerData } from 'node:worker_threads'

// Node Workers load only the real Wasm assets emitted by the browser build.
// The compiler and its virtual filesystem run without mocked implementations.
const outputRoot = fs.realpathSync(workerData.outputDir)
const entry = fs.realpathSync(workerData.entry)
const entryRelative = path.relative(outputRoot, entry)
if (entryRelative.startsWith('..') || path.isAbsolute(entryRelative) || path.extname(entry) !== '.js') {
	throw new Error('The browser entry must stay inside the browser build directory')
}
const assets = []
globalThis.self = globalThis
globalThis.location = pathToFileURL(entry)
globalThis.fetch = (input) => {
	const url = new URL(input instanceof Request ? input.url : input, pathToFileURL(entry))
	if (url.protocol !== 'file:') throw new Error('The test only loads local browser compiler assets')
	const filename = fs.realpathSync(fileURLToPath(url))
	const relative = path.relative(outputRoot, filename)
	if (relative.startsWith('..') || path.isAbsolute(relative) || path.extname(filename) !== '.wasm') {
		throw new Error('The Wasm asset must stay inside the browser build directory')
	}
	const bytes = fs.readFileSync(filename)
	assets.push({ path: relative.split(path.sep).join('/'), bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') })
	return Promise.resolve(new Response(bytes, { headers: { 'Content-Type': 'application/wasm' } }))
}

try {
	const { compile } = await import(pathToFileURL(entry).href)
	const output = await compile(workerData.files, { appId: 'browser-metadata-test' })
	parentPort.postMessage({ output, assets, entrySHA256: createHash('sha256').update(fs.readFileSync(entry)).digest('hex') })
}
catch (error) {
	parentPort.postMessage({ error: { message: error.message, stack: error.stack } })
}
