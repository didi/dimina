import { parentPort, workerData } from 'node:worker_threads'
import compile from '@dimina/compiler'

const { projectRoot, outputDir } = workerData
const { appId, path } = await compile(outputDir, projectRoot, false)
parentPort.postMessage({ appId, path })
