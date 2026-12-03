import { describe, expect, it } from 'vitest'
import { createAnimation } from '../src/api/core/ui/animation/index.js'

describe('wx.createAnimation WeChat alignment', () => {
	it('uses uniform scaling when scale() receives a single argument', () => {
		const animation = createAnimation()
		animation.scale(2).step()
		expect(animation.export().actions[0].animates).toEqual([
			{ type: 'scale', args: [2, 2] },
		])

		animation.scale(2, 3).step()
		animation.scale().step()
		expect(animation.export().actions.map(action => action.animates)).toEqual([
			[{ type: 'scale', args: [2, 3] }],
			[{ type: 'scale', args: [1, 1] }],
		])
	})

	it('supports translateZ with default 0', () => {
		const animation = createAnimation()
		animation.translateZ(20).step()
		animation.translateZ().step()
		expect(animation.export().actions.map(action => action.animates)).toEqual([
			[{ type: 'translateZ', args: [20] }],
			[{ type: 'translateZ', args: [0] }],
		])
	})
})
