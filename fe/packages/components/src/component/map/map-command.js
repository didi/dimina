export function mapPoint(value) {
	if (!value || !Number.isFinite(value.longitude) || !Number.isFinite(value.latitude)
		|| Math.abs(value.longitude) > 180 || Math.abs(value.latitude) > 90) throw new Error('invalid coordinate')
	return value
}

export function mapNumber(value, name, min = -Infinity, max = Infinity) {
	if (!Number.isFinite(value) || value < min || value > max) throw new Error(`invalid ${name}`)
	return value
}

const mapApplications = new Set(['amap', 'apple', 'baidu', 'google', 'petal', 'tencent'])

export function groundOverlayId(id) {
	const value = typeof id === 'string' && /^-?\d+$/.test(id) ? Number(id) : id
	if (!Number.isSafeInteger(value)) throw new TypeError('invalid ground overlay id')
	return value
}

function validateBounds(bounds) {
	const sw = mapPoint(bounds?.southwest)
	const ne = mapPoint(bounds?.northeast)
	if (sw.longitude >= ne.longitude || sw.latitude >= ne.latitude) throw new Error('invalid boundary')
}

export function validateMapCommand(command, args) {
	if (command === 'openMapApp') {
		mapPoint(args)
		if (typeof args.destination !== 'string' || !args.destination.trim()) throw new TypeError('invalid destination')
		if (args.preferApplication !== undefined && !mapApplications.has(args.preferApplication)) {
			throw new TypeError('invalid preferred map application')
		}
		const { poiId } = args
		if (poiId !== undefined && (
			!poiId || typeof poiId !== 'object' || Array.isArray(poiId)
			|| Object.values(poiId).some(id => id !== undefined && typeof id !== 'string')
		)) {
			throw new TypeError('invalid map application POI IDs')
		}
	}
	if (command === 'setCenterOffset') {
		if (!Array.isArray(args.offset) || args.offset.length !== 2) throw new Error('offset requires two values')
		args.offset.forEach(value => mapNumber(value, 'offset', 0.25, 0.75))
	}
	if (command === 'toScreenLocation') mapPoint(args)
	if (command === 'fromScreenLocation') { mapNumber(args.x, 'x'); mapNumber(args.y, 'y') }
	if (command === 'setLocMarkerIcon' && args.iconPath !== undefined && typeof args.iconPath !== 'string') {
		throw new TypeError('invalid location marker icon path')
	}
	if (command === 'setBoundary') validateBounds(args)
	if (command === 'removeGroundOverlay') groundOverlayId(args.id)
	if (command === 'addGroundOverlay' || command === 'updateGroundOverlay') {
		groundOverlayId(args.id)
		validateBounds(args.bounds)
		if (typeof args.src !== 'string' || !args.src.trim()) throw new TypeError('invalid ground overlay source')
		if (args.opacity !== undefined) mapNumber(args.opacity, 'opacity', 0, 1)
		if (args.zIndex !== undefined) mapNumber(args.zIndex, 'zIndex')
		if (args.visible !== undefined && typeof args.visible !== 'boolean') throw new TypeError('invalid visibility')
	}
	if (command === 'eraseLines') {
		if (!Array.isArray(args.lines)) throw new TypeError('lines must be an array')
		for (const line of args.lines) {
			if (!Number.isSafeInteger(line?.id) || !Number.isSafeInteger(line.index) || line.index < 0) throw new TypeError('invalid polyline id or index')
			mapPoint(line.point)
			if (line.clear !== undefined && typeof line.clear !== 'boolean') throw new TypeError('invalid polyline clear option')
		}
	}
	if (command === 'translateMarker' || command === 'moveAlong') {
		if (!Number.isInteger(args.markerId)) throw new TypeError('invalid markerId')
		mapNumber(args.duration ?? 1000, 'duration', 0)
		if (command === 'translateMarker') {
			mapPoint(args.destination)
			mapNumber(args.rotate ?? 0, 'rotate')
		}
		else {
			if (!Array.isArray(args.path) || args.path.length < 2) throw new Error('path requires at least two points')
			args.path.forEach(mapPoint)
			if (args.precision !== undefined) mapNumber(args.precision, 'precision', 0)
		}
	}
}

