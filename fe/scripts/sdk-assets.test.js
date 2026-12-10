const assert = require('node:assert/strict')
const { test } = require('node:test')
const { getNativeSdkFiles } = require('./sdk-assets')

test('packages only the native runtime and its complete Render dependency graph', () => {
	const manifest = {
		'index.html': { file: 'assets/index.js', assets: ['assets/service.js'], dynamicImports: ['src/generator.js'] },
		'docs.html': { file: 'assets/docs.js', imports: ['shared.js'], dynamicImports: ['docs-diagram.js'] },
		'docs-diagram.js': { file: 'assets/diagram.js', assets: ['assets/architecture.svg'] },
		'src/generator.js': { file: 'assets/generator.js', assets: ['assets/compiler-worker.js'] },
		'unused.js': { file: 'assets/unused.js' },
		'pageFrame.html': {
			file: 'assets/pageFrame.js',
			css: ['assets/pageFrame.css'],
			imports: ['shared.js'],
			dynamicImports: ['render-lazy.js'],
		},
		'shared.js': { file: 'assets/shared.js', imports: ['shared-dependency.js'] },
		'shared-dependency.js': { file: 'assets/shared-dependency.js', imports: ['shared.js'] },
		'render-lazy.js': {
			file: 'assets/render-lazy.js',
			css: ['assets/render-lazy.css', 'assets/native/index.css'],
			assets: ['assets/fonts/render.woff2'],
			imports: ['shared.js'],
			dynamicImports: ['render-component.js'],
		},
		'render-component.js': { file: 'assets/render-component.js' },
	}
	assert.deepEqual(getNativeSdkFiles(manifest), new Set([
		'pageFrame.html',
		'assets/service.js',
		'assets/pageFrame.js',
		'assets/pageFrame.css',
		'assets/shared.js',
		'assets/shared-dependency.js',
		'assets/render-lazy.js',
		'assets/render-lazy.css',
		'assets/native/index.css',
		'assets/fonts/render.woff2',
		'assets/render-component.js',
	]))
})

test('includes the fixed Service path without depending on the Web entries', () => {
	assert.deepEqual(getNativeSdkFiles({ 'pageFrame.html': { file: 'assets/pageFrame.js' } }), new Set([
		'pageFrame.html',
		'assets/service.js',
		'assets/pageFrame.js',
	]))
})

test('rejects missing Render entry or dependency metadata', () => {
	assert.throws(() => getNativeSdkFiles({}), /missing pageFrame\.html/)
	assert.throws(() => getNativeSdkFiles({
		'pageFrame.html': { file: 'assets/pageFrame.js', imports: ['missing.js'] },
	}), /missing missing\.js/)
})
