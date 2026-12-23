import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { build } from 'vite'
import { releaseVersion } from '../../../../scripts/release.mjs'

const { values } = parseArgs({ options: { tag: { type: 'string' }, output: { type: 'string' } } })
const sdk = resolve(import.meta.dirname, '..')
const manifest = JSON.parse(readFileSync(join(sdk, 'package.json'), 'utf8'))
assert.equal(manifest.name, '@dimina/fe-container-sdk')
manifest.version = releaseVersion(values.tag ?? `v${manifest.version}`)
// The release tag is authoritative. Do not rewrite the checkout or ship workspace tooling.
delete manifest.devDependencies
delete manifest.volta
delete manifest.scripts

const work = mkdtempSync(join(tmpdir(), 'dimina-web-package-'))
const stage = join(work, 'stage')
const consumer = join(work, 'consumer')
try {
	mkdirSync(stage)
	for (const file of [...manifest.files, 'README.md']) {
		cpSync(join(sdk, file), join(stage, file), { recursive: true })
	}
	copyFileSync(resolve(sdk, '../../../LICENSE'), join(stage, 'LICENSE'))
	writeFileSync(join(stage, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)
	const report = JSON.parse(execFileSync('npm', ['pack', '--ignore-scripts', '--json'], { cwd: stage, encoding: 'utf8' }))
	// npm 12 keys each result by package name. Earlier versions return an array.
	const packed = Array.isArray(report) ? report[0] : report[manifest.name]
	assert.equal(packed?.id, `${manifest.name}@${manifest.version}`)
	const archive = join(stage, packed.filename)
	for (const path of ['LICENSE', 'THIRD-PARTY-NOTICES.md', 'dist/service.js', 'dist/index.css', 'dist/pageFrame.css']) {
		assert.ok(packed.files.some(file => file.path === path && file.size > 0), `Missing ${path}`)
	}

	// Install the actual archive outside pnpm's workspace. No aliases or global CSS shims.
	mkdirSync(consumer)
	writeFileSync(join(consumer, 'package.json'), JSON.stringify({ private: true, type: 'module' }))
	copyFileSync(join(import.meta.dirname, 'consumer.ts'), join(consumer, 'consumer.ts'))
	const options = { cwd: consumer, stdio: 'inherit' }
	execFileSync('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--registry=https://registry.npmjs.org', archive], options)
	const tsc = fileURLToPath(import.meta.resolve('typescript/bin/tsc'))
	for (const [module, resolution] of [['ESNext', 'Bundler'], ['NodeNext', 'NodeNext']]) {
		execFileSync(process.execPath, [tsc, '--noEmit', '--strict', '--noUncheckedSideEffectImports', '--target', 'ES2022',
			'--module', module, '--moduleResolution', resolution, 'consumer.ts'], options)
	}
	await build({
		root: consumer,
		configFile: false,
		build: { write: false, rollupOptions: { input: join(consumer, 'consumer.ts') } },
	})
	if (values.output) {
		mkdirSync(values.output, { recursive: true })
		copyFileSync(archive, join(values.output, packed.filename))
	}
	console.log(`Verified ${packed.filename} (${packed.integrity})`)
}
finally {
	rmSync(work, { recursive: true, force: true })
}
