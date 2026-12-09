import { geometryPage } from '../../geometry.js'

Page({
	...geometryPage('Default detail'),
	onReady() {
		wx.onWindowResize(({ size }) => {
			this.setData({ windowResizeGeometry: JSON.stringify(size) })
		})
		this.setData({ windowResizeGeometry: 'ready' })
	},
})
