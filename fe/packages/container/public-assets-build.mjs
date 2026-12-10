import { constants, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { copyFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

const COPY_BATCH_SIZE = 32

function isWithin(parent, child) {
	const path = relative(parent, child)
	return !isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`)
}

function collectPublicFiles(source, destination, files) {
	mkdirSync(destination, { recursive: true })
	for (const entry of readdirSync(source, { withFileTypes: true })) {
		const from = join(source, entry.name)
		const to = join(destination, entry.name)
		if (entry.isDirectory() || (entry.isSymbolicLink() && statSync(from).isDirectory())) {
			collectPublicFiles(from, to, files)
		}
		else {
			files.push([from, to])
		}
	}
}

async function copyPublicDir(source, destination) {
	const files = []
	collectPublicFiles(source, destination, files)
	for (let index = 0; index < files.length; index += COPY_BATCH_SIZE) {
		const batch = files.slice(index, index + COPY_BATCH_SIZE)
		// 分批限制排队的 I/O。遇到失败先等待本批写入结束，避免和下一次构建竞争。
		const results = await Promise.allSettled(batch.map(([from, to]) => copyFile(from, to, constants.COPYFILE_FICLONE)))
		const failure = results.find(result => result.status === 'rejected')
		if (failure) throw failure.reason
	}
}

export function copyPublicAssets() {
	return {
		name: 'dimina:copy-public-assets',
		apply: 'build',
		applyToEnvironment(environment) {
			const { build, publicDir, root } = environment.config
			if (environment.name !== 'client' || !publicDir || !build.write || !build.copyPublicDir || build.watch || build.lib) {
				return false
			}
			const { output } = build.rolldownOptions
			if (Array.isArray(output) || output?.cleanDir || output?.file) {
				return false
			}
			const outDir = resolve(root, output?.dir ?? build.outDir)
			if (isWithin(publicDir, outDir) || isWithin(outDir, publicDir)) {
				return false
			}

			build.copyPublicDir = false
			return {
				name: 'dimina:copy-public-assets',
				generateBundle(_output, _bundle, isWrite) {
					// 此时 Vite 已清理旧产物，生成的 bundle 随后写入，保留同名文件的覆盖顺序。
					if (isWrite && existsSync(publicDir)) {
						return copyPublicDir(publicDir, outDir)
					}
				},
			}
		},
	}
}
