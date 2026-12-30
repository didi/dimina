App({
  onLaunch() {
    const { windowWidth, windowHeight } = wx.getWindowInfo()
    this.initialSize = [windowWidth, windowHeight].join(' × ')
  }
})
