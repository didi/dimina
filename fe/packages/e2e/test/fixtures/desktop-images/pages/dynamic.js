Page({
	data: {
		items: [{ id: 'dot' }, { id: 'square' }],
		dir: '/images/',
		name: 'dot',
		src: ['..', 'images', 'dot.svg'].join('/'),
	},
	onHide() {
		const src = './images/' + this.data.name + '.svg'
		getApp().hiddenImage = wx.getImageInfo({ src }).catch(error => error)
	},
})
