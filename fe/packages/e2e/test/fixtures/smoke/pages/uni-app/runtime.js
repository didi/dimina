'use strict'

exports.createPage = function (options) {
	Component({
		...options,
		methods: {
			...options.methods,
			__e(event) {
				const [[type, [[method]]]] = event.currentTarget.dataset.eventOpts
				if (event.type === type) this[method](event)
			},
		},
	})
}
