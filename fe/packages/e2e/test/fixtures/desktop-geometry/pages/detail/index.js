import { geometryPage } from '../../geometry.js'

Page({
	...geometryPage('Default detail'),
	onReady() {
		wx.onWindowResize(({ size }) => {
			getApp().resizeWidths.detail.push(size.windowWidth)
			this.setData({ windowResizeGeometry: JSON.stringify(size) })
		})
		this.setData({ windowResizeGeometry: 'ready' })
	},
	onUnload() {
		// The detail listener is intentionally left for page teardown.
		wx.offWindowResize(getApp().temporaryListener)
	},
})
