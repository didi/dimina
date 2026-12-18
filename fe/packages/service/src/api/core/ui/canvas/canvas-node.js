import {
	arrayBufferToBase64,
	base64ToArrayBuffer,
	callback,
	canvasPixelBudgetError,
	isFunction,
	isWebWorker,
	normalizeCanvasBitmapDimension,
	uuid,
} from '@dimina/common'
import colorNames from 'color-name'
import { RetiredBufferReferences } from './retired-buffer-references'
import { getWindowInfo } from '@/api/core/base/system'
import hostEnv from '@/core/host-env'
import message from '@/core/message'
import router from '@/core/router'
import { adoptWebCanvas, getTransferredCanvas } from './web-canvas'
import { createMeasureContext, measureTextWidth, parseFont } from './canvas-style'

export const CANVAS_NODE_TYPE = 'dimina-canvas-node'

const CONTEXT_2D_TYPES = new Set(['2d'])
const WEBGL_CONTEXT_TYPES = new Set(['webgl', 'experimental-webgl', 'webgl2'])
const CANVAS_2D_RESOURCE_METHODS = new Set(['createLinearGradient', 'createPattern', 'createRadialGradient'])
const WEBGL_RESOURCE_METHOD_TYPES = new Map([
	['createBuffer', 'buffer'],
	['createFramebuffer', 'framebuffer'],
	['createProgram', 'program'],
	['createQuery', 'query'],
	['createRenderbuffer', 'renderbuffer'],
	['createSampler', 'sampler'],
	['createShader', 'shader'],
	['createTexture', 'texture'],
	['createTransformFeedback', 'transformFeedback'],
	['createVertexArray', 'vertexArray'],
	['fenceSync', 'sync'],
])
const WEBGL_LOCATION_METHOD_TYPES = new Map([
	['getAttribLocation', 'attribLocation'],
	['getUniformLocation', 'uniformLocation'],
])
const WEBGL_DELETE_METHOD_TYPES = new Map([
	['deleteBuffer', 'buffer'],
	['deleteFramebuffer', 'framebuffer'],
	['deleteProgram', 'program'],
	['deleteQuery', 'query'],
	['deleteRenderbuffer', 'renderbuffer'],
	['deleteSampler', 'sampler'],
	['deleteShader', 'shader'],
	['deleteSync', 'sync'],
	['deleteTexture', 'texture'],
	['deleteTransformFeedback', 'transformFeedback'],
	['deleteVertexArray', 'vertexArray'],
])
const WEBGL_IS_METHOD_TYPES = new Map([
	['isBuffer', 'buffer'],
	['isFramebuffer', 'framebuffer'],
	['isProgram', 'program'],
	['isQuery', 'query'],
	['isRenderbuffer', 'renderbuffer'],
	['isSampler', 'sampler'],
	['isShader', 'shader'],
	['isSync', 'sync'],
	['isTexture', 'texture'],
	['isTransformFeedback', 'transformFeedback'],
	['isVertexArray', 'vertexArray'],
])

const WEBGL_DEFAULT_CONTEXT_ATTRIBUTES = {
	alpha: true,
	depth: true,
	stencil: false,
	antialias: true,
	premultipliedAlpha: true,
	preserveDrawingBuffer: false,
	powerPreference: 'default',
	failIfMajorPerformanceCaveat: false,
	desynchronized: false,
}

// PAG/Skia saves these states together before drawing. Read the real renderer
// values in one bridge call rather than blocking every thread once per enum.
const WEBGL_SNAPSHOT_PARAMETERS = [
	0x84E0, // ACTIVE_TEXTURE
	0x8894, 0x8895, // ARRAY_BUFFER_BINDING, ELEMENT_ARRAY_BUFFER_BINDING
	0x8B8D, 0x8CA6, 0x8CA7, // CURRENT_PROGRAM, FRAMEBUFFER_BINDING, RENDERBUFFER_BINDING
	0x8069, 0x8514, // TEXTURE_BINDING_2D, TEXTURE_BINDING_CUBE_MAP
	0x0BA2, 0x0C10, // VIEWPORT, SCISSOR_BOX
	0x0C22, 0x0C23, // COLOR_CLEAR_VALUE, COLOR_WRITEMASK
	0x8005, 0x80C8, 0x80C9, 0x80CA, 0x80CB, 0x8009, 0x883D, // blend state
	0x0B72, 0x0B73, 0x0B74, 0x0B45, 0x0B46, // depth and face state
	0x0D05, 0x0CF5, // PACK_ALIGNMENT, UNPACK_ALIGNMENT
]
const WEBGL_SNAPSHOT_ENABLED = [
	0x0BE2, 0x0B44, 0x0B71, 0x0BD0, 0x0C11, 0x0B90, 0x8037, 0x809E, 0x80A0,
]

const webglCapabilitiesByBridge = new Map()
const canvasNodesByBridge = new Map()
// Visibility is tracked independently: appShow must not resume a covered page.
let canvasFrameAppVisible = true
const hiddenCanvasFramePages = new Set()
function updateCanvasFrameVisibility(bridgeId) {
	const groups = bridgeId === undefined ? canvasNodesByBridge.values() : [canvasNodesByBridge.get(bridgeId) || []]
	for (const nodes of groups) {
		for (const node of nodes) {
			for (const stream of [...node.frameSubscriptions]) {
				if (!canvasFrameAppVisible || hiddenCanvasFramePages.has(node.bridgeId)) stream.suspend()
				else {
					try { stream.resume() } catch (error) { console.error('[canvas] frame stream resume failed:', error) }
				}
			}
		}
	}
}
message.on('appHide', () => { canvasFrameAppVisible = false; updateCanvasFrameVisibility() })
message.on('appShow', () => { canvasFrameAppVisible = true; updateCanvasFrameVisibility() })
message.on('pageHide', ({ bridgeId }) => { hiddenCanvasFramePages.add(bridgeId); updateCanvasFrameVisibility(bridgeId) })
message.on('pageShow', ({ bridgeId }) => { hiddenCanvasFramePages.delete(bridgeId); updateCanvasFrameVisibility(bridgeId) })

let miniGameScreenCanvas = null
let miniGameImageCanvas = null

