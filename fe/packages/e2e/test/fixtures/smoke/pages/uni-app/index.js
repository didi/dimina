'use strict'

// Like a uni-app mp-weixin entry, delegate registration to the runtime in another module.
const { createPage } = require('./runtime')
createPage({
	data: { $root: { count: 0 } },
	methods: {
		increment() {
			this.setData({ '$root.count': this.data.$root.count + 1 })
		},
	},
})
