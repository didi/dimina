import fs from 'node:fs'
import path from 'node:path'
import { getStyleExts, getTemplateExts, getViewScriptExts } from '../env.js'
import { isBinaryRuntimeAsset } from './binary-assets.js'

/**
 * npm 构建工具
 * 用于处理小程序 npm 包的构建和管理
 */
class NpmBuilder {
	constructor(workPath, targetPath, dependencyGraph = null, { ignoredPaths = [], owner = 'app' } = {}) {
		this.workPath = workPath
		this.targetPath = targetPath
		this.dependencyGraph = dependencyGraph
		this.owner = owner
		this.ignoredRoots = new Set([targetPath, ...ignoredPaths].map(directory => path.resolve(directory)))
		this.builtPackages = new Set()
		this.packageDependencies = new Map()
		this.miniprogramExts = new Set([
			'.js',
			'.json',
			'.ts',
			...getTemplateExts(),
			...getStyleExts(),
			...getViewScriptExts(),
		])
	}

	/**
	 * 构建 npm 包
	 * 扫描 miniprogram_npm 目录并构建相关包
	 */
	async buildNpmPackages() {
		const miniprogramNpmPaths = this.findMiniprogramNpmDirs()
		
		for (const npmPath of miniprogramNpmPaths) {
			await this.buildNpmDir(npmPath)
		}
	}

	/**
	 * 查找所有 miniprogram_npm 目录
	 * @returns {string[]} miniprogram_npm 目录路径数组
	 */
	findMiniprogramNpmDirs() {
		const npmDirs = []
		
		const scanDir = (dir, relativePath = '') => {
			if (this.ignoredRoots.has(path.resolve(dir)) || !fs.existsSync(dir)) {
				return
			}

			const items = fs.readdirSync(dir, { withFileTypes: true })
			
			for (const item of items) {
				if (item.isDirectory()) {
					const itemPath = path.join(dir, item.name)
					const itemRelativePath = relativePath ? `${relativePath}/${item.name}` : item.name

					if (item.name === 'miniprogram_npm') {
						npmDirs.push(itemRelativePath)
					}
					else if (!item.name.startsWith('.') && item.name !== 'node_modules') {
						// 递归扫描子目录
						scanDir(itemPath, itemRelativePath)
					}
				}
			}
		}

		scanDir(this.workPath)
		return npmDirs
	}

	/**
	 * 构建指定的 miniprogram_npm 目录
	 * @param {string} npmDirPath miniprogram_npm 目录路径
	 */
	async buildNpmDir(npmDirPath) {
		const fullNpmPath = path.join(this.workPath, npmDirPath)
		
		if (!fs.existsSync(fullNpmPath)) {
			return
		}

		const packages = fs.readdirSync(fullNpmPath, { withFileTypes: true })
			.filter(item => item.isDirectory())
			.map(item => item.name)

		for (const packageName of packages) {
			await this.buildPackage(packageName, npmDirPath)
		}
	}

	/**
	 * 构建单个 npm 包
	 * @param {string} packageName 包名
	 * @param {string} npmDirPath miniprogram_npm 目录路径
	 */
	async buildPackage(packageName, npmDirPath) {
		const packageKey = `${npmDirPath}/${packageName}`
		
		if (this.builtPackages.has(packageKey)) {
			return
		}

		const packagePath = path.join(this.workPath, npmDirPath, packageName)
		const targetPackagePath = path.join(this.targetPath, npmDirPath, packageName)

		// 确保目标目录存在
		if (!fs.existsSync(path.dirname(targetPackagePath))) {
			fs.mkdirSync(path.dirname(targetPackagePath), { recursive: true })
		}

		// 复制包文件
		await this.copyPackageFiles(packagePath, targetPackagePath)

		// 处理包依赖
		await this.processDependencies(packageName, packagePath, npmDirPath)

		this.builtPackages.add(packageKey)
	}