const WEBGL_CONSTANTS = {
	DEPTH_BUFFER_BIT: 0x00000100,
	STENCIL_BUFFER_BIT: 0x00000400,
	COLOR_BUFFER_BIT: 0x00004000,
	FALSE: 0,
	TRUE: 1,
	POINTS: 0x0000,
	LINES: 0x0001,
	LINE_LOOP: 0x0002,
	LINE_STRIP: 0x0003,
	TRIANGLES: 0x0004,
	TRIANGLE_STRIP: 0x0005,
	TRIANGLE_FAN: 0x0006,
	ZERO: 0,
	ONE: 1,
	SRC_COLOR: 0x0300,
	ONE_MINUS_SRC_COLOR: 0x0301,
	SRC_ALPHA: 0x0302,
	ONE_MINUS_SRC_ALPHA: 0x0303,
	DST_ALPHA: 0x0304,
	ONE_MINUS_DST_ALPHA: 0x0305,
	DST_COLOR: 0x0306,
	ONE_MINUS_DST_COLOR: 0x0307,
	SRC_ALPHA_SATURATE: 0x0308,
	FUNC_ADD: 0x8006,
	BLEND_EQUATION: 0x8009,
	BLEND_EQUATION_RGB: 0x8009,
	BLEND_EQUATION_ALPHA: 0x883D,
	FUNC_SUBTRACT: 0x800A,
	FUNC_REVERSE_SUBTRACT: 0x800B,
	BLEND_DST_RGB: 0x80C8,
	BLEND_SRC_RGB: 0x80C9,
	BLEND_DST_ALPHA: 0x80CA,
	BLEND_SRC_ALPHA: 0x80CB,
	CONSTANT_COLOR: 0x8001,
	ONE_MINUS_CONSTANT_COLOR: 0x8002,
	CONSTANT_ALPHA: 0x8003,
	ONE_MINUS_CONSTANT_ALPHA: 0x8004,
	BLEND_COLOR: 0x8005,
	ARRAY_BUFFER: 0x8892,
	ELEMENT_ARRAY_BUFFER: 0x8893,
	ARRAY_BUFFER_BINDING: 0x8894,
	ELEMENT_ARRAY_BUFFER_BINDING: 0x8895,
	STREAM_DRAW: 0x88E0,
	STATIC_DRAW: 0x88E4,
	DYNAMIC_DRAW: 0x88E8,
	BUFFER_SIZE: 0x8764,
	BUFFER_USAGE: 0x8765,
	CURRENT_VERTEX_ATTRIB: 0x8626,
	FRONT: 0x0404,
	BACK: 0x0405,
	FRONT_AND_BACK: 0x0408,
	CULL_FACE: 0x0B44,
	BLEND: 0x0BE2,
	DITHER: 0x0BD0,
	STENCIL_TEST: 0x0B90,
	DEPTH_TEST: 0x0B71,
	SCISSOR_TEST: 0x0C11,
	POLYGON_OFFSET_FILL: 0x8037,
	SAMPLE_ALPHA_TO_COVERAGE: 0x809E,
	SAMPLE_COVERAGE: 0x80A0,
	NO_ERROR: 0,
	INVALID_ENUM: 0x0500,
	INVALID_VALUE: 0x0501,
	INVALID_OPERATION: 0x0502,
	OUT_OF_MEMORY: 0x0505,
	CW: 0x0900,
	CCW: 0x0901,
	LINE_WIDTH: 0x0B21,
	ALIASED_POINT_SIZE_RANGE: 0x846D,
	ALIASED_LINE_WIDTH_RANGE: 0x846E,
	CULL_FACE_MODE: 0x0B45,
	FRONT_FACE: 0x0B46,
	DEPTH_RANGE: 0x0B70,
	DEPTH_WRITEMASK: 0x0B72,
	DEPTH_CLEAR_VALUE: 0x0B73,
	DEPTH_FUNC: 0x0B74,
	STENCIL_CLEAR_VALUE: 0x0B91,
	STENCIL_FUNC: 0x0B92,
	STENCIL_FAIL: 0x0B94,
	STENCIL_PASS_DEPTH_FAIL: 0x0B95,
	STENCIL_PASS_DEPTH_PASS: 0x0B96,
	STENCIL_REF: 0x0B97,
	STENCIL_VALUE_MASK: 0x0B93,
	STENCIL_WRITEMASK: 0x0B98,
	STENCIL_BACK_FUNC: 0x8800,
	STENCIL_BACK_FAIL: 0x8801,
	STENCIL_BACK_PASS_DEPTH_FAIL: 0x8802,
	STENCIL_BACK_PASS_DEPTH_PASS: 0x8803,
	STENCIL_BACK_REF: 0x8CA3,
	STENCIL_BACK_VALUE_MASK: 0x8CA4,
	STENCIL_BACK_WRITEMASK: 0x8CA5,
	VIEWPORT: 0x0BA2,
	SCISSOR_BOX: 0x0C10,
	COLOR_CLEAR_VALUE: 0x0C22,
	COLOR_WRITEMASK: 0x0C23,
	UNPACK_ALIGNMENT: 0x0CF5,
	PACK_ALIGNMENT: 0x0D05,
	MAX_TEXTURE_SIZE: 0x0D33,
	MAX_VIEWPORT_DIMS: 0x0D3A,
	SUBPIXEL_BITS: 0x0D50,
	RED_BITS: 0x0D52,
	GREEN_BITS: 0x0D53,
	BLUE_BITS: 0x0D54,
	ALPHA_BITS: 0x0D55,
	DEPTH_BITS: 0x0D56,
	STENCIL_BITS: 0x0D57,
	POLYGON_OFFSET_UNITS: 0x2A00,
	POLYGON_OFFSET_FACTOR: 0x8038,
	TEXTURE_BINDING_2D: 0x8069,
	SAMPLE_BUFFERS: 0x80A8,
	SAMPLES: 0x80A9,
	SAMPLE_COVERAGE_VALUE: 0x80AA,
	SAMPLE_COVERAGE_INVERT: 0x80AB,
	COMPRESSED_TEXTURE_FORMATS: 0x86A3,
	DONT_CARE: 0x1100,
	FASTEST: 0x1101,
	NICEST: 0x1102,
	GENERATE_MIPMAP_HINT: 0x8192,
	BYTE: 0x1400,
	UNSIGNED_BYTE: 0x1401,
	SHORT: 0x1402,
	UNSIGNED_SHORT: 0x1403,
	INT: 0x1404,
	UNSIGNED_INT: 0x1405,
	FLOAT: 0x1406,
	DEPTH_COMPONENT: 0x1902,
	ALPHA: 0x1906,
	RGB: 0x1907,
	RGBA: 0x1908,
	LUMINANCE: 0x1909,
	LUMINANCE_ALPHA: 0x190A,
	UNSIGNED_SHORT_4_4_4_4: 0x8033,
	UNSIGNED_SHORT_5_5_5_1: 0x8034,
	UNSIGNED_SHORT_5_6_5: 0x8363,
	FRAGMENT_SHADER: 0x8B30,
	VERTEX_SHADER: 0x8B31,
	MAX_VERTEX_ATTRIBS: 0x8869,
	MAX_VERTEX_UNIFORM_VECTORS: 0x8DFB,
	MAX_VARYING_VECTORS: 0x8DFC,
	MAX_COMBINED_TEXTURE_IMAGE_UNITS: 0x8B4D,
	MAX_VERTEX_TEXTURE_IMAGE_UNITS: 0x8B4C,
	MAX_TEXTURE_IMAGE_UNITS: 0x8872,
	MAX_FRAGMENT_UNIFORM_VECTORS: 0x8DFD,
	SHADER_TYPE: 0x8B4F,
	DELETE_STATUS: 0x8B80,
	LINK_STATUS: 0x8B82,
	VALIDATE_STATUS: 0x8B83,
	ATTACHED_SHADERS: 0x8B85,
	ACTIVE_UNIFORMS: 0x8B86,
	ACTIVE_ATTRIBUTES: 0x8B89,
	SHADING_LANGUAGE_VERSION: 0x8B8C,
	CURRENT_PROGRAM: 0x8B8D,
	NEVER: 0x0200,
	LESS: 0x0201,
	EQUAL: 0x0202,
	LEQUAL: 0x0203,
	GREATER: 0x0204,
	NOTEQUAL: 0x0205,
	GEQUAL: 0x0206,
	ALWAYS: 0x0207,
	KEEP: 0x1E00,
	REPLACE: 0x1E01,
	INCR: 0x1E02,
	DECR: 0x1E03,
	INVERT: 0x150A,
	INCR_WRAP: 0x8507,
	DECR_WRAP: 0x8508,
	VENDOR: 0x1F00,
	RENDERER: 0x1F01,
	VERSION: 0x1F02,
	NEAREST: 0x2600,
	LINEAR: 0x2601,
	NEAREST_MIPMAP_NEAREST: 0x2700,
	LINEAR_MIPMAP_NEAREST: 0x2701,
	NEAREST_MIPMAP_LINEAR: 0x2702,
	LINEAR_MIPMAP_LINEAR: 0x2703,
	TEXTURE_MAG_FILTER: 0x2800,
	TEXTURE_MIN_FILTER: 0x2801,
	TEXTURE_WRAP_S: 0x2802,
	TEXTURE_WRAP_T: 0x2803,
	TEXTURE_2D: 0x0DE1,
	TEXTURE: 0x1702,
	TEXTURE_CUBE_MAP: 0x8513,
	TEXTURE_BINDING_CUBE_MAP: 0x8514,
	TEXTURE_CUBE_MAP_POSITIVE_X: 0x8515,
	TEXTURE_CUBE_MAP_NEGATIVE_X: 0x8516,
	TEXTURE_CUBE_MAP_POSITIVE_Y: 0x8517,
	TEXTURE_CUBE_MAP_NEGATIVE_Y: 0x8518,
	TEXTURE_CUBE_MAP_POSITIVE_Z: 0x8519,
	TEXTURE_CUBE_MAP_NEGATIVE_Z: 0x851A,
	MAX_CUBE_MAP_TEXTURE_SIZE: 0x851C,
	TEXTURE0: 0x84C0,
	TEXTURE1: 0x84C1,
	TEXTURE2: 0x84C2,
	TEXTURE3: 0x84C3,
	TEXTURE4: 0x84C4,
	TEXTURE5: 0x84C5,
	TEXTURE6: 0x84C6,
	TEXTURE7: 0x84C7,
	TEXTURE8: 0x84C8,
	TEXTURE9: 0x84C9,
	TEXTURE10: 0x84CA,
	TEXTURE11: 0x84CB,
	TEXTURE12: 0x84CC,
	TEXTURE13: 0x84CD,
	TEXTURE14: 0x84CE,
	TEXTURE15: 0x84CF,
	TEXTURE16: 0x84D0,
	TEXTURE17: 0x84D1,
	TEXTURE18: 0x84D2,
	TEXTURE19: 0x84D3,
	TEXTURE20: 0x84D4,
	TEXTURE21: 0x84D5,
	TEXTURE22: 0x84D6,
	TEXTURE23: 0x84D7,
	TEXTURE24: 0x84D8,
	TEXTURE25: 0x84D9,
	TEXTURE26: 0x84DA,
	TEXTURE27: 0x84DB,
	TEXTURE28: 0x84DC,
	TEXTURE29: 0x84DD,
	TEXTURE30: 0x84DE,
	TEXTURE31: 0x84DF,
	ACTIVE_TEXTURE: 0x84E0,
	REPEAT: 0x2901,
	CLAMP_TO_EDGE: 0x812F,
	MIRRORED_REPEAT: 0x8370,
	FLOAT_VEC2: 0x8B50,
	FLOAT_VEC3: 0x8B51,
	FLOAT_VEC4: 0x8B52,
	INT_VEC2: 0x8B53,
	INT_VEC3: 0x8B54,
	INT_VEC4: 0x8B55,
	BOOL: 0x8B56,
	BOOL_VEC2: 0x8B57,
	BOOL_VEC3: 0x8B58,
	BOOL_VEC4: 0x8B59,
	FLOAT_MAT2: 0x8B5A,
	FLOAT_MAT3: 0x8B5B,
	FLOAT_MAT4: 0x8B5C,
	SAMPLER_2D: 0x8B5E,
	SAMPLER_CUBE: 0x8B60,
	LOW_FLOAT: 0x8DF0,
	MEDIUM_FLOAT: 0x8DF1,
	HIGH_FLOAT: 0x8DF2,
	LOW_INT: 0x8DF3,
	MEDIUM_INT: 0x8DF4,
	HIGH_INT: 0x8DF5,
	FRAMEBUFFER: 0x8D40,
	RENDERBUFFER: 0x8D41,
	RGBA4: 0x8056,
	RGB5_A1: 0x8057,
	RGB565: 0x8D62,
	DEPTH_COMPONENT16: 0x81A5,
	STENCIL_INDEX8: 0x8D48,
	DEPTH_STENCIL: 0x84F9,
	RENDERBUFFER_WIDTH: 0x8D42,
	RENDERBUFFER_HEIGHT: 0x8D43,
	RENDERBUFFER_INTERNAL_FORMAT: 0x8D44,
	RENDERBUFFER_RED_SIZE: 0x8D50,
	RENDERBUFFER_GREEN_SIZE: 0x8D51,
	RENDERBUFFER_BLUE_SIZE: 0x8D52,
	RENDERBUFFER_ALPHA_SIZE: 0x8D53,
	RENDERBUFFER_DEPTH_SIZE: 0x8D54,
	RENDERBUFFER_STENCIL_SIZE: 0x8D55,
	FRAMEBUFFER_ATTACHMENT_OBJECT_TYPE: 0x8CD0,
	FRAMEBUFFER_ATTACHMENT_OBJECT_NAME: 0x8CD1,
	FRAMEBUFFER_ATTACHMENT_TEXTURE_LEVEL: 0x8CD2,
	FRAMEBUFFER_ATTACHMENT_TEXTURE_CUBE_MAP_FACE: 0x8CD3,
	COLOR_ATTACHMENT0: 0x8CE0,
	DEPTH_ATTACHMENT: 0x8D00,
	STENCIL_ATTACHMENT: 0x8D20,
	DEPTH_STENCIL_ATTACHMENT: 0x821A,
	NONE: 0,
	FRAMEBUFFER_COMPLETE: 0x8CD5,
	FRAMEBUFFER_INCOMPLETE_ATTACHMENT: 0x8CD6,
	FRAMEBUFFER_INCOMPLETE_MISSING_ATTACHMENT: 0x8CD7,
	FRAMEBUFFER_INCOMPLETE_DIMENSIONS: 0x8CD9,
	FRAMEBUFFER_UNSUPPORTED: 0x8CDD,
	FRAMEBUFFER_BINDING: 0x8CA6,
	RENDERBUFFER_BINDING: 0x8CA7,
	MAX_RENDERBUFFER_SIZE: 0x84E8,
	INVALID_FRAMEBUFFER_OPERATION: 0x0506,
	UNPACK_FLIP_Y_WEBGL: 0x9240,
	UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
	CONTEXT_LOST_WEBGL: 0x9242,
	UNPACK_COLORSPACE_CONVERSION_WEBGL: 0x9243,
	BROWSER_DEFAULT_WEBGL: 0x9244,
	COMPILE_STATUS: 0x8B81,
}

function normalizeContextType(type) {
	const contextType = String(type).toLowerCase()
	return contextType === 'experimental-webgl' ? 'webgl' : contextType
}

function setWebGLCapabilities(bridgeId, capabilities) {
	if (!bridgeId || !capabilities) {
		return
	}
	webglCapabilitiesByBridge.set(bridgeId, capabilities)
}

function getWebGLCapabilities(bridgeId) {
	return webglCapabilitiesByBridge.get(bridgeId) || null
}

function getContextCapabilities(capabilities, contextType) {
	if (!capabilities) {
		return null
	}
	return capabilities[normalizeContextType(contextType)] || null
}

function deserializeCanvasValue(value) {
	if (value === null || value === undefined) {
		return value
	}
	if (Array.isArray(value)) {
		return value.map(item => deserializeCanvasValue(item))
	}
	if (typeof value !== 'object') {
		return value
	}
	if (value.__canvasTypedArray && value.base64 !== undefined) {
		const buffer = base64ToArrayBuffer(value.base64)
		const Ctor = globalThis[value.__canvasTypedArray]
		return typeof Ctor === 'function' ? new Ctor(buffer) : new Uint8Array(buffer)
	}
	if (value.__canvasTypedArray) {
		if (value.__canvasTypedArray === 'DataView') {
			return new DataView(new Uint8Array(value.data || []).buffer)
		}
		const Ctor = globalThis[value.__canvasTypedArray]
		if (typeof Ctor === 'function') {
			return new Ctor(value.data || [])
		}
		return value.data || []
	}
	if (value.__canvasImageData) {
		return createCanvasImageData(value.width, value.height, new Uint8ClampedArray(value.data || []))
	}
	const result = {}
	for (const [key, item] of Object.entries(value)) {
		result[key] = deserializeCanvasValue(item)
	}
	return result
}

message.on('canvasCapabilities', ({ bridgeId, capabilities }) => {
	setWebGLCapabilities(bridgeId, capabilities)
})

message.on('resourceLoaded', ({ bridgeId, canvasCapabilities }) => {
	setWebGLCapabilities(bridgeId, canvasCapabilities)
})

message.on('pageUnload', ({ bridgeId }) => {
	disposeCanvasNodes(bridgeId)
})

message.on('canvasContextEvent', (event) => {
	for (const canvas of canvasNodesByBridge.get(event.bridgeId) || []) {
		if (canvas.nodeId === event.nodeId && !canvas.disposed) canvas.handleContextEvent(event)
	}
})

let canvasResourceSerial = 1
let canvasRafSerial = 1

function getCurrentBridgeId() {
	const pageInfo = router.getPageInfo()
	return pageInfo?.bridgeId || pageInfo?.id || ''
}

function assertCanvasBitmapSize(width, height, options) {
	const error = canvasPixelBudgetError(width, height, options)
	if (error) throw new RangeError(error)
}

class CanvasImageDataValue {
	constructor(data, width, height) {
		this.data = data
		this.width = width
		this.height = height
		Object.defineProperty(this, '__diminaCanvasImageData', { value: true })
	}

	get [Symbol.toStringTag]() {
		return 'ImageData'
	}
}

function createCanvasImageData(width, height, data) {
	// Canvas 2D 以尺寸绝对值创建 ImageData；负值表示相反方向，返回对象本身的宽高仍为正数。
	const normalizedWidth = Math.abs(Math.trunc(Number(width)))
	const normalizedHeight = Math.abs(Math.trunc(Number(height)))
	assertCanvasBitmapSize(normalizedWidth, normalizedHeight)
	const pixels = data instanceof Uint8ClampedArray
		? data
		: new Uint8ClampedArray(data || normalizedWidth * normalizedHeight * 4)
	if (pixels.length !== normalizedWidth * normalizedHeight * 4) {
		throw new RangeError('ImageData data length does not match its dimensions')
	}
	if (typeof globalThis.ImageData === 'function') {
		try {
			return new globalThis.ImageData(pixels, normalizedWidth, normalizedHeight)
		}
		catch {
			// QuickJS and older WebViews may expose an incomplete ImageData constructor.
		}
	}
	return new CanvasImageDataValue(pixels, normalizedWidth, normalizedHeight)
}

function sendCanvasMessage(bridgeId, name, params) {
	message.send({
		type: 'invokeAPI',
		target: 'render',
		body: {
			bridgeId,
			name,
			params,
		},
	})
}

function scheduleMicrotask(fn) {
	Promise.resolve().then(fn)
}

function isPlainObject(value) {
	return Object.prototype.toString.call(value) === '[object Object]'
}

