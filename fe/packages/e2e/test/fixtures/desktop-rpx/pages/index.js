Page({
	data: {
		copy: '这是测试'.repeat(12),
		label: 'Initial style',
		style: 'width: 24rpx',
		wxsStyle: '',
		wxsStep: '',
		laterPhysicalMargin: '',
		windowWidth: 0,
	},
	updateStyle() {
		this.setData({ label: 'Updated style', style: 'width: 16rpx' })
	},
	overrideWxsMargin() {
		this.setData({ wxsStyle: 'margin-left: 20px', wxsStep: 'override' })
	},
	clearWxsOverride() {
		this.setData({ wxsStyle: 'width: 20px', wxsStep: 'clear' })
	},
	setLaterPhysicalMargin() {
		this.setData({ laterPhysicalMargin: 'margin-left: 20rpx', wxsStep: 'physical' })
	},
	onResize({ size }) {
		this.setData({ windowWidth: size.windowWidth })
	},
})