export function updatePolylineErasures(polyline, current, lines) {
	const next = new Map(current)
	for (const line of lines) {
		const matches = (polyline ?? []).filter(item => item.id === line.id)
		if (matches.length !== 1) throw new Error(matches.length ? 'polyline id is ambiguous' : 'polyline not found')
		if (!Array.isArray(matches[0].points) || line.index >= matches[0].points.length - 1) throw new Error('polyline segment not found')
		next.set(line.id, line)
	}
	return next
}

export function displayPolylines(props, erasures) {
	if (!erasures.size) return props
	const polyline = props.polyline.flatMap(line => {
		const erased = erasures.get(line.id)
		if (!erased) return [line]
		const { point, index, clear } = erased
		const visible = { ...line, points: [point, ...line.points.slice(index + 1)] }
		if (clear) return [visible]
		const passed = {
			...line,
			id: undefined,
			points: [...line.points.slice(0, index + 1), point],
			color: '#a7a7a7', colorList: undefined, arrowLine: false,
		}
		return [passed, visible]
	})
	return { ...props, polyline }
}

// Sample a circular arc once in Mercator space. Every SDK receives the same path;
// no frame-by-frame bridge traffic or provider-specific interpretation of angle.
export function arcPoints(args) {
	if (!Number.isInteger(args.id)) throw new TypeError('invalid arc id')
	mapNumber(args.width ?? 5, 'width', 0)
	const project = (value) => {
		mapPoint(value)
		if (Math.abs(value.latitude) >= 85.051129) throw new Error('arc latitude exceeds Mercator range')
		return [value.longitude * Math.PI / 180, Math.log(Math.tan(Math.PI / 4 + value.latitude * Math.PI / 360))]
	}
	const a = project(args.start); const b = project(args.end)
	const dx = b[0] - a[0]; const dy = b[1] - a[1]
	if (Math.hypot(dx, dy) < 1e-12 || Math.abs(dx) > Math.PI) throw new Error('invalid arc endpoints')
	let center; let sweep
	if (args.angle !== undefined && args.angle !== 0) {
		const angle = mapNumber(args.angle, 'angle', -179.999, 179.999) * Math.PI / 180
		const cot = 1 / Math.tan(angle)
		center = [(a[0] + b[0] - dy * cot) / 2, (a[1] + b[1] + dx * cot) / 2]
		sweep = angle * 2
	}
	else {
		const c = project(args.pass)
		const ux = c[0] - a[0]; const uy = c[1] - a[1]
		const cross = dx * uy - dy * ux
		if (Math.abs(cross) < 1e-14) throw new Error('arc points must not be collinear')
		const d2 = dx * dx + dy * dy; const u2 = ux * ux + uy * uy
		center = [a[0] + (d2 * uy - u2 * dy) / (2 * cross), a[1] + (dx * u2 - ux * d2) / (2 * cross)]
		const start = Math.atan2(a[1] - center[1], a[0] - center[0])
		const positive = value => (value + Math.PI * 4) % (Math.PI * 2)
		const end = positive(Math.atan2(b[1] - center[1], b[0] - center[0]) - start)
		const pass = positive(Math.atan2(c[1] - center[1], c[0] - center[0]) - start)
		sweep = pass <= end ? end : end - Math.PI * 2
	}
	const radius = Math.hypot(a[0] - center[0], a[1] - center[1])
	const start = Math.atan2(a[1] - center[1], a[0] - center[0])
	const count = Math.max(8, Math.ceil(Math.abs(sweep) / (Math.PI / 90)))
	return Array.from({ length: count + 1 }, (_, index) => {
		if (!index) return { longitude: args.start.longitude, latitude: args.start.latitude }
		if (index === count) return { longitude: args.end.longitude, latitude: args.end.latitude }
		const angle = start + sweep * index / count
		return mapPoint({ longitude: (center[0] + radius * Math.cos(angle)) * 180 / Math.PI,
			latitude: (2 * Math.atan(Math.exp(center[1] + radius * Math.sin(angle))) - Math.PI / 2) * 180 / Math.PI })
	})
}
