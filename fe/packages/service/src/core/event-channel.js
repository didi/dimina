import { uuid } from '@dimina/common'
import { invokeSafely } from './safe-callback'

const pendingChannels = new Map()

function noop() {}

export const emptyEventChannel = Object.freeze({ emit: noop, on: noop, once: noop, off: noop })

class ChannelEndpoint {
	#listeners = new Map()
	#queued = new Map()

	constructor(send) {
		this.channel = {
			emit: (name, ...args) => send(name, args),
			on: (name, listener) => this.#add(name, listener, false),
			once: (name, listener) => this.#add(name, listener, true),
			off: (name, listener) => this.#remove(name, listener),
		}
	}

	#add(name, listener, once) {
		if (typeof name !== 'string' || typeof listener !== 'function') return
		const listeners = this.#listeners.get(name) || []
		listeners.push({ listener, once })
		this.#listeners.set(name, listeners)
		const queued = this.#queued.get(name)
		if (!queued) return
		this.#queued.delete(name)
		for (const args of queued) this.#dispatch(name, args)
	}

	#remove(name, listener) {
		const listeners = this.#listeners.get(name)
		if (!listeners) return
		const remaining = listener === undefined ? [] : listeners.filter(entry => entry.listener !== listener)
		if (remaining.length) this.#listeners.set(name, remaining)
		else this.#listeners.delete(name)
	}

	#dispatch(name, args) {
		const listeners = this.#listeners.get(name)
		if (!listeners) return
		for (const entry of listeners.slice()) {
			if (entry.fired) continue
			if (entry.once) {
				entry.fired = true
				const current = this.#listeners.get(name)
				const index = current?.indexOf(entry) ?? -1
				if (index !== -1) current.splice(index, 1)
				if (current?.length === 0) this.#listeners.delete(name)
			}
			invokeSafely(entry.listener, entry.listener, args, 'EventChannel', false)
		}
	}

	receive(name, args) {
		if (typeof name !== 'string') return
		if (this.#listeners.has(name)) {
			this.#dispatch(name, args)
			return
		}
		const queued = this.#queued.get(name) || []
		queued.push(args)
		this.#queued.set(name, queued)
	}
}

export function createNavigationEventChannel(events) {
	const source = new ChannelEndpoint((name, args) => destination.receive(name, args))
	const destination = new ChannelEndpoint((name, args) => source.receive(name, args))
	for (const [name, listener] of Object.entries(events ?? {})) source.channel.on(name, listener)
	const id = uuid()
	pendingChannels.set(id, destination.channel)
	return { id, channel: source.channel }
}

export function takeOpenerEventChannel(id) {
	const channel = pendingChannels.get(id)
	pendingChannels.delete(id)
	return channel
}
