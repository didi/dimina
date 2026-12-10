Page({
	data: {
		copy: '这是测试'.repeat(12),
		label: 'Initial style',
		style: 'width: 24rpx',
		windowWidth: 0,
	},
	updateStyle() {
		this.setData({ label: 'Updated style', style: 'width: 16rpx' })
	},
	onResize({ size }) {
		this.setData({ windowWidth: size.windowWidth })
	},
})
