Page({
	data: { charts: ['first', 'second'], result: '' },
	start(event) {
		this.startX = event.touches[0].x
		this.startClientX = event.touches[0].clientX
		this.distance = 0
		this.clientDistance = 0
	},
	move(event) {
		this.distance = this.startX - event.touches[0].x
		this.clientDistance = this.startClientX - event.touches[0].clientX
	},
	end(event) {
		this.setData({ result: [event.currentTarget.id, Math.round(this.distance), Math.round(this.clientDistance)].join(':') })
	},
	tap() {
		this.setData({ result: 'tap' })
	},
})
