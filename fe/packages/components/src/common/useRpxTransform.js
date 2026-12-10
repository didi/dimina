import { subscribeRpxPixelConversion, transformRpx } from '@dimina/common'

export function useRpxTransform() {
	const transform = shallowRef(transformRpx)
	onScopeDispose(subscribeRpxPixelConversion(() => triggerRef(transform)))
	return transform
}
