const documents = new WeakMap()
export const nativeMapBackgroundAttribute = 'data-dimina-native-map-background'
const paintProperties = ['color', 'image', 'position', 'size', 'repeat', 'origin', 'attachment']

function mapRect({ rect, clip, hidden }) {
	if (hidden) return undefined
	return {
		left: rect.left + clip.left,
		top: rect.top + clip.top,
		right: rect.left + clip.right,
		bottom: rect.top + clip.bottom,
	}
}

function subtract(box, hole) {
	const left = Math.max(box.left, hole.left)
	const top = Math.max(box.top, hole.top)
	const right = Math.min(box.right, hole.right)
	const bottom = Math.min(box.bottom, hole.bottom)
	if (left >= right || top >= bottom) return [box]
	return [
		{ ...box, bottom: top },
		{ ...box, top: bottom },
		{ left: box.left, top, right: left, bottom },
		{ left: right, top, right: box.right, bottom },
	].filter(rect => rect.left < rect.right && rect.top < rect.bottom)
}

function backgroundTiles(node, holes) {
	const bounds = node.getBoundingClientRect()
	if (!bounds.width || !bounds.height) return undefined
	const width = node.offsetWidth || bounds.width
	const height = node.offsetHeight || bounds.height
	const scaleX = width / bounds.width
	const scaleY = height / bounds.height
	const box = { left: 0, top: 0, right: width, bottom: height }
	let tiles = [box]
	for (const hole of holes) {
		const local = {
			left: (hole.left - bounds.left) * scaleX,
			top: (hole.top - bounds.top) * scaleY,
			right: (hole.right - bounds.left) * scaleX,
			bottom: (hole.bottom - bounds.top) * scaleY,
		}
		tiles = tiles.flatMap(tile => subtract(tile, local))
	}
	return tiles.length === 1 && tiles[0] === box ? undefined : tiles
}

// Paint just the ancestor's former color around the map. Background layers
// retain the element's box and stacking, so its children still cover the map.
function backgroundRule(id, color, tiles) {
	const selector = `html:root [${nativeMapBackgroundAttribute}="${id}"][${nativeMapBackgroundAttribute}]`
	if (!tiles.length) return `${selector} { background-color: transparent !important; }`
	const gradient = `linear-gradient(${color}, ${color})`
	const px = value => `${Number(value.toFixed(3))}px`
	const images = tiles.map(() => gradient).join(',')
	const positions = tiles.map(tile => `${px(tile.left)} ${px(tile.top)}`).join(',')
	const sizes = tiles.map(tile => `${px(tile.right - tile.left)} ${px(tile.bottom - tile.top)}`).join(',')
	return `${selector} {
		background-color: transparent !important;
		background-image: ${images} !important;
		background-position: ${positions} !important;
		background-size: ${sizes} !important;
		background-repeat: no-repeat !important;
		background-origin: border-box !important;
		background-attachment: scroll !important;
	}`
}

function solidColor(node, view) {
	const style = view.getComputedStyle(node)
	const { backgroundColor, backgroundImage, backgroundClip } = style
	if (backgroundImage && backgroundImage !== 'none') return undefined
	if (backgroundClip.includes('text') || paintProperties.some(part => node.style?.getPropertyPriority(`background-${part}`))) return undefined
	if (!backgroundColor || backgroundColor === 'transparent' || /^rgba\(.+,\s*0\)$/.test(backgroundColor)) return undefined
	return backgroundColor
}

function createState(document) {
	const style = document.createElement('style')
	style.setAttribute(nativeMapBackgroundAttribute, '')
	document.head.append(style)
	return {
		style,
		maps: new Set(),
		colors: new Map(),
		targets: new Map(),
		dirty: true,
		nextId: 0,
	}
}

function refresh(document, state) {
	const holesByAncestor = new Map()
	for (const { element, hole } of state.maps) {
		if (!hole) continue
		for (let node = element; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
			let holes = holesByAncestor.get(node)
			if (!holes) holesByAncestor.set(node, holes = [])
			holes.push(hole)
		}
	}
	const ancestorsChanged = state.colors.size !== holesByAncestor.size
		|| [...holesByAncestor.keys()].some(node => !state.colors.has(node))
	if (state.dirty || ancestorsChanged) {
		// Read authored styles with the previous overrides out of the cascade.
		state.style.textContent = ''
		state.colors.clear()
		for (const node of holesByAncestor.keys()) {
			state.colors.set(node, solidColor(node, document.defaultView))
		}
		state.dirty = false
	}
	const rules = []
	const active = new Set()
	for (const [node, color] of state.colors) {
		if (!color) continue
		const tiles = backgroundTiles(node, holesByAncestor.get(node))
		if (!tiles) continue
		let id = state.targets.get(node)
		if (!id) {
			id = String(++state.nextId)
			node.setAttribute(nativeMapBackgroundAttribute, id)
			state.targets.set(node, id)
		}
		active.add(node)
		rules.push(backgroundRule(id, color, tiles))
	}
	for (const node of state.targets.keys()) {
		if (active.has(node)) continue
		node.removeAttribute(nativeMapBackgroundAttribute)
		state.targets.delete(node)
	}
	const css = rules.join('\n')
	if (state.style.textContent !== css) state.style.textContent = css
}

// Multiple maps in one WebView can share ancestors. Each contributes its
// visible rectangle, and hiding or removing it closes only that opening.
export function acquireNativeMapBackground(element) {
	const document = element.ownerDocument
	let state = documents.get(document)
	if (!state) {
		state = createState(document)
		documents.set(document, state)
	}
	const map = { element, hole: undefined }
	state.maps.add(map)
	return {
		invalidate() {
			state.dirty = true
		},
		update(layout) {
			if (!state.maps.has(map)) return
			map.hole = mapRect(layout)
			refresh(document, state)
		},
		release() {
			if (!state.maps.delete(map)) return
			refresh(document, state)
			if (state.maps.size === 0) {
				state.style.remove()
				documents.delete(document)
			}
		},
	}
}