function serializeTypedArray(value, bridgeId) {
	if (typeof ArrayBuffer === 'undefined' || !ArrayBuffer.isView(value)) {
		return null
	}
	if (globalThis.DiminaServiceBridge?.canvasSyncSupported === true && value.byteLength >= 1024) {
		const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
		const encode = globalThis.DiminaServiceBridge?.encodeCanvasArrayBuffer
		if (typeof encode === 'function' && getWebGLCapabilities(bridgeId)?.typedArrayEncodings?.includes('rle32-v1')) {
			// The native codec synchronously returns owned data. A complete view
			// already names its exact input; partial/shared views still need a copy.
			const buffer = bytes.buffer instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
				? bytes.buffer : bytes.slice().buffer
			const encoded = globalThis.DiminaServiceBridge.canvasBinarySupported === true ? encode(buffer, bridgeId) : encode(buffer)
			return { __canvasTypedArray: value.constructor.name, ...encoded }
		}
		return { __canvasTypedArray: value.constructor.name, base64: arrayBufferToBase64(bytes.slice().buffer) }
	}
	if (value instanceof DataView) {
		return {
			__canvasTypedArray: 'DataView',
			data: Array.from(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)),
		}
	}
	return {
		__canvasTypedArray: value.constructor.name,
		data: Array.from(value),
	}
}

function serializeCanvasArg(value, bridgeId) {
	if (value === null || value === undefined) {
		return value
	}

	if (value.__canvasResourceId) {
		return { __canvasResourceId: value.__canvasResourceId }
	}

	if (value.__diminaCanvasNode) {
		return { __canvasNodeId: value.nodeId }
	}

	if (value.__diminaCanvasImageData
		|| (Object.prototype.toString.call(value) === '[object ImageData]'
			&& value.data instanceof Uint8ClampedArray)) {
		assertCanvasBitmapSize(value.width, value.height, { transferable: true })
		return {
			__canvasImageData: true,
			width: value.width,
			height: value.height,
			data: Array.from(value.data),
		}
	}

	const typedArray = serializeTypedArray(value, bridgeId)
	if (typedArray) {
		return typedArray
	}

	if (typeof ArrayBuffer !== 'undefined' && value instanceof ArrayBuffer) {
		return {
			__canvasArrayBuffer: true,
			data: Array.from(new Uint8Array(value)),
		}
	}

	if (Array.isArray(value)) {
		return value.map(item => serializeCanvasArg(item, bridgeId))
	}

	if (isPlainObject(value)) {
		const result = {}
		for (const [key, item] of Object.entries(value)) {
			result[key] = serializeCanvasArg(item, bridgeId)
		}
		return result
	}

	return value
}

function serializeCanvasArgs(args, bridgeId) {
	return Array.from(args).map(arg => serializeCanvasArg(arg, bridgeId))
}

function makeResourceId(prefix = 'canvas_resource') {
	return `${prefix}_${uuid()}`
}

class CanvasResource {
	constructor(canvas, resourceId, resourceType = 'resource', metadata = {}) {
		this.__canvasResourceId = resourceId
		this.__canvasProxyValue = canvasResourceSerial++
		this.canvas = canvas
		this.resourceType = resourceType
		this.metadata = metadata
		this.deleted = false

		return new Proxy(this, {
			get(target, prop) {
				if (prop in target) {
					const value = target[prop]
					return typeof value === 'function' ? value.bind(target) : value
				}
				if (typeof prop === 'symbol' || prop === 'then') {
					return undefined
				}
				return (...args) => {
					target.canvas.enqueueOperation({
						op: 'resourceCall',
						resourceId,
						method: prop,
						args: serializeCanvasArgs(args),
					})
				}
			},
		})
	}

	valueOf() {
		return this.__canvasProxyValue
	}

	toString() {
		return String(this.__canvasProxyValue)
	}

	markDeleted() {
		this.deleted = true
	}

	updateMetadata(patch = {}) {
		Object.assign(this.metadata, patch)
	}
}

class CanvasImage {
	constructor(canvas, imageId) {
		this.__canvasResourceId = imageId
		this.canvas = canvas
		this.imageId = imageId
		this.onload = null
		this.onerror = null
		this.width = 0
		this.height = 0
		this._src = ''
		this._pendingCallback = null

		this.canvas.enqueueOperation({
			op: 'createImage',
			imageId,
		})
	}

	get src() {
		return this._src
	}

	set src(value) {
		this._src = value
		this.canvas.removeCallback(this._pendingCallback)
		const callbackId = this.canvas.storeCallback((outcome = {}) => {
			if (this._pendingCallback === callbackId) this._pendingCallback = null
			const event = outcome.value || {}
			if (outcome.ok) {
				this.width = event.width || this.width
				this.height = event.height || this.height
				if (isFunction(this.onload)) this.onload(event)
			}
			else if (isFunction(this.onerror)) {
				this.onerror(event)
			}
		})
		this._pendingCallback = callbackId

		try {
			this.canvas.enqueueOperation({
				op: 'imageSetSrc',
				imageId: this.imageId,
				src: value,
				callback: callbackId,
			})
		}
		catch (error) {
			this.canvas.removeCallback(callbackId, error)
			this._pendingCallback = null
			throw error
		}
	}
}

const INVALID_CANVAS_2D_STATE = Symbol('invalid canvas 2d state')
const CANVAS_2D_ENUM_VALUES = {
	direction: new Set(['inherit', 'ltr', 'rtl']),
	fontKerning: new Set(['auto', 'normal', 'none']),
	fontStretch: new Set([
		'ultra-condensed', 'extra-condensed', 'condensed', 'semi-condensed', 'normal',
		'semi-expanded', 'expanded', 'extra-expanded', 'ultra-expanded',
	]),
	fontVariantCaps: new Set([
		'normal', 'small-caps', 'all-small-caps', 'petite-caps', 'all-petite-caps', 'unicase', 'titling-caps',
	]),
	globalCompositeOperation: new Set([
		'source-over', 'source-in', 'source-out', 'source-atop',
		'destination-over', 'destination-in', 'destination-out', 'destination-atop',
		'lighter', 'copy', 'xor', 'multiply', 'screen', 'overlay', 'darken', 'lighten',
		'color-dodge', 'color-burn', 'hard-light', 'soft-light', 'difference', 'exclusion',
		'hue', 'saturation', 'color', 'luminosity', 'plus-lighter',
	]),
	imageSmoothingQuality: new Set(['low', 'medium', 'high']),
	lineCap: new Set(['butt', 'round', 'square']),
	lineJoin: new Set(['round', 'bevel', 'miter']),
	textAlign: new Set(['start', 'end', 'left', 'right', 'center']),
	textBaseline: new Set(['top', 'hanging', 'middle', 'alphabetic', 'ideographic', 'bottom']),
	textRendering: new Set(['auto', 'optimizeSpeed', 'optimizeLegibility', 'geometricPrecision']),
}
const CANVAS_2D_POSITIVE_NUMBERS = new Set(['lineWidth', 'miterLimit'])
const CANVAS_2D_NON_NEGATIVE_NUMBERS = new Set(['shadowBlur'])
const CANVAS_2D_FINITE_NUMBERS = new Set(['lineDashOffset', 'shadowOffsetX', 'shadowOffsetY'])
const CANVAS_SYSTEM_COLORS = new Set([
	'accentcolor', 'accentcolortext', 'activetext', 'buttonborder', 'buttonface', 'buttontext',
	'canvas', 'canvastext', 'field', 'fieldtext', 'graytext', 'highlight', 'highlighttext',
	'linktext', 'mark', 'marktext', 'selecteditem', 'selecteditemtext', 'visitedtext',
])
const CSS_SYSTEM_FONTS = new Set(['caption', 'icon', 'menu', 'message-box', 'small-caption', 'status-bar'])
const CSS_NUMBER = '[-+]?(?:\\d*\\.?\\d+)(?:[eE][-+]?\\d+)?'
const CSS_LENGTH_UNIT = '(?:%|cap|ch|cm|dvh|dvw|em|ex|ic|in|lh|mm|pc|pt|px|q|rcap|rch|rem|rex|ric|rlh|svh|svw|vmax|vmin|vh|vi|vb|vw)'
const CSS_FONT_SIZE = new RegExp(`(?:^|\\s)(?:(?:xx?-small|small|medium|large|xx?-large|xxx-large|smaller|larger)|${CSS_NUMBER}${CSS_LENGTH_UNIT})(?:\\s*\\/[^\\s]+)?\\s+.+$`, 'i')
const CSS_SPACING = new RegExp(`^(?:normal|0|${CSS_NUMBER}${CSS_LENGTH_UNIT})$`, 'i')
const CSS_PLAUSIBLE_LENGTH = new RegExp(`^${CSS_NUMBER}[a-z%]*$`, 'i')

function isEscapedAt(value, index) {
	let slashCount = 0
	for (let cursor = index - 1; cursor >= 0 && value[cursor] === '\\'; cursor--) slashCount++
	return slashCount % 2 === 1
}

function balancedCSSFunctionEnd(value, openIndex) {
	let depth = 1
	let quote = ''
	for (let index = openIndex + 1; index < value.length; index++) {
		const char = value[index]
		if (quote) {
			if (char === quote && !isEscapedAt(value, index)) quote = ''
			continue
		}
		if (char === '"' || char === "'") quote = char
		else if (char === '(') depth++
		else if (char === ')' && --depth === 0) return index + 1
	}
	return -1
}

function hasBalancedCSSSyntax(value) {
	let depth = 0
	let quote = ''
	for (let index = 0; index < value.length; index++) {
		const char = value[index]
		if (quote) {
			if (char === quote && !isEscapedAt(value, index)) quote = ''
			continue
		}
		if (char === '"' || char === "'") quote = char
		else if (char === '(') depth++
		else if (char === ')' && --depth < 0) return false
	}
	return depth === 0 && !quote
}

