import fs from 'node:fs'
import os from 'node:os'
import { Worker } from 'node:worker_threads'

function getCGroupCPUCount() {
	try {
		const unifiedPath = '/sys/fs/cgroup/cpu.max'
		if (fs.existsSync(unifiedPath)) {
			const [quota, period] = fs.readFileSync(unifiedPath, 'utf8').trim().split(/\s+/)
			if (quota !== 'max') {
				return Math.max(1, Math.floor(Number(quota) / Number(period)))
			}
		}

		// 尝试读取容器的CPU quota和period
		const quotaPath = '/sys/fs/cgroup/cpu/cpu.cfs_quota_us'
		const periodPath = '/sys/fs/cgroup/cpu/cpu.cfs_period_us'

		if (fs.existsSync(quotaPath) && fs.existsSync(periodPath)) {
			const quota = Number.parseInt(fs.readFileSync(quotaPath, 'utf8'))
			const period = Number.parseInt(fs.readFileSync(periodPath, 'utf8'))

			if (quota > 0) {
				return Math.max(1, Math.floor(quota / period))
			}
		}
	}
	catch (e) {
		// 如果读取失败，回退到os.cpus()
		console.warn('Failed to read CPU limits from cgroup:', e.message)
	}

	return typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length
}

function getCGroupMemoryLimit() {
	try {
		const unifiedPath = '/sys/fs/cgroup/memory.max'
		if (fs.existsSync(unifiedPath)) {
			const rawLimit = fs.readFileSync(unifiedPath, 'utf8').trim()
			if (rawLimit !== 'max') {
				const memoryLimit = Number.parseInt(rawLimit)
				if (Number.isFinite(memoryLimit) && memoryLimit > 0) {
					return memoryLimit
				}
			}
		}

		// 尝试读取容器的内存限制
		const memLimitPath = '/sys/fs/cgroup/memory/memory.limit_in_bytes'

		if (fs.existsSync(memLimitPath)) {
			const memLimit = Number.parseInt(fs.readFileSync(memLimitPath, 'utf8'))
			if (memLimit < Number.Infinity && memLimit > 0) {
				return memLimit
			}
		}
	}
	catch (e) {
		// 如果读取失败，回退到os.totalmem()
		console.warn('Failed to read memory limits from cgroup:', e.message)
	}

	return os.totalmem()
}

function readPositiveInteger(name) {
	const value = Number.parseInt(process.env[name], 10)
	return Number.isInteger(value) && value > 0 ? value : null
}

const cgroupCpuCount = getCGroupCPUCount()
const cgroupMemoryLimit = getCGroupMemoryLimit()
const GIB = 1024 * 1024 * 1024

// 主机资源充足时允许 view/style/logic 三个编译阶段同时并发；
// 在低核或低内存容器中自动回落到 2 或 1，避免过度争抢 CPU/RSS。
const defaultMaxWorkers = cgroupCpuCount >= 6 && cgroupMemoryLimit >= 4 * GIB
	? 3
	: cgroupCpuCount >= 4 && cgroupMemoryLimit >= 3 * GIB
		? 2
		: 1

export const MAX_WORKERS = readPositiveInteger('DIMINA_COMPILER_MAX_WORKERS') ?? defaultMaxWorkers

// 工作线程池（支持空闲 Worker 复用与预热）
class WorkerPool {
	constructor(maxWorkers = MAX_WORKERS) {
		this.maxWorkers = maxWorkers
		this.activeWorkers = 0
		this.terminatingWorkers = 0
		this.queue = []
		this.idleWorkers = new Map()
		this.idleOrder = []
		this.idleCleanups = new WeakMap()
		// 使用更保守的内存分配策略：60% 总内存，并为每个 worker 预留更多空间
		this.memoryLimit = Math.floor(cgroupMemoryLimit * 0.6 / maxWorkers)
	}

	async _terminateWorker(worker) {
		this._detachIdleListeners(worker)
		this.terminatingWorkers++
		try {
			await worker.terminate().catch(() => undefined)
		}
		finally {
			this.terminatingWorkers--
		}
	}

	_detachIdleListeners(worker) {
		const cleanup = this.idleCleanups.get(worker)
		if (cleanup) {
			worker.off('exit', cleanup)
			worker.off('error', cleanup)
			this.idleCleanups.delete(worker)
		}
	}

	_removeIdleEntry(scriptPath, worker) {
		this._detachIdleListeners(worker)
		const list = this.idleWorkers.get(scriptPath)
		if (list) {
			const idx = list.indexOf(worker)
			if (idx !== -1) {
				list.splice(idx, 1)
			}
			if (list.length === 0) {
				this.idleWorkers.delete(scriptPath)
			}
		}
		const orderIdx = this.idleOrder.findIndex(entry => entry.worker === worker)
		if (orderIdx !== -1) {
			this.idleOrder.splice(orderIdx, 1)
		}
	}

