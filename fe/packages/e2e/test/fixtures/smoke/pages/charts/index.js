Page({
	data: { charts: ['first', 'second'], result: '' },
	start(event) {
		this.startX = event.touches[0].x
		this.distance = 0
	},
	move(event) {
		this.distance = this.startX - event.touches[0].x
	},
	end(event) {
		this.setData({ result: event.currentTarget.id + ':' + Math.round(this.distance) })
	},
	tap() {
		this.setData({ result: 'tap' })
	},
})