function containsUnquotedCSSVar(value) {
	let quote = ''
	for (let index = 0; index < value.length; index++) {
		const char = value[index]
		if (quote) {
			if (char === quote && !isEscapedAt(value, index)) quote = ''
			continue
		}
		if (char === '"' || char === "'") quote = char
		else if (/^var\s*\(/i.test(value.slice(index))) return true
	}
	return false
}

function isCanvasColor(value) {
	if (typeof value !== 'string') return false
	const normalized = value.trim()
	if (!normalized || normalized.includes('\0') || containsUnquotedCSSVar(normalized)) return false
	const lower = normalized.toLowerCase()
	if (lower === 'transparent' || lower === 'currentcolor'
		|| Object.prototype.hasOwnProperty.call(colorNames, lower)
		|| CANVAS_SYSTEM_COLORS.has(lower)) return true
	if (/^#[\da-f]{3,4}(?:[\da-f]{3,4})?$/i.test(normalized)) return true
	return normalized.includes('(') && hasBalancedCSSSyntax(normalized)
}

function normalizeCanvasCSSState(prop, value) {
	const normalized = String(value).trim()
	if (!normalized || normalized.includes('\0') || containsUnquotedCSSVar(normalized)) {
		return INVALID_CANVAS_2D_STATE
	}
	if (prop === 'font') {
		let plausible = CSS_SYSTEM_FONTS.has(normalized.toLowerCase()) || CSS_FONT_SIZE.test(normalized)
		for (const match of normalized.matchAll(/\b(calc|clamp|max|min)\s*\(/gi)) {
			const openIndex = match.index + match[0].lastIndexOf('(')
			const end = balancedCSSFunctionEnd(normalized, openIndex)
			if (end > 0 && /^(?:\s*\/[^\s]+)?\s+.+$/.test(normalized.slice(end))) plausible = true
		}
		plausible ||= hasBalancedCSSSyntax(normalized) && /\s/.test(normalized)
		return plausible
			? normalized
			: INVALID_CANVAS_2D_STATE
	}
	if (prop === 'filter') {
		return normalized === 'none' || (normalized.includes('(') && hasBalancedCSSSyntax(normalized))
			? normalized
			: INVALID_CANVAS_2D_STATE
	}
	return CSS_SPACING.test(normalized)
		|| CSS_PLAUSIBLE_LENGTH.test(normalized)
		|| (normalized.includes('(') && hasBalancedCSSSyntax(normalized))
		? normalized
		: INVALID_CANVAS_2D_STATE
}

function normalizeCanvas2DState(prop, value) {
	if (prop === 'globalCompositeOperation' && String(value) === 'normal') return 'source-over'
	if (CANVAS_2D_ENUM_VALUES[prop]) {
		const normalized = String(value)
		return CANVAS_2D_ENUM_VALUES[prop].has(normalized) ? normalized : INVALID_CANVAS_2D_STATE
	}
	if (CANVAS_2D_POSITIVE_NUMBERS.has(prop)) {
		const normalized = Number(value)
		return Number.isFinite(normalized) && normalized > 0 ? normalized : INVALID_CANVAS_2D_STATE
	}
	if (CANVAS_2D_NON_NEGATIVE_NUMBERS.has(prop)) {
		const normalized = Number(value)
		return Number.isFinite(normalized) && normalized >= 0 ? normalized : INVALID_CANVAS_2D_STATE
	}
	if (CANVAS_2D_FINITE_NUMBERS.has(prop)) {
		const normalized = Number(value)
		return Number.isFinite(normalized) ? normalized : INVALID_CANVAS_2D_STATE
	}
	if (prop === 'globalAlpha') {
		const normalized = Number(value)
		return Number.isFinite(normalized) && normalized >= 0 && normalized <= 1
			? normalized
			: INVALID_CANVAS_2D_STATE
	}
	if (prop === 'imageSmoothingEnabled') return Boolean(value)
	if (['font', 'filter', 'letterSpacing', 'wordSpacing'].includes(prop)) return normalizeCanvasCSSState(prop, value)
	if (prop === 'shadowColor') return isCanvasColor(value) ? value : INVALID_CANVAS_2D_STATE
	if (prop === 'fillStyle' || prop === 'strokeStyle') {
		return (typeof value === 'string' && isCanvasColor(value)) || value?.__canvasResourceId
			? value
			: INVALID_CANVAS_2D_STATE
	}
	return value
}

const CANVAS_2D_DEFAULT_STATE = Object.freeze({
	direction: 'inherit',
	fillStyle: '#000000',
	filter: 'none',
	font: '10px sans-serif',
	fontKerning: 'auto',
	fontStretch: 'normal',
	fontVariantCaps: 'normal',
	globalAlpha: 1,
	globalCompositeOperation: 'source-over',
	imageSmoothingEnabled: true,
	imageSmoothingQuality: 'low',
	letterSpacing: '0px',
	lineCap: 'butt',
	lineDashOffset: 0,
	lineJoin: 'miter',
	lineWidth: 1,
	miterLimit: 10,
	shadowBlur: 0,
	shadowColor: 'rgba(0, 0, 0, 0)',
	shadowOffsetX: 0,
	shadowOffsetY: 0,
	strokeStyle: '#000000',
	textAlign: 'start',
	textBaseline: 'alphabetic',
	textRendering: 'auto',
	wordSpacing: '0px',
})

class CanvasRenderingContext2DProxy {
	constructor(canvas, contextId) {
		this.canvas = canvas
		this.contextId = contextId
		this.measureContext = undefined
		this.stateSequences = Object.create(null)
		this.state = { ...CANVAS_2D_DEFAULT_STATE }
		this.confirmedState = { ...CANVAS_2D_DEFAULT_STATE }
		this.confirmedStateSequences = Object.create(null)
		this.stateStack = []

		return new Proxy(this, {
			get(target, prop) {
				if (prop in target) return typeof target[prop] === 'function' ? target[prop].bind(target) : target[prop]
				if (prop in target.state) return target.state[prop]
				if (typeof prop === 'symbol') return undefined
				return (...args) => target.call(prop, args)
			},
			set(target, prop, value) {
				if (typeof prop === 'symbol') return Reflect.set(target, prop, value)
				if (!(prop in target.state)) return Reflect.set(target, prop, value)
				const previousValue = target.confirmedState[prop]
				const normalized = normalizeCanvas2DState(prop, value)
				if (normalized === INVALID_CANVAS_2D_STATE) return true
				target.state[prop] = normalized
				const sequence = (target.stateSequences[prop] || 0) + 1
				target.stateSequences[prop] = sequence
				target.canvas.enqueueOperation({
					op: 'contextSetProperty',
					contextId,
					prop,
					value: serializeCanvasArg(normalized),
					previousValue: serializeCanvasArg(previousValue),
					feedback: 'state',
					sequence,
				})
				return true
			},
		})
	}

	applyFeedback(feedback = {}) {
		for (const update of feedback.state || []) {
			const value = deserializeCanvasValue(update.value)
			if ((this.confirmedStateSequences[update.prop] || 0) <= update.sequence) {
				this.confirmedState[update.prop] = value
				this.confirmedStateSequences[update.prop] = update.sequence
			}
			if (this.stateSequences[update.prop] === update.sequence) this.state[update.prop] = value
			for (const frame of this.stateStack) {
				if (frame.sequences[update.prop] === update.sequence) frame.state[update.prop] = value
			}
		}
	}

	stateSequenceSnapshot() {
		return Object.fromEntries(Object.keys(this.state).map(prop => [prop, this.stateSequences[prop] || 0]))
	}

	replaceState(state, { clearStack = false } = {}) {
		for (const prop of Object.keys(this.state)) {
			this.stateSequences[prop] = (this.stateSequences[prop] || 0) + 1
		}
		this.state = { ...state }
		if (clearStack) this.stateStack = []
	}

	restoreState(frame) {
		const changedSequences = Object.create(null)
		for (const prop of Object.keys(this.state)) {
			if (Object.is(this.state[prop], frame.state[prop])) continue
			const sequence = Math.max(this.stateSequences[prop] || 0, frame.sequences[prop] || 0) + 1
			this.stateSequences[prop] = sequence
			changedSequences[prop] = sequence
		}
		this.state = { ...frame.state }
		return changedSequences
	}

	resetStateForBitmapResize() {
		this.replaceState(CANVAS_2D_DEFAULT_STATE, { clearStack: true })
		this.confirmedState = { ...CANVAS_2D_DEFAULT_STATE }
		this.confirmedStateSequences = { ...this.stateSequenceSnapshot() }
		return this.stateSequenceSnapshot()
	}

	getImageData(x, y, width, height) {
		return this.canvas.getImageData({ contextId: this.contextId, x, y, width, height })
	}

	toDataURL(type, quality) {
		return this.canvas.toDataURL(type, quality)
	}

	call(method, args) {
		let stateSequences
		if (method === 'save') {
			this.stateStack.push({ state: { ...this.state }, sequences: this.stateSequenceSnapshot() })
		}
		else if (method === 'restore' && this.stateStack.length > 0) {
			stateSequences = this.restoreState(this.stateStack.pop())
		}
		else if (method === 'reset') stateSequences = this.resetStateForBitmapResize()

		if (method === 'measureText') {
			this.measureContext ??= createMeasureContext()
			const fontSize = parseFont(this.state.font)?.fontSize || 10
			return { width: measureTextWidth(this.measureContext, args[0], this.state.font, fontSize) }
		}

		if (method === 'createImageData') {
			if (args.length === 1 && args[0]?.data instanceof Uint8ClampedArray) {
				return createCanvasImageData(args[0].width, args[0].height)
			}
			return createCanvasImageData(args[0], args[1])
		}

		const resultId = CANVAS_2D_RESOURCE_METHODS.has(method) ? makeResourceId() : undefined
		this.canvas.enqueueOperation({
			op: 'contextCall',
			contextId: this.contextId,
			method,
			args: serializeCanvasArgs(args),
			resultId,
			feedback: stateSequences && Object.keys(stateSequences).length > 0 ? 'stateSnapshot' : undefined,
			stateSequences,
		})

		if (resultId) return new CanvasResource(this.canvas, resultId)
	}
}

class WebGLExtensionProxy {
	constructor(context, name, extensionId, descriptor = {}) {
		this.context = context
		this.name = name
		this.__canvasResourceId = extensionId
		this.constants = descriptor.constants || {}
		this.methods = descriptor.methods

		return new Proxy(this, {
			get(target, prop) {
				if (prop in target) {
					const value = target[prop]
					return typeof value === 'function' ? value.bind(target) : value
				}
				if (Object.prototype.hasOwnProperty.call(target.constants, prop)) {
					return target.constants[prop]
				}
				if (typeof prop === 'symbol' || (target.methods && !target.methods.includes(prop))) {
					return undefined
				}
				return (...args) => target.call(prop, args)
			},
		})
	}

	call(method, args) {
		const synchronous = this.context.canvas.supportsSyncQueries
		const query = method.startsWith('get') || method.startsWith('is')
		const key = query ? `${this.__canvasResourceId}:${this.context.queryKey(method, args)}` : undefined
		let result
		let resultId
		if (method.startsWith('create')) {
			resultId = makeResourceId('webgl_extension_resource')
			result = new CanvasResource(this.context.canvas, resultId, `${this.name}:${method}`)
			this.context.resources.set(resultId, result)
		}
		else if (method.startsWith('delete') && args[0]?.markDeleted) {
			args[0].markDeleted()
		}

		this.context.canvas.enqueueOperation({
			op: 'extensionCall',
			contextId: this.context.contextId,
			extensionId: this.__canvasResourceId,
			method,
			args: serializeCanvasArgs(args),
			resultId,
			key,
			binary: synchronous,
			feedback: resultId && synchronous ? 'resource' : undefined,
		})
		if (synchronous && (query || resultId)) {
			this.context.canvas.flushOperationsSync()
			if (query) {
				return this.context.readQueryResult(key, method)
			}
			if (!result.metadata.created) {
				this.context.resources.delete(resultId)
				return null
			}
		}
		if (query) {
			if (this.context.queryResults.has(key)) return this.context.queryResults.get(key)
			if (method.startsWith('is')) return args[0] instanceof CanvasResource
				&& args[0].resourceType === `${this.name}:create${method.slice(2)}` && !args[0].deleted
			return null
		}
		return result
	}
}

class WebGLRenderingContextProxy {
	constructor(canvas, contextId, contextType, attributes, capabilities) {
		this.canvas = canvas
		this.contextId = contextId
		this.contextType = contextType
		this.requestedAttributes = {
			...WEBGL_DEFAULT_CONTEXT_ATTRIBUTES,
			...(isPlainObject(attributes) ? attributes : {}),
		}
		this.capabilities = null
		this.resources = new Map()
		this.retiredBufferResources = new RetiredBufferReferences(this.canvas.supportsSyncQueries && contextType === 'webgl')
		this.pendingBufferCreations = new Set()
		this.extensions = new Map()
		this.properties = new Map()
		this.state = new Map()
		this.enabledCapabilities = new Set()
		this.errors = []
		this.queryResults = new Map()
		this.queryErrors = new Map()
		this.stateSnapshot = null
		this.contextLost = false
		this.creationFailed = false
		this.hasActualCapabilities = false
		this.initializeState()
		this.updateCapabilities(capabilities)

		return new Proxy(this, {
			get(target, prop) {
				if (prop in target) {
					const value = target[prop]
					return typeof value === 'function' ? value.bind(target) : value
				}
				if (target.properties.has(prop)) {
					return target.properties.get(prop)
				}
				if (Object.prototype.hasOwnProperty.call(target.capabilities?.constants || {}, prop)) {
					return target.capabilities.constants[prop]
				}
				if (Object.prototype.hasOwnProperty.call(WEBGL_CONSTANTS, prop)) {
					return WEBGL_CONSTANTS[prop]
				}
				if (prop === 'drawingBufferWidth') {
					return target.canvas.width
				}
				if (prop === 'drawingBufferHeight') {
					return target.canvas.height
				}
				if (typeof prop === 'symbol' || (target.capabilities?.methods && !target.capabilities.methods.includes(prop))) {
					return undefined
				}
				return (...args) => target.call(prop, args)
			},
			set(target, prop, value) {
				target.properties.set(prop, value)
				target.canvas.enqueueOperation({
					op: 'contextSetProperty',
					contextId,
					prop,
					value: serializeCanvasArg(value),
				})
				return true
			},
		})
	}

	initializeState() {
		const { width, height } = this.canvas
		this.state.set(WEBGL_CONSTANTS.VIEWPORT, new Int32Array([0, 0, width, height]))
		this.state.set(WEBGL_CONSTANTS.SCISSOR_BOX, new Int32Array([0, 0, width, height]))
		this.state.set(WEBGL_CONSTANTS.COLOR_CLEAR_VALUE, new Float32Array([0, 0, 0, 0]))
		this.state.set(WEBGL_CONSTANTS.COLOR_WRITEMASK, [true, true, true, true])
		this.state.set(WEBGL_CONSTANTS.DEPTH_CLEAR_VALUE, 1)
		this.state.set(WEBGL_CONSTANTS.DEPTH_WRITEMASK, true)
		this.state.set(WEBGL_CONSTANTS.DEPTH_FUNC, WEBGL_CONSTANTS.LESS)
		this.state.set(WEBGL_CONSTANTS.STENCIL_CLEAR_VALUE, 0)
		this.state.set(WEBGL_CONSTANTS.LINE_WIDTH, 1)
		this.state.set(WEBGL_CONSTANTS.CULL_FACE_MODE, WEBGL_CONSTANTS.BACK)
		this.state.set(WEBGL_CONSTANTS.FRONT_FACE, WEBGL_CONSTANTS.CCW)
		this.state.set(WEBGL_CONSTANTS.ACTIVE_TEXTURE, WEBGL_CONSTANTS.TEXTURE0)
		this.state.set(WEBGL_CONSTANTS.PACK_ALIGNMENT, 4)
		this.state.set(WEBGL_CONSTANTS.UNPACK_ALIGNMENT, 4)
		this.state.set(WEBGL_CONSTANTS.CURRENT_PROGRAM, null)
		this.state.set(WEBGL_CONSTANTS.ARRAY_BUFFER_BINDING, null)
		this.state.set(WEBGL_CONSTANTS.ELEMENT_ARRAY_BUFFER_BINDING, null)
		this.state.set(WEBGL_CONSTANTS.TEXTURE_BINDING_2D, null)
		this.state.set(WEBGL_CONSTANTS.FRAMEBUFFER_BINDING, null)
		this.state.set(WEBGL_CONSTANTS.RENDERBUFFER_BINDING, null)
	}

	updateCapabilities(capabilities, actual = false) {
		if (!capabilities) {
			return
		}
		const next = deserializeCanvasValue(capabilities)
		const extensions = { ...(this.capabilities?.extensions || {}) }
		for (const [name, descriptor] of Object.entries(next.extensions || {})) {
			extensions[name] = {
				...(extensions[name] || {}),
				...descriptor,
				constants: {
					...(extensions[name]?.constants || {}),
					...(descriptor.constants || {}),
				},
			}
		}
		this.capabilities = {
			...(this.capabilities || {}),
			...next,
			constants: {
				...(this.capabilities?.constants || {}),
				...(next.constants || {}),
			},
			parameters: {
				...(this.capabilities?.parameters || {}),
				...(next.parameters || {}),
			},
			extensions,
			shaderPrecisionFormats: {
				...(this.capabilities?.shaderPrecisionFormats || {}),
				...(next.shaderPrecisionFormats || {}),
			},
		}
		this.hasActualCapabilities ||= actual
		if (typeof this.capabilities.contextLost === 'boolean') {
			this.contextLost = this.capabilities.contextLost
		}
	}

	applyFeedback(feedback = {}) {
		if (feedback.success === false) {
			this.creationFailed = true
			this.contextLost = true
			this.canvas.handleContextCreationFailure(this.contextId, this.contextType, feedback.statusMessage)
		}
		else if (feedback.capabilities) {
			this.updateCapabilities(feedback.capabilities, true)
		}
		if (typeof feedback.contextLost === 'boolean') {
			this.contextLost = feedback.contextLost
			if (this.contextLost) this.invalidateStateSnapshot()
		}
		for (const error of feedback.errors || []) {
			this.queueError(error)
		}
		for (const update of feedback.resources || []) {
			this.resources.get(update.resourceId)?.updateMetadata(deserializeCanvasValue(update.metadata))
		}
		for (const query of feedback.queries || []) {
			if (query.error) this.queryErrors.set(query.key, query.error)
			else this.queryResults.set(query.key, this.deserializeFeedbackValue(query.value))
		}
		if (Array.isArray(feedback.retiredBuffers)) this.retireBufferReferences(feedback.retiredBuffers)
	}

	deserializeFeedbackValue(value) {
		if (value?.__canvasResourceId) {
			return this.resources.get(value.__canvasResourceId) || this.retiredBufferResources.get(value.__canvasResourceId) || null
		}
		if (Array.isArray(value)) {
			return value.map(item => this.deserializeFeedbackValue(item))
		}
		if (value && typeof value === 'object' && !value.__canvasTypedArray) {
			const result = {}
			for (const [key, item] of Object.entries(value)) {
				result[key] = this.deserializeFeedbackValue(item)
			}
			return result
		}
		return deserializeCanvasValue(value)
	}

	retireBufferReferences(ids) {
		for (const id of Array.isArray(ids) ? ids : []) {
			const resource = this.resources.get(id)
			if (resource?.resourceType !== 'buffer' || !resource.deleted || resource.canvas !== this.canvas) continue
			if (!this.retiredBufferResources.remember(id, resource)) continue
			this.resources.delete(id)
			for (const pname of [WEBGL_CONSTANTS.ARRAY_BUFFER_BINDING, WEBGL_CONSTANTS.ELEMENT_ARRAY_BUFFER_BINDING]) {
				if (this.state.get(pname) === resource) this.state.set(pname, null)
			}
		}
	}

	queueError(error) {
		if (error && error !== WEBGL_CONSTANTS.NO_ERROR && !this.errors.includes(error)) {
			this.errors.push(error)
		}
	}

	queryKey(method, args) {
		return `${method}:${JSON.stringify(serializeCanvasArgs(args))}`
	}

	invalidateStateSnapshot() {
		this.stateSnapshot = null
	}

	requestStateQuery(method, pname) {
		const enums = method === 'getParameter' ? WEBGL_SNAPSHOT_PARAMETERS : WEBGL_SNAPSHOT_ENABLED
		if (!enums.includes(pname)) return this.requestQuery(method, [pname])
		const key = this.queryKey(method, [pname])
		if (!this.stateSnapshot?.has(key)) {
			const queries = [
				...WEBGL_SNAPSHOT_PARAMETERS.map(value => ['getParameter', value]),
				...WEBGL_SNAPSHOT_ENABLED.map(value => ['isEnabled', value]),
			]
			for (const [queryMethod, value] of queries) {
				this.canvas.enqueueOperation({
					op: 'contextQuery', contextId: this.contextId, method: queryMethod,
					args: [value], key: this.queryKey(queryMethod, [value]), binary: true,
				})
			}
			this.canvas.flushOperationsSync()
			const snapshot = new Map()
			// A failed query is never replaced with an optimistic default. Consume
			// only successful results; the requested error follows the usual path.
			for (const [queryMethod, value] of queries) {
				const queryKey = this.queryKey(queryMethod, [value])
				if (!this.queryErrors.has(queryKey) && this.queryResults.has(queryKey)) {
					snapshot.set(queryKey, this.queryResults.get(queryKey))
					this.queryResults.delete(queryKey)
				}
				else if (queryKey !== key) {
					this.queryErrors.delete(queryKey)
					this.queryResults.delete(queryKey)
				}
			}
			this.stateSnapshot = snapshot
			// Context loss can happen independently of service commands. Never
			// carry a snapshot into another microtask or animation frame.
			scheduleMicrotask(() => {
				if (this.stateSnapshot === snapshot) this.invalidateStateSnapshot()
			})
		}
		if (!this.stateSnapshot.has(key)) return this.readQueryResult(key, method)
		const value = this.stateSnapshot.get(key)
		return ArrayBuffer.isView(value) || Array.isArray(value) ? value.slice() : value
	}

	requestQuery(method, args, fallback = null) {
		const key = this.queryKey(method, args)
		this.canvas.enqueueOperation({
			op: 'contextQuery',
			contextId: this.contextId,
			method,
			args: serializeCanvasArgs(args),
			key,
			binary: this.canvas.supportsSyncQueries,
		})
		if (this.canvas.supportsSyncQueries) this.canvas.flushOperationsSync()
		return this.readQueryResult(key, method, fallback)
	}

	readQueryResult(key, method, fallback = null) {
		const error = this.queryErrors.get(key)
		if (error) {
			this.queryErrors.delete(key)
			this.queryResults.delete(key)
			const exception = error.name === 'TypeError' ? new TypeError(error.message) : new Error(error.message)
			exception.name = error.name || 'Error'
			throw exception
		}
		if (this.canvas.supportsSyncQueries && !this.queryResults.has(key)) throw new Error(`WebGL query ${method} returned no result`)
		const value = this.queryResults.has(key) ? this.queryResults.get(key) : fallback
		if (this.canvas.supportsSyncQueries) this.queryResults.delete(key)
		return value
	}


	// Private pipeline capability. The public createBuffer() stays synchronous.
	get [Symbol.for('dimina.canvas.createBufferAsync')]() {
		if (!this.canvas.supportsSyncQueries || this.canvas.disposed || this.creationFailed
			|| getWebGLCapabilities(this.canvas.bridgeId)?.asyncBufferCreation !== true) return undefined
		return this.prepareBufferAsync.bind(this)
	}

	prepareBufferAsync() {
		if (this.canvas.disposed) return Promise.reject(new Error('canvas node disposed'))
		if (this.pendingBufferCreations.size >= 64) {
			return Promise.reject(Object.assign(new Error('canvas buffer preparation exceeds budget'), { code: 'CANVAS_BUFFER_PREPARE_BUSY' }))
		}
		const resultId = makeResourceId('webgl_buffer')
		let resource = new CanvasResource(this.canvas, resultId, 'buffer', {})
		this.resources.set(resultId, resource)
		this.pendingBufferCreations.add(resultId)
		return new Promise((resolve, reject) => {
			let settled = false, callbackId, timer, fail
			const lost = () => fail?.(new Error('WebGL context changed during buffer preparation'))
			const cleanup = () => {
				clearTimeout(timer)
				this.pendingBufferCreations.delete(resultId)
				this.canvas.removeEventListener('webglcontextlost', lost)
				this.canvas.removeEventListener('webglcontextrestored', lost)
			}
			fail = (reason) => {
				if (settled) return
				settled = true
				cleanup()
				this.canvas.removeCallback(callbackId)
				this.resources.delete(resultId)
				// Creation and deletion use the same FIFO, including a late allocation.
				if (!this.canvas.disposed) {
					try {
						sendCanvasMessage(this.canvas.bridgeId, 'canvasNodeFlush', {
							nodeId: this.canvas.nodeId,
							operations: [{ op: 'contextCall', contextId: this.contextId, method: 'deleteBuffer', args: serializeCanvasArgs([resource]) }],
							...(this.canvas.supportsDeferredGLErrors ? { deferErrorFeedback: true } : {}),
						})
					}
					catch { /* Disposal or transport closure already releases the owner. */ }
				}
				reject(reason || new Error('canvas node disposed'))
				resource = null
				resolve = null
				reject = null
				fail = null
			}
			this.canvas.addEventListener('webglcontextlost', lost)
			this.canvas.addEventListener('webglcontextrestored', lost)
			timer = setTimeout(() => fail?.(new Error('canvas buffer preparation timed out')), 4500)
			try {
				this.canvas.enqueueOperation({
					op: 'contextCall', contextId: this.contextId,
					method: 'createBuffer', args: [], resultId, feedback: 'resource',
				})
				callbackId = this.canvas.flushOperations((feedback) => {
					if (settled) return
					const metadata = feedback?.contexts?.[this.contextId]?.resources?.find(item => item.resourceId === resultId)?.metadata
					if (typeof metadata?.created !== 'boolean') {
						fail?.(new Error('canvas buffer feedback missing'))
						return
					}
					settled = true
					cleanup()
					if (!metadata.created) this.resources.delete(resultId)
					resolve(metadata.created ? resource : null)
					// Drop the shared scope's Promise/owner cycle after settlement.
					resource = null
					resolve = null
					reject = null
					fail = null
				}, fail)
			}
			catch (error) { fail?.(error) }
		})
	}

	createResource(method, args, resourceType) {
		const resultId = makeResourceId(`webgl_${resourceType}`)
		const metadata = {}
		if (resourceType === 'shader') {
			metadata.shaderType = args[0]
			metadata.source = ''
			metadata.compileStatus = false
			metadata.infoLog = ''
		}
		else if (resourceType === 'program') {
			metadata.attachedShaders = []
			metadata.linkStatus = false
			metadata.validateStatus = false
			metadata.infoLog = ''
		}
		const resource = new CanvasResource(this.canvas, resultId, resourceType, metadata)
		this.resources.set(resultId, resource)
		this.canvas.enqueueOperation({
			op: 'contextCall',
			contextId: this.contextId,
			method,
			args: serializeCanvasArgs(args),
			resultId,
			feedback: this.canvas.supportsSyncQueries ? 'resource' : undefined,
		})
		if (this.canvas.supportsSyncQueries) {
			this.canvas.flushOperationsSync()
			if (!resource.metadata.created) {
				this.resources.delete(resultId)
				return null
			}
		}
		return resource
	}

	call(method, args) {
		if (this.canvas.supportsSyncQueries && (method.startsWith('get')
			&& !['getParameter', 'getExtension', 'getContextAttributes', 'getError', 'getUniformLocation', 'getBufferSubData'].includes(method)
			|| method.startsWith('is') && !['isContextLost', 'isEnabled'].includes(method))) {
			return this.requestQuery(method, args)
		}
		switch (method) {
			case 'getParameter':
				return this.getParameter(args[0])
			case 'getShaderParameter':
				return this.getShaderParameter(args[0], args[1])
			case 'getProgramParameter':
				return this.getProgramParameter(args[0], args[1])
			case 'getShaderInfoLog':
				return args[0]?.metadata?.infoLog || ''
			case 'getProgramInfoLog':
				return args[0]?.metadata?.infoLog || ''
			case 'getShaderSource':
				return args[0]?.metadata?.source || null
			case 'getAttachedShaders':
				return args[0]?.metadata?.attachedShaders?.slice() || []
			case 'getError': {
				if (this.canvas.supportsSyncQueries) {
					this.canvas.enqueueOperation({ op: 'contextFeedback', contextId: this.contextId })
					this.canvas.flushOperationsSync()
				}
				const error = this.errors.shift()
				if (error) {
					return error
				}
				if (this.canvas.supportsSyncQueries) return WEBGL_CONSTANTS.NO_ERROR
				this.canvas.enqueueOperation({
					op: 'contextFeedback',
					contextId: this.contextId,
				})
				return WEBGL_CONSTANTS.NO_ERROR
			}
			case 'isContextLost':
				if (this.canvas.supportsSyncQueries) {
					this.contextLost = this.requestQuery(method, args)
					if (this.contextLost) this.invalidateStateSnapshot()
					return this.contextLost
				}
				this.canvas.enqueueOperation({
					op: 'contextFeedback',
					contextId: this.contextId,
				})
				return this.contextLost
			case 'isEnabled':
				if (this.canvas.supportsSyncQueries) return this.requestStateQuery(method, args[0])
				return this.enabledCapabilities.has(args[0])
			case 'checkFramebufferStatus':
				return this.requestQuery(method, args, WEBGL_CONSTANTS.FRAMEBUFFER_COMPLETE)
			case 'getContextAttributes':
				if (this.canvas.supportsSyncQueries) return this.requestQuery(method, args)
				if (this.contextLost) return null
				return {
					...(this.hasActualCapabilities && this.capabilities?.contextAttributes
						? this.capabilities.contextAttributes
						: this.requestedAttributes),
				}
			case 'getSupportedExtensions':
				return this.contextLost ? null : (this.capabilities?.supportedExtensions || []).slice()
			case 'getExtension':
				return this.getExtension(args[0])
			case 'getShaderPrecisionFormat':
				return this.getShaderPrecisionFormat(args[0], args[1])
			case 'getActiveAttrib':
			case 'getActiveUniform':
			case 'getBufferParameter':
			case 'getFramebufferAttachmentParameter':
			case 'getRenderbufferParameter':
			case 'getTexParameter':
			case 'getUniform':
			case 'getVertexAttrib':
			case 'getVertexAttribOffset':
			case 'clientWaitSync':
				return this.requestQuery(method, args)
			default:
				break
		}

		const resourceType = WEBGL_RESOURCE_METHOD_TYPES.get(method) || WEBGL_LOCATION_METHOD_TYPES.get(method)
		if (resourceType) {
			return this.createResource(method, args, resourceType)
		}

		if (WEBGL_IS_METHOD_TYPES.has(method)) {
			const resource = args[0]
			return resource instanceof CanvasResource
				&& resource.resourceType === WEBGL_IS_METHOD_TYPES.get(method)
				&& !resource.deleted
		}

		if (WEBGL_DELETE_METHOD_TYPES.has(method) && args[0]?.markDeleted) {
			args[0].markDeleted()
		}

		this.updateState(method, args)
		const operation = {
			op: 'contextCall',
			contextId: this.contextId,
			method,
			args: serializeCanvasArgs(args, this.canvas.bridgeId),
		}
		if (method === 'compileShader') {
			args[0]?.updateMetadata({ compileStatus: true })
			operation.feedback = 'shader'
		}
		else if (method === 'linkProgram' || method === 'validateProgram') {
			args[0]?.updateMetadata(method === 'linkProgram' ? { linkStatus: true } : { validateStatus: true })
			operation.feedback = 'program'
		}
		else if (method === 'readPixels' && ArrayBuffer.isView(args[6])) {
			operation.typedArrayUpdateId = this.canvas.registerTypedArrayUpdate(args[6])
			operation.typedArrayArgIndex = 6
		}
		else if (method === 'getBufferSubData' && ArrayBuffer.isView(args[2])) {
			operation.typedArrayUpdateId = this.canvas.registerTypedArrayUpdate(args[2])
			operation.typedArrayArgIndex = 2
		}
		if (operation.typedArrayUpdateId) operation.binary = this.canvas.supportsSyncQueries
		this.canvas.enqueueOperation(operation)
		if (operation.typedArrayUpdateId && this.canvas.supportsSyncQueries) this.canvas.flushOperationsSync()
	}

	updateState(method, args) {
		switch (method) {
			case 'viewport':
				this.state.set(WEBGL_CONSTANTS.VIEWPORT, new Int32Array(args.slice(0, 4)))
				break
			case 'scissor':
				this.state.set(WEBGL_CONSTANTS.SCISSOR_BOX, new Int32Array(args.slice(0, 4)))
				break
			case 'clearColor':
				this.state.set(WEBGL_CONSTANTS.COLOR_CLEAR_VALUE, new Float32Array(args.slice(0, 4)))
				break
			case 'colorMask':
				this.state.set(WEBGL_CONSTANTS.COLOR_WRITEMASK, args.slice(0, 4).map(Boolean))
				break
			case 'clearDepth':
				this.state.set(WEBGL_CONSTANTS.DEPTH_CLEAR_VALUE, args[0])
				break
			case 'depthMask':
				this.state.set(WEBGL_CONSTANTS.DEPTH_WRITEMASK, Boolean(args[0]))
				break
			case 'depthFunc':
				this.state.set(WEBGL_CONSTANTS.DEPTH_FUNC, args[0])
				break
			case 'clearStencil':
				this.state.set(WEBGL_CONSTANTS.STENCIL_CLEAR_VALUE, args[0])
				break
			case 'lineWidth':
				this.state.set(WEBGL_CONSTANTS.LINE_WIDTH, args[0])
				break
			case 'cullFace':
				this.state.set(WEBGL_CONSTANTS.CULL_FACE_MODE, args[0])
				break
			case 'frontFace':
				this.state.set(WEBGL_CONSTANTS.FRONT_FACE, args[0])
				break
			case 'activeTexture':
				this.state.set(WEBGL_CONSTANTS.ACTIVE_TEXTURE, args[0])
				break
			case 'pixelStorei':
				this.state.set(args[0], args[1])
				break
			case 'enable':
				this.enabledCapabilities.add(args[0])
				break
			case 'disable':
				this.enabledCapabilities.delete(args[0])
				break
			case 'useProgram':
				this.state.set(WEBGL_CONSTANTS.CURRENT_PROGRAM, args[0] || null)
				break
			case 'bindBuffer':
				if (args[0] === WEBGL_CONSTANTS.ARRAY_BUFFER) {
					this.state.set(WEBGL_CONSTANTS.ARRAY_BUFFER_BINDING, args[1] || null)
				}
				else if (args[0] === WEBGL_CONSTANTS.ELEMENT_ARRAY_BUFFER) {
					this.state.set(WEBGL_CONSTANTS.ELEMENT_ARRAY_BUFFER_BINDING, args[1] || null)
				}
				break
			case 'bindTexture':
				if (args[0] === WEBGL_CONSTANTS.TEXTURE_2D) {
					this.state.set(WEBGL_CONSTANTS.TEXTURE_BINDING_2D, args[1] || null)
				}
				break
			case 'bindFramebuffer':
				this.state.set(WEBGL_CONSTANTS.FRAMEBUFFER_BINDING, args[1] || null)
				break
			case 'bindRenderbuffer':
				this.state.set(WEBGL_CONSTANTS.RENDERBUFFER_BINDING, args[1] || null)
				break
			case 'shaderSource':
				args[0]?.updateMetadata({ source: String(args[1] ?? '') })
				break
			case 'attachShader': {
				const attached = args[0]?.metadata?.attachedShaders
				if (attached && args[1] && !attached.includes(args[1])) {
					attached.push(args[1])
				}
				break
			}
			case 'detachShader': {
				const attached = args[0]?.metadata?.attachedShaders
				const index = attached?.indexOf(args[1]) ?? -1
				if (index >= 0) {
					attached.splice(index, 1)
				}
				break
			}
			default:
				break
		}
	}

	getParameter(pname) {
		if (this.canvas.supportsSyncQueries) return this.requestStateQuery('getParameter', pname)
		if (this.state.has(pname)) {
			const value = this.state.get(pname)
			if (ArrayBuffer.isView(value)) {
				return value.slice()
			}
			return Array.isArray(value) ? value.slice() : value
		}
		const parameters = this.capabilities?.parameters || {}
		if (Object.prototype.hasOwnProperty.call(parameters, pname)) {
			return deserializeCanvasValue(parameters[pname])
		}
		return this.requestQuery('getParameter', [pname])
	}

	getShaderParameter(shader, pname) {
		if (this.canvas.supportsSyncQueries) return this.requestQuery('getShaderParameter', [shader, pname])
		if (!(shader instanceof CanvasResource) || shader.resourceType !== 'shader') {
			return null
		}
		switch (pname) {
			case WEBGL_CONSTANTS.DELETE_STATUS:
				return shader.deleted
			case WEBGL_CONSTANTS.SHADER_TYPE:
				return shader.metadata.shaderType
			case WEBGL_CONSTANTS.COMPILE_STATUS:
				return Boolean(shader.metadata.compileStatus)
			default:
				return this.requestQuery('getShaderParameter', [shader, pname])
		}
	}

	getProgramParameter(program, pname) {
		if (this.canvas.supportsSyncQueries) return this.requestQuery('getProgramParameter', [program, pname])
		if (!(program instanceof CanvasResource) || program.resourceType !== 'program') {
			return null
		}
		switch (pname) {
			case WEBGL_CONSTANTS.DELETE_STATUS:
				return program.deleted
			case WEBGL_CONSTANTS.LINK_STATUS:
				return Boolean(program.metadata.linkStatus)
			case WEBGL_CONSTANTS.VALIDATE_STATUS:
				return Boolean(program.metadata.validateStatus)
			case WEBGL_CONSTANTS.ATTACHED_SHADERS:
				return program.metadata.attachedShaders.length
			default:
				return this.requestQuery('getProgramParameter', [program, pname])
		}
	}

	getShaderPrecisionFormat(shaderType, precisionType) {
		if (this.canvas.supportsSyncQueries) return this.requestQuery('getShaderPrecisionFormat', [shaderType, precisionType])
		const key = `${shaderType}:${precisionType}`
		const value = this.capabilities?.shaderPrecisionFormats?.[key]
		return value ? { ...value } : this.requestQuery('getShaderPrecisionFormat', [shaderType, precisionType])
	}

	getExtension(requestedName) {
		if (this.canvas.supportsSyncQueries) this.contextLost = this.requestQuery('isContextLost', [])
		if (this.contextLost) return null
		const requested = String(requestedName || '')
		const supported = this.capabilities?.supportedExtensions || []
		const name = supported.find(item => item.toLowerCase() === requested.toLowerCase())
		if (!name) {
			return null
		}
		if (this.extensions.has(name)) {
			return this.extensions.get(name)
		}
		const extensionId = makeResourceId('webgl_extension')
		const key = this.canvas.supportsSyncQueries ? extensionId : undefined
		this.canvas.enqueueOperation({
			op: 'getExtension',
			contextId: this.contextId,
			extensionId,
			name,
			key,
		})
		let descriptor = this.capabilities?.extensions?.[name] || {}
		if (key) {
			// Game startup can request extensions before the capability broadcast reaches Service.
			// Read this context's real extension and constants before returning it to the engine.
			this.canvas.flushOperationsSync()
			if (!this.queryResults.has(key)) throw new Error(`WebGL extension ${name} returned no result`)
			descriptor = this.queryResults.get(key)
			this.queryResults.delete(key)
			if (!descriptor?.supported) return null
		}
		const extension = new WebGLExtensionProxy(this, name, extensionId, descriptor)
		this.extensions.set(name, extension)
		return extension
	}
}

export class CanvasNode {
	constructor({
		nodeId,
		bridgeId = getCurrentBridgeId(),
		width = 300,
		height = 150,
		type = '2d',
		offscreen = false,
		webglCapabilities,
	}) {
		this.__diminaCanvasNode = true
		this.nodeId = nodeId
		this.bridgeId = bridgeId
		this.type = type
		this.offscreen = offscreen
		this.webglCapabilities = webglCapabilities || getWebGLCapabilities(bridgeId)
		this.contexts = new Map()
		this.contextsById = new Map()
		this.activeContextType = null
		this.eventListeners = new Map()
		this.pendingTypedArrayUpdates = new Map()
		this.pendingCallbacks = new Map()
		this.pendingStateFeedbacks = new Map()
		this.stateFeedbackByProperty = new Map()
		this.rafCallbacks = new Map()
		this.frameSubscriptions = new Set()
		this.pendingOperations = []
		this.flushScheduled = false
		this.presentationPending = false
		this.disposed = false
		this._width = normalizeCanvasBitmapDimension(width, 300)
		this._height = normalizeCanvasBitmapDimension(height, 150)
		assertCanvasBitmapSize(this._width, this._height, { allowZero: true })
		if (!canvasNodesByBridge.has(bridgeId)) canvasNodesByBridge.set(bridgeId, new Set())
		canvasNodesByBridge.get(bridgeId).add(this)
	}

	get width() {
		return this._width
	}

	reset2DStateAfterBitmapResize() {
		for (const [contextId, context] of this.contextsById) {
			const stateSequences = context.resetStateForBitmapResize?.()
			if (!stateSequences) continue
			this.enqueueOperation({
				op: 'contextStateSnapshot',
				contextId,
				feedback: 'stateSnapshot',
				stateSequences,
			})
		}
	}

	set width(value) {
		const width = normalizeCanvasBitmapDimension(value, 300)
		assertCanvasBitmapSize(width, this._height, { allowZero: true })
		this._width = width
		this.enqueueOperation({
			op: 'setCanvasProperty',
			prop: 'width',
			value: this._width,
		})
		this.reset2DStateAfterBitmapResize()
	}

	get height() {
		return this._height
	}

	set height(value) {
		const height = normalizeCanvasBitmapDimension(value, 150)
		assertCanvasBitmapSize(this._width, height, { allowZero: true })
		this._height = height
		this.enqueueOperation({
			op: 'setCanvasProperty',
			prop: 'height',
			value: this._height,
		})
		this.reset2DStateAfterBitmapResize()
	}

	getContext(type = '2d', attributes) {
		const requestedType = String(type).toLowerCase()
		const contextType = normalizeContextType(requestedType)
		const isWebGL = WEBGL_CONTEXT_TYPES.has(requestedType)
		if (!CONTEXT_2D_TYPES.has(contextType) && !isWebGL) {
			return null
		}

		if (this.activeContextType && this.activeContextType !== contextType) {
			return null
		}

		if (this.contexts.has(contextType)) {
			return this.contexts.get(contextType)
		}

		const capabilities = isWebGL
			? getContextCapabilities(this.webglCapabilities, contextType)
			: null
		if (isWebGL && capabilities?.supported === false) {
			return null
		}

		const contextId = makeResourceId('canvas_context')
		this.enqueueOperation({
			op: 'getContext',
			contextId,
			contextType: requestedType,
			attributes: serializeCanvasArg(attributes),
		})

		const context = isWebGL
			? new WebGLRenderingContextProxy(this, contextId, contextType, attributes, capabilities)
			: new CanvasRenderingContext2DProxy(this, contextId)
		this.activeContextType = contextType
		this.contexts.set(contextType, context)
		this.contextsById.set(contextId, context)
		if (isWebGL && this.supportsSyncQueries) {
			this.flushOperationsSync()
			if (context.creationFailed) return null
		}
		return context
	}

	addEventListener(type, listener) {
		if (!isFunction(listener)) {
			return
		}
		if (!this.eventListeners.has(type)) {
			this.eventListeners.set(type, new Set())
		}
		this.eventListeners.get(type).add(listener)
	}

	removeEventListener(type, listener) {
		this.eventListeners.get(type)?.delete(listener)
	}

	dispatchEvent(event) {
		if (!event?.type) {
			return true
		}
		let defaultPrevented = false
		const normalizedEvent = {
			...event,
			target: this,
			currentTarget: this,
			preventDefault() {
				defaultPrevented = true
				this.defaultPrevented = true
			},
		}
		for (const listener of this.eventListeners.get(event.type) || []) {
			listener.call(this, normalizedEvent)
		}
		const propertyHandler = this[`on${event.type}`]
		if (isFunction(propertyHandler)) {
			propertyHandler.call(this, normalizedEvent)
		}
		return !defaultPrevented
	}

	notifyContextCreationError(statusMessage = 'WebGL context creation failed') {
		this.dispatchEvent({
			type: 'webglcontextcreationerror',
			statusMessage,
		})
	}

	handleContextEvent(event) {
		for (const [contextId, feedback] of Object.entries(event.contexts || {})) {
			const context = this.contextsById.get(contextId)
			if (!context) continue
			context.queryResults.clear()
			context.queryErrors.clear()
			if (event.type === 'webglcontextrestored') {
				context.extensions.clear()
				context.state.clear()
				context.enabledCapabilities.clear()
				context.errors.length = 0
				context.initializeState()
			}
			context.applyFeedback(feedback)
		}
		this.dispatchEvent({ type: event.type, statusMessage: event.statusMessage })
	}

	handleContextCreationFailure(contextId, contextType, statusMessage) {
		const context = this.contextsById.get(contextId)
		if (this.contexts.get(contextType) === context) {
			this.contexts.delete(contextType)
			this.activeContextType = null
		}
		this.contextsById.delete(contextId)
		this.notifyContextCreationError(statusMessage)
	}

	registerTypedArrayUpdate(value) {
		const updateId = makeResourceId('canvas_typed_array_update')
		this.pendingTypedArrayUpdates.set(updateId, value)
		return updateId
	}

	applyFlushFeedback(feedback = {}) {
		for (const [contextId, contextFeedback] of Object.entries(feedback.contexts || {})) {
			this.contextsById.get(contextId)?.applyFeedback?.(contextFeedback)
		}
		for (const update of feedback.typedArrays || []) {
			const target = this.pendingTypedArrayUpdates.get(update.id)
			if (target && ArrayBuffer.isView(target)) {
				const data = deserializeCanvasValue(update.value)
				if (ArrayBuffer.isView(data)) {
					if (target instanceof DataView || data instanceof DataView) {
						const destination = new Uint8Array(target.buffer, target.byteOffset, target.byteLength)
						const source = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
						destination.set(source.subarray(0, destination.byteLength))
					}
					else target.set(data.subarray(0, target.length))
				}
				else if (Array.isArray(data)) {
					target.set(data.slice(0, target.length))
				}
			}
			this.pendingTypedArrayUpdates.delete(update.id)
		}
	}

	createImage() {
		return new CanvasImage(this, makeResourceId('canvas_image'))
	}

	storeCallback(handler, onDispose) {
		if (this.disposed) throw new Error('canvas node is disposed')
		let callbackId
		callbackId = callback.store((value) => {
			this.pendingCallbacks.delete(callbackId)
			handler(value)
		})
		this.pendingCallbacks.set(callbackId, onDispose)
		return callbackId
	}

	releaseStateFeedback(callbackId) {
		const keys = this.pendingStateFeedbacks.get(callbackId)
		if (!keys) return
		this.pendingStateFeedbacks.delete(callbackId)
		for (const key of keys) {
			if (this.stateFeedbackByProperty.get(key) === callbackId) {
				this.stateFeedbackByProperty.delete(key)
			}
		}
	}

	removeCallback(callbackId, reason) {
		if (!callbackId || !this.pendingCallbacks.has(callbackId)) return
		const onDispose = this.pendingCallbacks.get(callbackId)
		this.pendingCallbacks.delete(callbackId)
		this.releaseStateFeedback(callbackId)
		callback.remove(callbackId)
		onDispose?.(reason)
	}

	get [Symbol.for('dimina.canvas.subscribeAnimationFrame')]() {
		if (!this.supportsSyncQueries || this.disposed || getWebGLCapabilities(this.bridgeId)?.animationFrameStream !== 1) return undefined
		return this.subscribeFrameStream.bind(this)
	}

    get [Symbol.for('dimina.canvas.subscribeDisplayFrame')]() {
        if (!this.supportsSyncQueries || this.disposed || typeof globalThis.DiminaServiceBridge?.displayFrameControl !== 'function') return undefined
        try { if (globalThis.DiminaServiceBridge.displayFrameControl(0, this.bridgeId) !== true) return undefined }
        catch { return undefined }
        return fn => this.subscribeFrameStream(fn, true)
    }

	subscribeFrameStream(fn, nativeDisplay = false) {
		if (this.disposed) throw new Error('canvas node is disposed')
		if (!isFunction(fn)) throw new TypeError('frame subscriber must be a function')
		if (this.frameSubscriptions.size >= 32) throw new Error('canvas frame subscriptions exceed budget')
		const stream = { requestId: null, sequence: 0, timestamp: -Infinity, active: true }
        const displayControl = (op, request, value) => globalThis.DiminaServiceBridge.displayFrameControl(op, this.bridgeId, this.nodeId, request, value)
        const displayFailure = () => Object.assign(new Error('Native display subscription is unavailable'), { code: 'NATIVE_DISPLAY_UNAVAILABLE' })
		let callbackId
		stream.suspend = () => {
			const requestId = stream.requestId
			// Invalidate before crossing the bridge: in-flight ticks belong to the old generation.
			stream.requestId = null
			if (requestId !== null && !this.disposed) {
				try { if (nativeDisplay) displayControl(3, requestId); else sendCanvasMessage(this.bridgeId, 'canvasNodeCancelAnimationFrame', { nodeId: this.nodeId, requestId }) } catch {}
			}
		}
		stream.resume = () => {
			if (!stream.active || stream.requestId !== null || this.disposed || !canvasFrameAppVisible || hiddenCanvasFramePages.has(this.bridgeId)) return
			stream.requestId = canvasRafSerial++
			stream.sequence = 0
			try {
				this.flushOperations()
                if (nativeDisplay) {
                    if (displayControl(1, stream.requestId, callbackId) !== true) throw displayFailure()
                } else sendCanvasMessage(this.bridgeId, 'canvasNodeSubscribeAnimationFrame', {
                    nodeId: this.nodeId, requestId: stream.requestId, callback: callbackId, version: 1,
                })
			}
			catch (error) { this.removeCallback(callbackId); throw error }
		}
		callbackId = callback.store((tick) => {
			if (!stream.active || this.disposed || !canvasFrameAppVisible || hiddenCanvasFramePages.has(this.bridgeId)
				|| !tick || (nativeDisplay && tick.clock !== 'monotonic') || tick.requestId !== stream.requestId || !Number.isSafeInteger(tick.sequence)
				|| tick.sequence <= stream.sequence || !Number.isFinite(tick.timestamp) || tick.timestamp <= stream.timestamp) return
			stream.sequence = tick.sequence
			stream.timestamp = tick.timestamp
			// Release a bounded credit before user work, including a callback that throws or pauses.
			try {
                if (nativeDisplay) {
                    if (displayControl(2, stream.requestId, tick.sequence) !== true) throw displayFailure()
                } else sendCanvasMessage(this.bridgeId, 'canvasNodeAcknowledgeAnimationFrame', {
                    nodeId: this.nodeId, requestId: stream.requestId, sequence: tick.sequence,
                })
			}
			catch (error) { this.removeCallback(callbackId); throw error }
			fn(tick.timestamp)
		}, true)
		// Only this resource coordinator runs in the background; it never delivers user ticks there.
		callback.allowInBackground(callbackId)
		this.frameSubscriptions.add(stream)
		this.pendingCallbacks.set(callbackId, () => {
			if (!stream.active) return
			stream.active = false
			stream.suspend()
			this.frameSubscriptions.delete(stream)
		})
		stream.resume()
		return () => this.removeCallback(callbackId)
	}

	requestAnimationFrame(fn) {
		const requestId = canvasRafSerial++
		const callbackId = this.storeCallback((timestamp) => {
			this.rafCallbacks.delete(requestId)
			if (isFunction(fn)) {
				fn(timestamp)
			}
		})
		this.rafCallbacks.set(requestId, callbackId)
		try {
			sendCanvasMessage(this.bridgeId, 'canvasNodeRequestAnimationFrame', {
				nodeId: this.nodeId,
				requestId,
				callback: callbackId,
			})
		}
		catch (error) {
			this.removeCallback(callbackId, error)
			this.rafCallbacks.delete(requestId)
			throw error
		}
		return requestId
	}

	cancelAnimationFrame(requestId) {
		this.removeCallback(this.rafCallbacks.get(requestId))
		this.rafCallbacks.delete(requestId)
		sendCanvasMessage(this.bridgeId, 'canvasNodeCancelAnimationFrame', {
			nodeId: this.nodeId,
			requestId,
		})
	}

	getImageData({ contextId, x, y, width, height }) {
		const budgetError = canvasPixelBudgetError(width, height, { transferable: true })
		if (budgetError) return Promise.reject(new RangeError(budgetError))
		return new Promise((resolve, reject) => {
			const callbackId = this.storeCallback((outcome = {}) => {
				if (!outcome.ok) {
					reject(new Error(outcome.error || 'canvas pixel read failed'))
					return
				}
				resolve(deserializeCanvasValue(outcome.value))
			}, reason => reject(reason || new Error('canvas node disposed')))
			try {
				this.enqueueOperation({
					op: 'getImageData',
					contextId,
					x,
					y,
					width,
					height,
					callback: callbackId,
					resultEnvelope: true,
				})
			}
			catch (error) {
				this.removeCallback(callbackId, error)
			}
		})
	}

	toDataURL(type = 'image/png', quality) {
		assertCanvasBitmapSize(this._width, this._height, { allowZero: true })
		return new Promise((resolve, reject) => {
			const callbackId = this.storeCallback((outcome = {}) => {
				if (!outcome.ok) {
					reject(new Error(outcome.error || 'canvas export failed'))
					return
				}
				resolve(outcome.value)
			}, reason => reject(reason || new Error('canvas node disposed')))
			try {
				this.enqueueOperation({
					op: 'toDataURL',
					mimeType: type,
					quality,
					callback: callbackId,
					resultEnvelope: true,
				})
			}
			catch (error) {
				this.removeCallback(callbackId, error)
			}
		})
	}

	dispose({ notifyRender = true } = {}) {
		if (this.disposed) return
		this.disposed = true
		const reason = new Error('canvas node disposed')
		for (const callbackId of [...this.pendingCallbacks.keys()]) {
			this.removeCallback(callbackId, reason)
		}
		this.rafCallbacks.clear()
		for (const context of this.contextsById.values()) {
			if (context.contextType === 'webgl') context.retiredBufferResources?.dispose?.()
		}
		this.pendingOperations = []
		this.presentationPending = false
		this.pendingTypedArrayUpdates.clear()
		this.pendingStateFeedbacks.clear()
		this.stateFeedbackByProperty.clear()
		this.eventListeners.clear()
		const nodes = canvasNodesByBridge.get(this.bridgeId)
		nodes?.delete(this)
		if (nodes?.size === 0) canvasNodesByBridge.delete(this.bridgeId)
		if (notifyRender) {
			try {
				sendCanvasMessage(this.bridgeId, 'disposeCanvasNodes', { nodeIds: [this.nodeId] })
			}
			catch {
				// 本地 owner teardown 不能被已经退出的 render bridge 阻断。
			}
		}
	}

	enqueueOperation(operation) {
		if (this.disposed) throw new Error('canvas node is disposed')
		if (!['contextQuery', 'contextFeedback'].includes(operation.op)) {
			for (const [contextId, context] of this.contextsById) {
				if (context instanceof WebGLRenderingContextProxy && (!operation.contextId || operation.contextId === contextId)) {
					context.invalidateStateSnapshot()
				}
			}
		}
		this.pendingOperations.push(operation)
		if (this.flushScheduled) {
			return
		}
		this.flushScheduled = true
		scheduleMicrotask(() => this.flushOperations())
	}

	compactStateFeedback(operations) {
		const requiredSequences = new Set()
		const addRequiredSequences = (contextId, sequences = {}) => {
			for (const [prop, sequence] of Object.entries(sequences)) {
				if (sequence > 0) requiredSequences.add(`${contextId}\0${prop}\0${sequence}`)
			}
		}

		for (const [contextId, context] of this.contextsById) {
			if (!context?.stateSequences) continue
			addRequiredSequences(contextId, context.stateSequences)
			if (Array.isArray(context.stateStack)) {
				for (const frame of context.stateStack) addRequiredSequences(contextId, frame.sequences)
			}
		}

		return operations.map((operation) => {
			if (operation.feedback === 'state') {
				const key = `${operation.contextId}\0${operation.prop}\0${operation.sequence}`
				if (!requiredSequences.has(key)) {
					const withoutFeedback = { ...operation }
					delete withoutFeedback.feedback
					return withoutFeedback
				}
			}
			else if (operation.feedback === 'stateSnapshot') {
				const stateSequences = Object.fromEntries(
					Object.entries(operation.stateSequences || {}).filter(([prop, sequence]) =>
						requiredSequences.has(`${operation.contextId}\0${prop}\0${sequence}`)),
				)
				if (Object.keys(stateSequences).length === 0) {
					const withoutFeedback = { ...operation }
					delete withoutFeedback.feedback
					delete withoutFeedback.stateSequences
					return withoutFeedback
				}
				return { ...operation, stateSequences }
			}
			return operation
		})
	}

	get supportsSyncQueries() {
		return globalThis.DiminaServiceBridge?.canvasSyncSupported === true
	}

	get tracksRetiredBuffers() {
		return this.supportsSyncQueries && [...this.contextsById.values()].some(context => context.contextType === 'webgl' && context.retiredBufferResources?.enabled === true)
	}

	get supportsDeferredGLErrors() {
		return this.supportsSyncQueries && getWebGLCapabilities(this.bridgeId)?.deferredGLErrors === true
	}

	flushOperationsSync() {
		if (this.disposed) throw new Error('canvas node is disposed')
		this.flushScheduled = false
		const operations = this.compactStateFeedback(this.pendingOperations)
		this.pendingOperations = []
		if (!this.offscreen && WEBGL_CONTEXT_TYPES.has(this.activeContextType) && operations.length > 0) this.presentationPending = true
		const feedback = message.invoke({
			type: 'canvasNodeSync',
			target: 'container',
			body: {
				bridgeId: this.bridgeId,
				params: {
					nodeId: this.nodeId, operations, feedback: true,
					...(this.tracksRetiredBuffers ? { trackRetiredBuffers: 1 } : {}),
				...(this.supportsDeferredGLErrors ? { deferErrorFeedback: true } : {}),
				},
			},
		})
		if (!feedback || feedback.error) {
			for (const operation of operations) {
				if (operation.typedArrayUpdateId) this.pendingTypedArrayUpdates.delete(operation.typedArrayUpdateId)
			}
			throw new Error(feedback?.error || 'Synchronous canvas query failed')
		}
		this.applyFlushFeedback(feedback)
	}

	flushOperations(onFeedback, onDispose) {
		this.flushScheduled = false
		if (this.pendingOperations.length === 0 && !this.presentationPending) {
			return
		}
		this.presentationPending = false
		const operations = this.compactStateFeedback(this.pendingOperations)
		this.pendingOperations = []
		const stateKeys = operations.flatMap((operation) => {
			if (operation.feedback === 'state') return [`${operation.contextId}:${operation.prop}`]
			if (operation.feedback === 'stateSnapshot') {
				return Object.keys(operation.stateSequences || {}).map(prop => `${operation.contextId}:${prop}`)
			}
			return []
		})
		const needsDurableFeedback = operations.some(operation => operation.op === 'getContext'
			|| operation.op === 'contextQuery'
			|| operation.op === 'contextFeedback'
			|| (operation.feedback && operation.feedback !== 'state' && operation.feedback !== 'stateSnapshot')
			|| operation.typedArrayUpdateId)
		let feedback
		if (onFeedback || needsDurableFeedback || stateKeys.length > 0) {
			if (!needsDurableFeedback) {
				for (const key of stateKeys) {
					const previousId = this.stateFeedbackByProperty.get(key)
					const previousKeys = this.pendingStateFeedbacks.get(previousId)
					if (!previousKeys) continue
					previousKeys.delete(key)
					this.stateFeedbackByProperty.delete(key)
					if (previousKeys.size === 0) this.removeCallback(previousId)
				}
			}
			feedback = this.storeCallback((result) => {
				this.releaseStateFeedback(feedback)
				this.applyFlushFeedback(result)
				onFeedback?.(result)
			}, onDispose)
			if (!needsDurableFeedback) {
				const ownedKeys = new Set(stateKeys)
				this.pendingStateFeedbacks.set(feedback, ownedKeys)
				for (const key of ownedKeys) this.stateFeedbackByProperty.set(key, feedback)
			}
		}
		try {
			sendCanvasMessage(this.bridgeId, 'canvasNodeFlush', {
				nodeId: this.nodeId,
				operations,
				feedback,
				...(this.tracksRetiredBuffers ? { trackRetiredBuffers: 1 } : {}),
				...(this.supportsDeferredGLErrors ? { deferErrorFeedback: true } : {}),
			})
		}
		catch (error) {
			this.removeCallback(feedback, error)
			for (const operation of operations) this.removeCallback(operation.callback, error)
			throw error
		}
		return feedback
	}
}

export function hydrateCanvasNode(node, bridgeId = getCurrentBridgeId()) {
	if (!node || node.__diminaNodeType !== CANVAS_NODE_TYPE) {
		return node
	}
	if (node.webOffscreen) return getTransferredCanvas(node.nodeId, bridgeId)
	setWebGLCapabilities(bridgeId, node.webglCapabilities)
	return new CanvasNode({
		nodeId: node.nodeId,
		bridgeId,
		width: node.width,
		height: node.height,
		type: node.type,
		webglCapabilities: node.webglCapabilities,
	})
}

export function hydrateSelectorQueryResult(value, bridgeId = getCurrentBridgeId()) {
	if (Array.isArray(value)) {
		return value.map(item => hydrateSelectorQueryResult(item, bridgeId))
	}

	if (!value || typeof value !== 'object') {
		return value
	}

	if (value.node) {
		return {
			...value,
			node: hydrateCanvasNode(value.node, bridgeId),
		}
	}

	return value
}

export function createOffscreenCanvas(options = {}) {
	const width = normalizeCanvasBitmapDimension(options.width, 300)
	const height = normalizeCanvasBitmapDimension(options.height, 150)
	assertCanvasBitmapSize(width, height, { allowZero: true })
	const type = options.type || '2d'
	const nodeId = makeResourceId('offscreen_canvas')
	const bridgeId = getCurrentBridgeId()
	if (isWebWorker && typeof globalThis.OffscreenCanvas === 'function') {
		return adoptWebCanvas(new globalThis.OffscreenCanvas(width, height), nodeId, bridgeId)
	}
	sendCanvasMessage(bridgeId, 'createOffscreenCanvas', {
		nodeId,
		width,
		height,
		type,
	})
	return new CanvasNode({
		nodeId,
		bridgeId,
		width,
		height,
		type,
		offscreen: true,
		webglCapabilities: getWebGLCapabilities(bridgeId),
	})
}

/**
 * 创建小游戏画布。微信小游戏中第一次调用 wx.createCanvas() 得到上屏画布，
 * 后续调用得到离屏画布；入口 game.js 不依赖 Page/WXML。
 */
export function createCanvas(options = {}) {
	if (miniGameScreenCanvas) {
		return createOffscreenCanvas(options)
	}

	// Some native hosts supply window metrics only through the synchronous API.
	// The screen canvas starts in viewport units, independently of the display scale.
	let windowInfo = hostEnv.getSystemInfo()
	if (!windowInfo && (options.width === undefined || options.height === undefined)
		&& typeof globalThis.DiminaServiceBridge?.invoke === 'function') {
		try {
			windowInfo = getWindowInfo()
		}
		catch (error) {
			console.warn('[createCanvas] getWindowInfo failed, using default dimensions', error)
		}
	}
	const width = normalizeCanvasBitmapDimension(options.width, windowInfo?.windowWidth || 300)
	const height = normalizeCanvasBitmapDimension(options.height, windowInfo?.windowHeight || 150)
	assertCanvasBitmapSize(width, height, { allowZero: true })
	const type = options.type || '2d'
	const nodeId = makeResourceId('game_canvas')
	const bridgeId = getCurrentBridgeId()
	sendCanvasMessage(bridgeId, 'createGameCanvas', {
		nodeId,
		width,
		height,
		type,
	})
	miniGameScreenCanvas = new CanvasNode({
		nodeId,
		bridgeId,
		width,
		height,
		type,
		webglCapabilities: getWebGLCapabilities(bridgeId),
	})
	return miniGameScreenCanvas
}

export function createMiniGameImage() {
	// 图片资源存放在 Render 的全局 Canvas 资源表中，不需要占用小游戏的
	// 首个上屏 Canvas。这样业务即使先 wx.createImage()，第一次显式
	// wx.createCanvas() 仍严格得到上屏画布，符合微信小游戏语义。
	miniGameImageCanvas ||= createOffscreenCanvas({ width: 1, height: 1, type: '2d' })
	return miniGameImageCanvas.createImage()
}

export function installMiniGameGlobals() {
	globalThis.GameGlobal = globalThis
	globalThis.global = globalThis
	globalThis.requestAnimationFrame = (callback) => {
		if (!miniGameScreenCanvas) {
			throw new Error('requestAnimationFrame requires wx.createCanvas() first')
		}
		return miniGameScreenCanvas.requestAnimationFrame(callback)
	}
	globalThis.cancelAnimationFrame = (requestId) => {
		miniGameScreenCanvas?.cancelAnimationFrame(requestId)
	}
}

// 仅供 runtime 重建和单元测试清理同一个 service 上下文中的全局状态。
export function resetMiniGameCanvas() {
	miniGameScreenCanvas?.dispose()
	miniGameImageCanvas?.dispose()
	miniGameScreenCanvas = null
	miniGameImageCanvas = null
}

export function disposeCanvasNodes(bridgeId) {
	const nodes = [...(canvasNodesByBridge.get(bridgeId) || [])]
	const nodeIds = nodes.map(node => node.nodeId)
	for (const node of nodes) node.dispose({ notifyRender: false })
	if (nodeIds.length > 0) {
		try {
			sendCanvasMessage(bridgeId, 'disposeCanvasNodes', { nodeIds })
		}
		catch {
			// page unload 时容器可能已先关闭 render；本地资源仍必须完成释放。
		}
	}
	canvasNodesByBridge.delete(bridgeId)
	hiddenCanvasFramePages.delete(bridgeId)
	webglCapabilitiesByBridge.delete(bridgeId)
	if (miniGameScreenCanvas?.bridgeId === bridgeId) miniGameScreenCanvas = null
	if (miniGameImageCanvas?.bridgeId === bridgeId) miniGameImageCanvas = null
}