	_attachIdleListeners(scriptPath, worker) {
		this._detachIdleListeners(worker)
		const cleanup = () => {
			this._removeIdleEntry(scriptPath, worker)
		}
		this.idleCleanups.set(worker, cleanup)
		worker.once('exit', cleanup)
		worker.once('error', cleanup)
	}

	_stashIdleWorker(scriptPath, worker) {
		this._attachIdleListeners(scriptPath, worker)
		worker.unref()
		let list = this.idleWorkers.get(scriptPath)
		if (!list) {
			list = []
			this.idleWorkers.set(scriptPath, list)
		}
		list.push(worker)
		this.idleOrder.push({ scriptPath, worker })
	}

	_takeIdleWorker(scriptPath) {
		const list = this.idleWorkers.get(scriptPath)
		if (!list || list.length === 0) {
			return null
		}
		const worker = list.pop()
		if (list.length === 0) {
			this.idleWorkers.delete(scriptPath)
		}
		const orderIdx = this.idleOrder.findIndex(entry => entry.worker === worker)
		if (orderIdx !== -1) {
			this.idleOrder.splice(orderIdx, 1)
		}
		this._detachIdleListeners(worker)
		worker.ref()
		return worker
	}

	async _evictIdleIfNeeded() {
		while (this.activeWorkers + this.idleOrder.length + this.terminatingWorkers > this.maxWorkers && this.idleOrder.length > 0) {
			const oldest = this.idleOrder.shift()
			this._removeIdleEntry(oldest.scriptPath, oldest.worker)
			await this._terminateWorker(oldest.worker)
		}
	}

	prewarm(scriptPaths) {
		for (const scriptPath of scriptPaths) {
			if (this.activeWorkers + this.idleOrder.length + this.terminatingWorkers >= this.maxWorkers) {
				break
			}
			const existing = this.idleWorkers.get(scriptPath)
			if (existing && existing.length > 0) {
				continue
			}
			const worker = new Worker(scriptPath, this.getWorkerOptions())
			this._stashIdleWorker(scriptPath, worker)
		}
	}

	async runTask(scriptPath, taskRunner) {
		while (this.activeWorkers >= this.maxWorkers) {
			await new Promise(resolve => this.queue.push(resolve))
		}

		this.activeWorkers++
		let worker = null
		let reusable = false
		try {
			worker = this._takeIdleWorker(scriptPath)
			if (!worker) {
				// 确保活跃与空闲 Worker 总数不超过 maxWorkers，避免回收中的 isolate 超出内存预算。
				await this._evictIdleIfNeeded()
				worker = new Worker(scriptPath, this.getWorkerOptions())
			}
			const result = await taskRunner(worker)
			reusable = true
			return result
		}
		finally {
			if (worker) {
				if (reusable && (this.activeWorkers - 1) + this.idleOrder.length + this.terminatingWorkers < this.maxWorkers) {
					this._stashIdleWorker(scriptPath, worker)
				}
				else {
					await this._terminateWorker(worker)
				}
			}
			this.activeWorkers--
			if (this.queue.length > 0) {
				const next = this.queue.shift()
				next()
			}
		}
	}

	async terminateIdleWorkers() {
		const entries = this.idleOrder.splice(0)
		this.idleWorkers.clear()
		await Promise.all(entries.map(({ worker }) => this._terminateWorker(worker)))
	}

	async runWorker(workerCreator) {
		while (this.activeWorkers >= this.maxWorkers) {
			// 如果活跃工作线程达到上限，加入队列等待
			await new Promise(resolve => this.queue.push(resolve))
		}

		this.activeWorkers++
		try {
			await this._evictIdleIfNeeded()
			return await workerCreator()
		}
		finally {
			this.activeWorkers--
			if (this.queue.length > 0) {
				// 当前工作线程完成，从队列中释放一个等待的任务
				const next = this.queue.shift()
				next()
			}
		}
	}

	getWorkerOptions() {
		const configuredMemoryMb = readPositiveInteger('DIMINA_COMPILER_WORKER_MEMORY_MB')
		const memoryMb = configuredMemoryMb
			?? Math.min(2048, Math.floor(this.memoryLimit / (1024 * 1024)))
		return {
			resourceLimits: {
				maxOldGenerationSizeMb: Math.max(256, memoryMb), // 最少 256MB
				maxYoungGenerationSizeMb: Math.max(64, Math.floor(memoryMb / 4)), // 最少 64MB
				codeRangeSizeMb: 64, // 减少代码范围大小从 128MB 到 64MB
			},
		}
	}
}

export const workerPool = new WorkerPool()