	/**
	 * 复制包文件
	 * @param {string} sourcePath 源路径
	 * @param {string} targetPath 目标路径
	 */
	async copyPackageFiles(sourcePath, targetPath) {
		if (!fs.existsSync(sourcePath)) {
			return
		}

		const copyTasks = []
		const collect = (srcDir, destDir) => {
			if (!fs.existsSync(destDir)) {
				fs.mkdirSync(destDir, { recursive: true })
			}

			const items = fs.readdirSync(srcDir, { withFileTypes: true })
			for (const item of items) {
				const sourceItemPath = path.join(srcDir, item.name)
				const targetItemPath = path.join(destDir, item.name)

				if (item.isDirectory()) {
					collect(sourceItemPath, targetItemPath)
				}
				else if (this.isMiniprogramFile(item.name)) {
					this.dependencyGraph?.addFile(this.owner, sourceItemPath, 'config')
					copyTasks.push([sourceItemPath, targetItemPath])
				}
			}
		}

		collect(sourcePath, targetPath)

		const copyMode = fs.constants?.COPYFILE_FICLONE || 0
		if (fs.promises?.copyFile) {
			const concurrency = Math.min(16, copyTasks.length)
			let nextIndex = 0
			const workers = Array.from({ length: concurrency }, async () => {
				while (nextIndex < copyTasks.length) {
					const [src, dest] = copyTasks[nextIndex++]
					await fs.promises.copyFile(src, dest, copyMode)
				}
			})
			await Promise.all(workers)
		}
		else {
			for (const [src, dest] of copyTasks) {
				fs.copyFileSync(src, dest, copyMode)
			}
		}
	}

	/**
	 * 检查是否为小程序相关文件
	 * @param {string} filename 文件名
	 * @returns {boolean} 是否为小程序文件
	 */
	isMiniprogramFile(filename) {
		// 根据自定义文件类型配置组合扩展名，覆盖内置 wx/dd 类型、样式预处理器和自定义扩展名。
		// getStyleExts 已包含 .less/.scss/.sass；NpmBuilder 在主线程中构造，可直接读取 env getter。
		const ext = path.extname(filename).toLowerCase()
		
		return this.miniprogramExts.has(ext) || isBinaryRuntimeAsset(filename) ||
			   filename === 'package.json' ||
			   filename === 'README.md' ||
			   filename.startsWith('.')
	}

	/**
	 * 处理包依赖
	 * @param {string} packageName 包名
	 * @param {string} packagePath 包路径
	 * @param {string} npmDirPath npm 目录路径
	 */
	async processDependencies(packageName, packagePath, npmDirPath) {
		const packageJsonPath = path.join(packagePath, 'package.json')
		
		if (!fs.existsSync(packageJsonPath)) {
			return
		}

		try {
			const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8'))
			const dependencies = {
				...packageJson.dependencies,
				...packageJson.peerDependencies
			}

			if (dependencies && Object.keys(dependencies).length > 0) {
				this.packageDependencies.set(packageName, dependencies)
				
				// 递归构建依赖包
				for (const depName of Object.keys(dependencies)) {
					await this.buildPackage(depName, npmDirPath)
				}
			}
		} catch (e) {
			console.warn(`[npm-builder] 解析 package.json 失败: ${packageJsonPath}`, e.message)
		}
	}

	/**
	 * 验证 npm 包的完整性
	 * @param {string} packageName 包名
	 * @param {string} packagePath 包路径
	 * @returns {boolean} 是否有效
	 */
	validatePackage(packageName, packagePath) {
		// 检查必要文件是否存在
		const requiredFiles = ['package.json']
		
		for (const file of requiredFiles) {
			if (!fs.existsSync(path.join(packagePath, file))) {
				console.warn(`[npm-builder] 包 ${packageName} 缺少必要文件: ${file}`)
				return false
			}
		}

		// 检查 package.json 格式
		try {
			const packageJsonPath = path.join(packagePath, 'package.json')
			const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8'))
			
			if (!packageJson.name || !packageJson.version) {
				console.warn(`[npm-builder] 包 ${packageName} 的 package.json 格式不正确`)
				return false
			}
		} catch (e) {
			console.warn(`[npm-builder] 包 ${packageName} 的 package.json 解析失败:`, e.message)
			return false
		}

		return true
	}

	/**
	 * 获取已构建的包列表
	 * @returns {string[]} 已构建的包列表
	 */
	getBuiltPackages() {
		return Array.from(this.builtPackages)
	}

	/**
	 * 获取包依赖关系
	 * @returns {Map} 包依赖关系映射
	 */
	getPackageDependencies() {
		return this.packageDependencies
	}

	/**
	 * 清理构建缓存
	 */
	clearCache() {
		this.builtPackages.clear()
		this.packageDependencies.clear()
	}
}

export { NpmBuilder }
