import { geometryPage } from '../../geometry.js'

Page({
	...geometryPage('Custom tab'),
	openDetail() {
		wx.navigateTo({ url: '/pages/detail/index' })
	},
})
