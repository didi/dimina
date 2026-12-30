# Changelog

## [v1.9.5-beta.3] 2026-12-30

### 新增

- Android、iOS 和 HarmonyOS 支持将小程序[嵌入原生页面](./docs/MiniProgram-Integration.md#嵌入原生页面)。卡片和底部弹层可独立管理页面栈、显隐和关闭，容器尺寸变化时可通过 `wx.onWindowResize` 监听（#475）。

### 修复

- 修复 HarmonyOS 等平台上 `<input confirm-type="search" />` 的软键盘未显示「搜索」的问题。文本输入框也支持「发送」「下一步」「开始」和「完成」（#476）。
- 修复 Web 容器直接打开分包页面时的加载顺序，普通分包会先加载主包，独立分包可单独启动。
- 修复 WXSS 中含括号、转义字符或特殊空格的本地图片路径解析错误，避免将注释和字符串里的 `url()` 当成资源引用（#474）。

### 兼容性

- Android、iOS、HarmonyOS、Web 容器和 Desktop SDK 同步升级到 `1.9.5-beta.3`。HarmonyOS 高德地图扩展精确依赖同版本核心 SDK。
- 移动端内置 JSSDK 更新到 `1.1.8`（`versionCode 127`）。已有小程序包保留了 `confirm-type` 时，升级宿主 SDK 即可生效。要应用 WXSS 图片路径修复，请使用 DMCC `1.5.4` 重新编译小程序。

## [v1.9.5-beta.2] 2026-12-28

### 修复

- Android 多任务模式下，从最近任务切回宿主或点击胶囊隐藏后，重新打开同一小程序会优先恢复原页面栈，并将新入口参数交给 `App.onShow`（#471）。
- 修复 WXSS 的 `view`、`button` 等标签选择器覆盖组件类样式的问题。全局重置样式不再改变按钮的默认布局和字号（#452）。
- DMCC 遇到缺失的 WXML `import` 时会提示文件和行号并继续编译。仅含导入的页面也能启动，补回模板软链接后会自动重编。缺失的 `include` 和无效路径仍会报错（#472）。
- WXML 属性中的反引号和 `${this.name}` 等字面量按原文保留，混合属性中的 `{{...}}` 绑定可正常更新。DMCC 兼容性报告已正确识别 `wx.switchTab`（#472）。

### 兼容性

- Android、iOS、HarmonyOS、Web 容器和 Desktop SDK 同步升级到 `1.9.5-beta.2`。HarmonyOS 高德地图扩展精确依赖同版本核心 SDK。
- 移动端内置 JSSDK 更新到 `1.1.7`（`versionCode 126`）。要应用上述 WXML 和 WXSS 修复，请使用包含本次修复的 DMCC 重新编译小程序，并更新宿主 SDK。

## [v1.9.5-beta.1] 2026-12-26

### 新增

- Android、iOS 和 HarmonyOS 支持 `wx.miniapp.hideStatusBar()` 和 `wx.miniapp.showStatusBar()`。状态栏显隐随页面保留，小游戏可在 `game.json` 中设置 `showStatusBar`。

### 修复

- 修复网络状态和宿主扩展事件取消订阅后仍触发回调的问题。重新订阅时，旧消息不会投递给新监听器。
- HarmonyOS 优先使用目标页配置的背景色。目标页和全局窗口均未配置时，`wx.navigateTo` 尝试沿用来源页的全屏纯色背景，跳过透明或被裁剪的图层，减少切页闪色（#463）。
- DMCC 跟踪 Sass 的 `@use` 和 `@forward` 依赖。共享样式变更会触发增量编译，模块报错可定位到原文件。

### 兼容性

- Android、iOS、HarmonyOS、Web 容器和 Desktop SDK 同步升级到 `1.9.5-beta.1`。HarmonyOS 高德地图扩展精确依赖同版本核心 SDK。
- 移动端内置 JSSDK 更新到 `1.1.6`（`versionCode 125`）。使用状态栏接口时，请同时更新原生 SDK 和 JSSDK。
- iOS 最低系统版本升至 15.0。Android 和 iOS 的 MMKV 更新到 `2.5.0`。
- DMCC 升级到 Dart Sass 2。旧项目请将编译时除法迁移到 `math.div()`，将 `lighten()` 和 `darken()` 迁移到 `color.adjust()`，详见[迁移示例](./fe/packages/compiler/docs/typescript-less-scss-support.md#scss-和-sass)。

## [v1.9.4] 2026-12-21

### 新增

- `picker` 支持离线省市区和街道选择、`level` 与 `custom-item`。地区数据按需加载，缺少下级区划时停在已有层级，`detail.postcode` 为空字符串（#47）。
- `root-portal` 支持将内容挂载到页面根节点并保留组件状态和样式，`scroll-view` 支持 `scroll-into-view-offset`（#453、#455）。
- `movable-view` 和 `swiper` 支持鼠标拖动。Android `web-view` 支持双指缩放（#437、#456）。

### 修复

- 修复 `picker` 切换模式后沿用旧初值、跨月出现无效日期、时间范围联动和弹层受父元素变换影响的问题。修复 `slider` 接收数字字符串时产生类型警告的问题（#47、#58）。
- 修复组件属性更新时 JSON 类型丢失、模板参数绑定和外部样式类失效的问题。修复泛型组件默认实现的加载和初始属性传递（#439）。
- 修复本地图片路径解析、动态拼接资源、WXSS 选择器优先级和 WXML 混合表达式求值问题（#440 至 #442、#452、#454）。
- 修复 Android 重复进入同一路径时请求丢失、启动失败后残留最近任务和 QuickJS 启动较慢时跳过运行时加载的问题。WebView 创建失败时显示错误提示，避免异常导致宿主崩溃（#350、#438、#462）。
- iOS 页面脚本加载失败时显示返回或关闭入口。修复小游戏画布尺寸、触摸坐标及网络响应 JSON 数值解析问题（#59、#443、#448、#451）。
- 修复 HarmonyOS 调用 `applyUpdate` 后小程序可能无法重新打开的问题，以及桌面小程序重启后收不到窗口尺寸变化通知的问题（#429、#446）。
- 修复 Canvas 拦截页面滚动的问题，减少长表单更新时跨线程传递的数据量（#436、#447）。

### 兼容性

- Android、iOS、HarmonyOS、Web 容器和 Desktop SDK 同步升级到 `1.9.4`。HarmonyOS 高德地图扩展精确依赖同版本核心 SDK。
- 移动端内置 JSSDK 为 `1.1.2`（`versionCode 121`）。Android 和 HarmonyOS 的 QuickJS 更新至上游提交 `6daaa0f`。
- 请先升级宿主运行时，再部署使用新版 `modDefine` 的小程序包（#444）。
- 模板和泛型组件的编译修复需使用包含本次改动的 DMCC 重新编译小程序。依赖 `this.__extraInfo` 的旧 uni-app 包请从 `mp-weixin` 重新编译（#59）。

## [v1.9.4-beta.4] 2026-12-18

### 新增

- `root-portal` 支持将内容挂载到页面根节点，切换 `enable` 时保留组件状态和原有样式隔离规则（#455）。
- `scroll-view` 支持 `scroll-into-view-offset`，可在滚动到目标元素时指定偏移量。修复样式生效前定位不准、单轴滚动重置另一轴位置的问题（#453）。
- `movable-view` 和 `swiper` 支持鼠标拖动，指针快速移出组件后仍能继续拖动，松开时保留最后一次位移（#456）。

### 修复

- 修复 Canvas 拦截页面和覆盖层滚动的问题。`disable-scroll` 仅在画布绑定触摸处理函数时生效（#447）。
- 修复 iOS 小游戏画布尺寸和触摸坐标偏差，以及 `wx.request` 返回的 JSON 数值与 `JSON.parse` 结果不一致的问题（#448、#451）。
- `wx.connectSocket` 按大小写不敏感的方式合并同名请求头，保留最后传入的值。
- 修复以 `http` 开头的本地图片漏打包、WXSS 标签选择器优先级变化，以及 WXML 属性拼接时算术表达式求值错误的问题（#450、#452、#454）。

### 依赖更新

- Android 和 HarmonyOS 的 QuickJS 更新至上游提交 `6daaa0f`，同步更新调试器和 HarmonyOS 桥接补丁。

### 兼容性

- Android、iOS、HarmonyOS、Web 容器和 Desktop SDK 同步升级到 `1.9.4-beta.4`。HarmonyOS 高德地图扩展依赖同版本的核心 SDK。
- 编译器为 `1.5.1`，移动端内置 JSSDK 为 `1.1.0`（`versionCode 119`）。涉及图片打包、WXSS 和 WXML 的修复需重新编译小程序才能生效。

## [v1.9.4-beta.3] 2026-12-17

### 修复

- 修复 HarmonyOS 调用 `applyUpdate` 后小程序可能无法重新打开的问题。重启期间重复点击只打开一次页面，新的入口参数会传给 `App.onShow`（#446）。
- 修复组件属性更新时 JSON 值类型丢失及混合绑定结果不正确的问题（#439）。
- 修复包内图片在动态拼接路径、相对路径和旧版样式表中无法正确加载的问题（#440、#441、#442）。
- 修复页面或组件脚本执行失败后仍进入就绪流程的问题，失败的注册可重新尝试（#443）。
- 修复异步加载或提前引用组件时，页面和组件配置可能丢失或关联错误的问题（#444）。

### 兼容性

- Android、iOS、HarmonyOS、Web 容器和 Desktop SDK 同步升级到 `1.9.4-beta.3`。HarmonyOS 高德地图扩展依赖同版本的核心 SDK。
- 编译器版本保持 `1.4.2`，移动端内置 JSSDK 更新到 `1.0.109`（`versionCode 110`）。发布采用新版 `modDefine` 配置参数的小程序包前，请先升级宿主运行时。新运行时兼容旧包（#444）。

## [v1.9.4-beta.2] 2026-12-15

### 新增

- Android 的 `web-view` 支持双指缩放网页，默认隐藏屏幕上的缩放按钮（#437）。

### 修复

- 修复 Android 复用小程序、以不同参数重新进入同一路径时，`App.onShow` 中通过 `wx.nextTick` 发起的 `wx.request` 偶尔未发出且没有回调的问题（#438）。
- 修复从子页返回后，父页重载期间的请求仍可能发往已关闭子页的问题（#438）。

### 兼容性

- Android、iOS、HarmonyOS、Web 容器和 Desktop SDK 同步升级到 `1.9.4-beta.2`。HarmonyOS 高德地图扩展依赖同版本的核心 SDK。
- 编译器为 `1.4.2`，移动端内置 JSSDK 为 `1.0.106`（`versionCode 107`）。

## [v1.9.4-beta.1] 2026-12-14

### 优化

- 优化长表单弹窗的渲染性能。同一次渲染只遍历一次 WXML 节点树，后续更新仅同步变化的节点，减少弹窗展开时的跨线程通信（#436）。
- 桌面小程序默认按 414 的逻辑宽度缩放，高度随窗口比例变化，页面铺满窗口。设置 `resizable: true` 时仍按实际宽高重排（#429）。

### 修复

- 修复嵌套字段更新后自定义事件读取到旧 `dataset` 和 `mark` 的问题，恢复冒泡事件中目标节点与监听节点各自的坐标。
- Android 按接收顺序处理渲染层消息和内嵌网页回调，避免网页消息先于节点更新或卸载生效。
- Web 和桌面端支持 `wx.offWindowResize`，页面卸载时清理页面监听。修复桌面小程序重启后收不到窗口尺寸变化通知的问题（#429）。
- iOS 通过 Swift Package 自动打包 JSSDK，安装和复用时校验运行时文件。Swift Package 的 `JsApp.bundle` 中存在无效的同名小程序时，SDK 会回退到宿主提供的有效包。

### 兼容性

- Android、iOS、HarmonyOS、Web 容器和 Desktop SDK 同步升级到 `1.9.4-beta.1`。HarmonyOS 高德地图扩展依赖同版本的核心 SDK。
- 编译器为 `1.4.2`，移动端内置 JSSDK 为 `1.0.105`（`versionCode 106`）。

## [v1.9.3] 2026-12-11

### 新增

- HarmonyOS 支持由宿主拦截 `wx.request`、上传、下载和 WebSocket，统一校验目标地址并注入请求头。WebSocket 拦截需由宿主提供可校验 TLS 并拒绝重定向的传输工厂（#426）。
- Desktop SDK 支持 Intel macOS（x64）。桌面小程序默认使用 414×736 的逻辑视口，可通过 `resizable: true` 让页面随窗口大小重排（#421）。
- `navigateTo` 支持 `EventChannel`。`request` 和 `downloadFile` 支持取消传输及响应头事件，并分别支持分块数据和下载进度。
- `wx.showModal` 支持可编辑文本，新增导航栏加载提示、离开页面前确认和批量存储 API。常用表单组件支持 `model:*` 双向绑定。
- 地图增加选点和地面覆盖物能力（#409）。

### 修复

- Android、iOS、HarmonyOS 和 Web 按指定模块与事件分发 `wx.extBridge` 调用，即使扩展事件与内置 API 同名，也能触发宿主回调。普通 API 可继续传入业务字段 `module`（#428）。
- 修复 `switchTab` 后页面栈与可见状态不同步的问题，保留 Tab 加载过程中继续打开的页面（#427）。
- 修复桌面 `rpx` 在固定及可调整视口中的换算，并适配 WXSS 和内联样式。修复隐藏 TabBar 后的空间占用，以及桌面状态栏、胶囊和顶部输入区域的布局（#419、#420、#423）。
- 修复 Android 因旧任务中的 `Parcelable` 参数无法解析而启动失败的问题，改善原生 TabBar 的文本裁切和地图的背景、缩放与手势处理（#422、#424）。
- 修复 uni-app Vue 2 小程序的 `$root` 渲染及逻辑层启动问题，修复动态 `styleIsolation`、`SelectorQuery.in()` 作用域及组件事件归属（#415 至 #418）。
- 移动端 JSSDK 包仅包含运行时入口及其依赖。

### 依赖更新

- Android 和 HarmonyOS 的 QuickJS 更新至上游提交 `1febd3c`，同步更新调试器与 HarmonyOS 桥接补丁。

### 兼容性

- Android、iOS、HarmonyOS、Web 容器和 Desktop SDK 统一升级到 `1.9.3`。HarmonyOS 高德地图扩展与核心 SDK 使用相同版本。
- 编译器为 `1.4.2`，移动端内置 JSSDK 为 `1.0.103`（`versionCode 104`）。启用新版 `rpx` 换算或动态 `styleIsolation` 时需使用新版 DMCC 重新编译小程序。

## [v1.9.3-beta.11] 2026-12-10

### 修复

- 修复 Android 启动或恢复小程序时，旧任务中无法解析的 `Parcelable` 参数导致启动失败的问题。恢复时跳过损坏的任务，Activity 收到无效的 `onNewIntent` 时保留当前页面和 Intent。

### 兼容性

- Android、iOS、HarmonyOS、Web 容器和 Desktop SDK 同步升级到 `1.9.3-beta.11`。HarmonyOS 高德地图扩展依赖同版本的核心 SDK。

## [v1.9.3-beta.10] 2026-12-10

### 新增

- DMCC 和运行时按页面逻辑宽度换算 WXSS 与内联样式中的 `rpx`。桌面固定视口在窗口缩放时保持逻辑宽度，可调整视口随页面宽度变化重新换算。已有小程序包可用新版 DMCC 重新编译以启用这套换算。

### 修复

- 调整 Android 原生 TabBar 的文本行高，避免标签文字被裁切（#424）。
- 修复移动端 JSSDK 打包范围，排除文档站和其他 Web 入口的资源。

### 构建工具

- Web 容器构建分批并发复制静态资源，缩短输出耗时。
- 更新 Vite、Sass 和 Oxlint。

### 兼容性

- Android、iOS、HarmonyOS、Web 容器和 Desktop SDK 同步升级到 `1.9.3-beta.10`。HarmonyOS 高德地图扩展依赖同版本的核心 SDK。
- 编译器为 `1.4.2`，移动端内置 JSSDK 为 `1.0.100`（`versionCode 101`）。

## [v1.9.3-beta.9] 2026-12-10

### 新增

- Desktop SDK 增加 Intel macOS（x64）运行时构建和发布支持。

### 修复

- 修正 Android 原生地图的触点坐标和事件时间，改善双指及双击缩放。地图隐藏或卸载时取消进行中的手势（#422）。
- Android 高德地图应用 `minScale` 和 `maxScale` 限制。`regionchange` 开始时区分手势与程序更新，结束时区分拖动、缩放和程序更新。

### 构建工具

- pnpm 更新到 `12.28.0`。Desktop Tests 的安装步骤支持在 registry 请求暂时失败时重试。

### 兼容性

- Android、iOS、HarmonyOS、Web 容器和 Desktop SDK 同步升级到 `1.9.3-beta.9`。HarmonyOS 高德地图扩展依赖同版本的核心 SDK。
- 编译器为 `1.4.1`，移动端内置 JSSDK 为 `1.0.98`（`versionCode 99`）。

## [v1.9.3-beta.8] 2026-12-09

### 新增

- 桌面小程序默认按 414×736 的逻辑视口运行，窗口缩放时页面等比缩放。设置 `resizable: true` 可让页面随窗口大小重排。Desktop SDK 的 `openApp` 支持指定初始窗口宽高（#421）。

### 修复

- 修复 Android 地图被页面容器的纯色背景遮挡的问题，地图周围底色和上方的页面控件可正常显示（#422）。

### 依赖更新

- QuickJS 更新至上游提交 `1febd3c`，同步更新调试器和 HarmonyOS 补丁。

### 文档

- 完善文档站导航及桌面容器、地图接入和原生组件承载说明。

### 兼容性

- Android、iOS、HarmonyOS、Web 容器和 Desktop SDK 同步升级到 `1.9.3-beta.8`。HarmonyOS 高德地图扩展依赖同版本的核心 SDK。
- 编译器为 `1.4.1`，移动端内置 JSSDK 为 `1.0.97`（`versionCode 98`）。

## [v1.9.3-beta.7] 2026-12-09

### 修复

- Web 容器和桌面端调用 `wx.hideTabBar()` 后释放页面底部预留空间，`wx.showTabBar()` 会恢复预留高度（#419）。
- 桌面小程序提供 20 px 的状态栏和顶部拖动区域，胶囊位置随之调整。切换缓存 tab、页面离场和窗口缩放时，各页面读取自己的视口尺寸。小游戏的画布保留顶部触摸输入（#420）。

### 文档

- 文档站支持切换主题，新增框架架构、页面生命周期、触摸事件和 WebSocket 图解。

### 兼容性

- Android、iOS、HarmonyOS、Web 容器和 Desktop SDK 同步升级到 `1.9.3-beta.7`。HarmonyOS 高德地图扩展依赖同版本的核心 SDK。
- 编译器版本为 `1.4.1`，移动端内置 JSSDK 为 `1.0.96`（`versionCode 97`）。同一包内的本地 JS/TS 动态 `import()` 需要配套构建的编译器和运行时。

## [v1.9.3-beta.6] 2026-12-08

### 修复

- 修复 `<image>` 加载成功、失败和缓存命中时的事件归属，`target` 与 `currentTarget` 均携带图片的 `id` 和 `dataset`（#418）。
- 对齐表单、轮播、下拉刷新、画布等组件的事件数据，补齐输入框聚焦时的键盘高度，修复原生 WebView 消息的实例归属和 `dataset` 隔离。

### 兼容性

- Android、iOS、HarmonyOS、Web 容器和 Desktop SDK 同步升级到 `1.9.3-beta.6`。HarmonyOS 高德地图扩展依赖同版本的核心 SDK。
- 编译器为 `1.4.1`，内置 JSSDK 为 `1.0.96`（`versionCode 97`）。

## [v1.9.3-beta.5] 2026-12-07

### 修复

- 修复运行时动态配置的 `styleIsolation` 未生效，以及嵌套 `virtualHost` 组件的样式隔离范围被覆盖的问题（#416）。
- 修复 `SelectorQuery.in()` 接收 uni-app `$scope` 包装对象时查不到组件节点的问题（#417）。

### 兼容性

- Android、iOS、HarmonyOS、Web 容器和 Desktop SDK 同步升级到 `1.9.3-beta.5`。HarmonyOS 高德地图扩展依赖同版本的核心 SDK。
- 编译器为 `1.4.1`，内置 JSSDK 为 `1.0.93`（`versionCode 94`）。使用动态 `styleIsolation` 的小程序需用新版编译器重新编译。

## [v1.9.3-beta.4] 2026-12-07

### 修复

- 修复 uni-app Vue 2 小程序在逻辑层 Worker 中误走浏览器分支，触发 `document is not defined` 和启动超时的问题（#415）。

### 依赖更新

- 更新 Oxc 解析器及其 WebAssembly 绑定、Playwright 测试依赖。

### 兼容性

- Android、iOS、HarmonyOS、Web 容器和 Desktop SDK 同步升级到 `1.9.3-beta.4`。HarmonyOS 高德地图扩展依赖同版本的核心 SDK。
- 内置 JSSDK 为 `1.0.90`（`versionCode 91`），编译器版本为 `1.4.0`。

## [v1.9.3-beta.3] 2026-12-04

### 优化与修复

- 修复 uni-app Vue 2 小程序在页面、组件、具名模板和插槽中读取 `$root` 数据的问题。`model:*` 将输入写回所属的页面或组件。
- 更新前端和桌面端依赖。

### 文档

- 新增小程序接入指南，说明如何编译小程序、制作内置包和接入各端宿主。

### 兼容性

- Android、iOS、HarmonyOS、Web 容器和 Desktop SDK 同步升级到 `1.9.3-beta.3`。HarmonyOS 高德地图扩展依赖同版本的核心 SDK。
- 仓库内置 JSSDK 更新到 `1.0.89`（`versionCode 90`），编译器版本为 `1.4.0`。

## [v1.9.3-beta.2] 2026-12-03

### 新增

- `wx.showModal` 支持可编辑文本和占位提示，确认时返回输入内容。新增导航栏加载提示和页面离开前确认 API。
- 新增 `wx.onUnhandledRejection`、`wx.onPageNotFound` 及对应的取消监听 API，支持同步和异步批量读写存储。
- 常用表单组件支持 `model:*` 双向绑定。自定义组件支持 `virtualHost`、`componentGenerics` 和 WXS 渲染层事件。

### 优化与修复

- `wx.navigateTo` 校验 10 层页面栈上限，点击 TabBar 时向页面派发 `onTabItemTap`。
- `setData` 支持数组索引路径，跳过值为 `undefined` 的字段，并限制 observer 中嵌套更新的轮次。
- 编译器复用 Worker，限制样式编译的并发数，并减少模板解析和样式处理中的重复工作。

### 兼容性

- Android、iOS、HarmonyOS、Web 容器和 Desktop SDK 同步升级到 `1.9.3-beta.2`。HarmonyOS 高德地图扩展依赖同版本的核心 SDK。
- 编译器为 `1.4.0`，仓库内置 JSSDK 为 `1.0.88`。原生端使用本次新增的共享运行时能力时，需要重新生成并同步 JSSDK 资源。

## [v1.9.2] 2026-11-27

### 修复

- 修复 Android 上 `wx.reLaunch` 的回调和页面生命周期时序，确保先返回成功回调，再卸载旧页面并初始化目标页。重启过程中会释放旧页面资源，避免迟到的 WebView 回调重新绑定到已卸载页面（#404）。
- 修复 HarmonyOS 上多页返回和 `wx.reLaunch` 的 `onUnload` 派发，按实际出栈页面触发，并在重启时卸载已加载的旧 Tab 页面（#404）。
- 更新 Android Gradle Wrapper 的下载配置，使用官方 Gradle 9.6.1 分发包并校验 SHA-256。
- Android、HarmonyOS 使用的 QuickJS 更新到上游提交 `25197744030a9659b5a6e6f861ae78981b5fce07`，纳入上游数组分配溢出检查等修复，并同步更新调试器和 HarmonyOS 桥接补丁。

### 兼容性

- Android、iOS、HarmonyOS、Web 容器与 Desktop SDK 统一升级到 `1.9.2`。高德地图可选适配器与核心 SDK 使用相同版本。
- 编译器为 `1.3.3`，内置 JSSDK 为 `1.0.80`。

## [v1.9.1] 2026-11-24

### 优化与修复

- `video` 支持播放 `wx.chooseVideo` 返回的本地视频，原生端支持临时文件的 Range 请求。视频参与页面 CSS 层叠，切换 `controls` 时继续播放（#401）。
- 修复 Taro 等包含大量具名模板的小程序卡在视图编译阶段的问题。编译器共享模板作用域和渲染函数，并减少生成 source map 时的重复处理（#403）。
- 将 Playground 的 Pages 产物上传与部署拆分，缓解上传完成后立即查询产物时的可见性竞态。

### 兼容性

- Android、iOS、HarmonyOS、Web 容器与 Desktop SDK 统一升级到 `1.9.1`。高德地图可选适配器与核心 SDK 使用相同版本。
- 编译器为 `1.3.3`，内置 JSSDK 为 `1.0.80`。具名模板修复在使用新版编译器重新编译后生效。视频更新需要同步更新原生 SDK 和内置 JSSDK。

## [v1.9.0] 2026-11-23

### 新增

- 新增 macOS、Windows、Linux 桌面小程序运行时，提供独立窗口 SDK，支持 Electron、Tauri、Qt 和 .NET 客户端接入。
- 桌面端支持网络请求、上传下载、TCP/UDP、存储、文件选择、剪贴板、扫码和 BLE，并沿用移动端的标准 `wx` API。
- 增加桌面 SDK 的跨平台测试与自动发布流程，统一调用库和运行时版本，提供平台 SDK 包及校验和。
- Android、iOS 和 HarmonyOS 支持通过 `dimina-image://` 复用宿主注册的图片资源（#394）。
- Android、iOS、HarmonyOS 和 Web 支持全局键盘高度监听 `wx.onKeyboardHeightChange` 和 `wx.offKeyboardHeightChange`（#400）。
- Web 支持导出启动诊断，移动和桌面宿主支持导出启动及桥接诊断，便于排查加载失败和运行时问题。

### 优化与修复

- Web 与桌面端共用应用列表、搜索、状态提示和 Logo 处理，完善桌面窗口的打开、关闭和加载表现。
- 完善原生图片预览与资源路径解析，统一跨端模态弹窗的分割线和布局。
- 将 Android 容器销毁时的 WebSocket 清理改为异步，避免阻塞主线程（#395）。
- 修复 Windows 换行转换导致 API 清单检查误报过期的问题。

### 兼容性

- Android、iOS、HarmonyOS、Web 容器和 Desktop SDK 统一升级到 `1.9.0`。高德地图可选适配器与核心 SDK 使用相同版本。
- 桌面 SDK 的 macOS 制品仅提供 ARM64（#391）。
- 编译器为 `1.3.2`，内置 JSSDK 为 `1.0.79`。宿主图片和键盘高度监听需要同步更新原生 SDK 和内置运行时资源。

## [v1.9.0-beta.2] 2026-11-17

- Android、iOS 和 HarmonyOS 支持通过 `dimina-image://` 协议复用宿主图片资源（#394）。
- 修复 HarmonyOS HAR 发布时缺少精确预发布版本更新日志的问题（#390）。
- Desktop SDK 的 macOS 发布调整为仅提供 ARM64（#391）。
- Android、iOS、HarmonyOS 核心 SDK 与高德地图适配器同步升级到 `1.9.0-beta.2`；Desktop SDK 在发布时从标签注入版本。
- 编译器和 JSSDK 继续采用独立版本；宿主图片能力需同步更新原生 SDK 和渲染资源。

## [v1.8.2] 2026-11-11

### 新增

- Web 演示应用新增 AI 小程序工作区，支持接入自有模型、本地编译与预览、继续编辑、版本恢复及源码导入导出。
- `web-view` 新增 Dimina 扩展属性 `embedded`，以 iframe 承载局部 H5，支持 CSS 布局、滚动、输入和消息通信（#372）。
- 支持页面下拉刷新、主动刷新和停止刷新，以及页面滚动、触底事件，支持 Page 与 Component 页面（#373）。

### 优化与修复

- 修复 `picker` 短按打开后被浏览器补发点击立即关闭的问题，统一遮罩、取消和确认的手势处理（#374）。
- 完善网络二进制数据处理、存储配额计算、导航返回及资源销毁逻辑。
- HarmonyOS 按底包和 JSSDK 各自的资源版本判断更新，不再依赖宿主应用 `versionCode` 的变化；MMKV 升级到 2.4.3。
- Android、HarmonyOS 使用的 QuickJS 升级到上游提交 `e585640ffa2cf88ce7c2d587583c6fe15928ec2f`，保留调试器及鸿蒙桥接补丁。
- 完善 Web 生成工作区的导航与预览状态，并修复浏览器编译器样式工具的静态、动态导入冲突警告。

### 兼容性

- Android、iOS 和 HarmonyOS SDK 统一升级到 1.8.2，高德地图可选适配器与核心 SDK 使用相同版本。
- 编译器为 1.3.1，JSSDK 为 1.0.76；使用新增运行时能力时需同步更新 Service 和 Render 资源。
- `embedded` 是 Dimina 扩展属性，不属于微信小程序规范；跨平台项目需提供平台分支或降级方案。

## [v1.8.1] 2026-11-05

### 新增

- Android、iOS 和 HarmonyOS 支持注册并复用宿主字体，小程序通过 `wx.loadFontFace` 按需加载，支持页面与小程序全局作用域（#370）。
- 原生三端支持独立配置胶囊背景色与图标颜色，并支持透明度（#368）。

### 优化

- Android、HarmonyOS 使用的 QuickJS 升级到上游提交 `712e8c0`，同步适配调试器与二进制桥接补丁。
- 完善自定义组件生命周期、节点移动与 relations 顺序处理。

### 修复

- 修复自定义组件深层属性更新与模板绑定解析，改善 Taro 等编译产物的兼容性（#369）。
- 修复 Android 视频解码仅按 MIME 选择硬件解码器时，小尺寸 H.264 素材可能配置失败的问题；改为按完整格式匹配可用解码器。

### 兼容性

- Android、iOS 和 HarmonyOS SDK 统一升级到 1.8.1，高德地图可选适配器与核心 SDK 使用相同版本。
- 编译器升级到 1.3.0，JSSDK 升级到 1.0.74；字体与组件更新需同步更新 Service、Render 产物，模板绑定相关修复需使用新版编译器重新编译小程序。

## [v1.8.0] 2026-10-20

### 优化

- 原生三端的文件与视频帧桥接支持二进制数据传输，减少大文件和 RGBA 像素的 JSON / Base64 转换。
- Canvas 像素传输新增原生二进制通道和 RLE32 压缩，优化 WebGL 纹理上传与 libpag 播放链路；不支持二进制通道的容器保留兼容路径。
- Android 视频解码增加原生 YUV 转 RGBA；iOS 优化 BGRA 通道转换，并按指定范围读取文件，补齐二进制写入的 `offset` / `length` 参数（#359）。
- HarmonyOS 完善视频解码器能力检查、NV12 输出、seek 与缓冲区生命周期，并为视频 PAG 增加原生显示时钟调度。

### 修复

- 修复 WebGL 扩展中的 ASTC 纹理常量采集，以及小游戏 Canvas 帧呈现问题（#358）。
- 修复 Android 从最近任务恢复小程序时，Intent 使用 BootClassLoader 反序列化 `MiniProgram` 导致的崩溃（#361）。

### 兼容性

- Android、iOS 和 HarmonyOS SDK 版本统一升级到 1.8.0，高德地图可选适配器与核心 SDK 使用相同版本。
- 编译器保持 1.2.2，JSSDK 为 1.0.72；使用新版二进制传输与播放优化时，需同步更新原生 SDK、Service 和 Render 产物。

## [v1.7.7] 2026-10-08

### 新增

- 原生三端的逻辑层新增 `WXWebAssembly`，通过 WAMR 解释器执行 Wasm，支持函数 imports、导出调用和内存扩容；Web 使用浏览器的 WebAssembly。编译器保留 `.wasm`、`.wasm.br`、`.pag` 和 `.mp4` 二进制资源，支持 `libpag-miniprogram@4.5.85` 接入。
- 新增 `wx.createVideoDecoder()`，支持视频逐帧 RGBA 输出、seek、停止、移除和事件订阅；原生三端使用系统解码器，Web 使用 MP4Box 与 WebCodecs，不输出音轨。
- 原生 Canvas 桥接支持同步返回 WebGL 查询、资源创建和像素读取结果；Web 的 WebGL Canvas 通过 OffscreenCanvas 交给逻辑 Worker 绘制，并同步执行浏览器 WebGL 调用。
- 新增 libpag 示例，覆盖静态 PAG、视频 PAG 和动画播放。

### 修复

- 修复 HarmonyOS 调试模式下重复启动或宿主升级时，内置底包和 JSSDK 可能覆盖已安装较新版本的问题；调试开关不再参与发布包安装与版本决策（#353）。
- 修复页面 query 含嵌套 URL 或多个问号时被截断的问题，共享路径解析与 iOS 原生路径解析均保留首个问号之后的完整 query（#354）。
- 修复原生小游戏首次启动时 WebGL 扩展常量缺失导致纹理上传失败的问题；扩展查询同步返回当前上下文的真实常量，并补齐小游戏 WebGL 初始化与绘制桥接回归（#358）。

### 兼容性

- Android、iOS 和 HarmonyOS SDK 版本统一升级到 1.7.7，高德地图可选适配器与核心 SDK 使用相同版本。
- 编译器升级到 1.2.2，JSSDK 升级到 1.0.51；新增 Wasm、视频解码和同步 WebGL 能力需同时更新原生 SDK、Service 和 Render 产物。
- iOS 的 `WXWebAssembly` 要求 iOS 17.4 及以上版本，其他 SDK 功能的最低系统版本不变。原生 Wasm 覆盖 libpag 所需能力，暂不支持完整 WebAssembly JavaScript 标准、SIMD、线程或 WASI。
- Web 的 WebGL 依赖 OffscreenCanvas / Worker WebGL，视频解码另需安全上下文与 WebCodecs，并取决于浏览器编码支持。Android、iOS 已有模拟器绘制回归；HarmonyOS 尚未完成完整 API 20 SDK 构建及 ArkWeb、系统解码设备验收，三端真机效果与性能仍需验证。

## [v1.7.6] 2026-09-24

### 新增

- iOS 主仓库新增可选的 `DiminaMapAMap` Swift Package product，可通过同一个仓库 URL 接入核心 SDK 和高德地图适配器；高德 XCFramework 使用固定 URL 和 SHA-256 校验。
- iOS 新增 Objective-C 宿主接入接口及示例，方便现有 Objective-C 应用使用 Dimina。

### 优化

- iOS 地图发布流程增加主仓库地图 product 构建验证，并保留离线 Swift Package 接入方式。

### 兼容性

- Android、iOS 和 HarmonyOS SDK 版本统一升级到 1.7.6，高德地图可选适配器与核心 SDK 使用相同版本。
- 编译器保持 1.2.1，JSSDK 保持 1.0.49。
- iOS 高德二进制继续复用 v1.7.5 Release 的固定附件和校验值；仍需将 `AMap.bundle` 复制到宿主主 bundle，且不支持 arm64 模拟器。

## [v1.7.5] 2026-09-23

### 新增

- 补齐高德地图可选适配器的独立发布配置：Android Maven 制品、iOS Swift Package 发布附件和 HarmonyOS HAR，宿主可按需接入。
- iOS 新增 `DMPApp.setDebugMode`，复用小程序实例时同步刷新调试配置；vConsole 仅跟随显式的 `isDebugMode`，配置用于后续创建的 Service 和页面。

### 优化

- Android、HarmonyOS 改善输入框与软键盘的焦点管理。
- 优化组件按压反馈，滚动或触摸移动超过阈值时取消 hover 状态。

### 修复

- 修复旧版 Android WebView 因不支持的 JavaScript 语法和 `Object.hasOwn` 导致小程序初始化停滞的问题，容器构建目标兼容 Chrome 83。
- 修复 Android 拍照、录像未申请相机运行时权限导致的崩溃；拒绝授权或启动相机失败时安全结束调用。
- 修复 Android 胶囊“重新进入小程序”和 `wx.reLaunch` 可能产生重复最近任务卡片的问题，并完善任务查找与保活重入时的入口信息更新。
- 修复 iOS 远程包 `modules` 缺失或为空时拒绝已声明页面的问题，支持从主包和分包页面声明补全映射，并保持小游戏入口独立处理。
- 修复 iOS 混合宿主中替换小程序根页面时丢失宿主导航栈、无法返回宿主的问题。
- 修复 HarmonyOS 无底包远程安装后重开或冷启动时未恢复缓存配置的问题；启动失败会结束等待、回调失败并允许重试，配置不完整时保留历史包。
- 修复 vConsole 内嵌 CSS source map 导致的构建警告，并重置 Web 容器导航操作区域的默认列表样式。

### 兼容性

- Android、iOS 和 HarmonyOS SDK 版本统一升级到 1.7.5，高德地图可选适配器与核心 SDK 使用相同版本。
- 编译器版本保持 1.2.1，JSSDK 版本为 1.0.49。

## [v1.7.4] 2026-09-17

### 新增

- Android、iOS 和 HarmonyOS 新增 `destroyAllMiniPrograms`，宿主可统一销毁前台、后台保活及跨小程序来源实例，同时保留已安装包和持久化数据。

### 优化

- 三端重新进入保活中的小程序时，会用本次入口更新 `App.onShow` 和 `getEnterOptionsSync()` 的路径、query、场景及来源信息；页面栈保持不变，也不会重复触发当前页的 `Page.onShow`。

### 修复

- 修复连续调用 `showLoading`、`hideLoading` 或用新提示替换旧提示时，旧的关闭动画或定时任务误关新提示的问题。
- 修复 Android 启动遮罩在小程序名称为空、仅含空格或运行中变更时，首字显示异常或崩溃的问题。

### 兼容性

- Android、iOS 和 HarmonyOS SDK 版本统一升级到 1.7.4。
- HarmonyOS 高德地图扩展模块 `@didi-dimina/map-amap` 与核心 SDK 同步升级到 1.7.4。
- 编译器版本保持 1.2.1，JSSDK 升级到 1.0.46。

## [v1.7.3] 2026-09-15

### 新增

- Android、iOS 和 HarmonyOS 的 `FileSystemManager` 支持在 `wx.env.USER_DATA_PATH` 下持久化文件，补齐目录、读写、删除、遍历、状态查询、复制和重命名的同步与异步接口。
- 三端新增宿主管理小程序包能力，可查询已安装状态和版本，并从本地 Dimina ZIP 安装、升级、替换或降级小程序；安装失败时保留旧包。
- 三端支持配置胶囊显隐和默认启动遮罩；Android 另可关闭独立小程序任务卡片，让页面进入宿主任务栈。

### 修复

- `wx.request` 会将 GET、HEAD 和 DELETE 请求中的对象参数统一编码到 URL query，数组使用重复键，空值不发送，三端不再携带请求体。
- HarmonyOS 收到空 JSON 响应时不再执行 `JSON.parse`，避免无内容响应触发解析错误。

### 兼容性

- Android、iOS 和 HarmonyOS SDK 版本统一升级到 1.7.3。
- HarmonyOS 高德地图扩展模块 `@didi-dimina/map-amap` 与核心 SDK 同步升级到 1.7.3。
- 编译器版本保持 1.2.1，JSSDK 升级到 1.0.45。
- `oxc-parser` 升级到 0.149.0，Vitest 与覆盖率工具升级到 5.0.0。

## [v1.7.2] 2026-09-11

### 新增

- vConsole 的 `MiniProgram Storage` 面板支持使用 JSON 新增和编辑值，并可在确认后删除当前小程序的 MMKV 数据；操作完成后会重新读取原生存储。

### 优化

- Android 调试模式改为完全由宿主控制，在 Debug 和 Release AAR 中均可显式开启或关闭，默认保持关闭。
- 更新 `cssnano`、`magic-string`、`oxlint` 和 Node.js 类型定义。

### 兼容性

- Android、iOS 和 HarmonyOS SDK 版本统一升级到 1.7.2。
- HarmonyOS 高德地图扩展模块 `@didi-dimina/map-amap` 与核心 SDK 同步升级到 1.7.2。
- 编译器版本保持 1.2.1，JSSDK 升级到 1.0.44。

## [v1.7.1] 2026-09-10

### 新增

- 调试模式下将逻辑线程的 `console.log/info/warn/error/debug` 转发到 vConsole，并在页面通道就绪前暂存最多 200 条启动日志。
- vConsole 新增只读的 `MiniProgram Storage` 面板，按当前 `appId` 读取原生 MMKV 数据，与 WebView 浏览器存储分开展示。

### 优化

- `wx.request` 的请求及成功、失败结果可在 vConsole Network 面板中查看；上传、下载和 WebSocket 流量暂不采集。
- Android、iOS 和 HarmonyOS 统一调试开关与 pageFrame 的 vConsole 初始化时机，未开启调试时不采集上述数据。

### 兼容性

- Android、iOS 和 HarmonyOS SDK 版本统一升级到 1.7.1。
- HarmonyOS 高德地图扩展模块 `@didi-dimina/map-amap` 与核心 SDK 同步升级到 1.7.1。
- 编译器版本保持 1.2.1，JSSDK 升级到 1.0.43。

## [v1.7.0] 2026-09-10

### 新增

- Android、iOS、HarmonyOS 和 Web 支持隐藏并保留小程序实例；再次打开时恢复原页面栈和运行状态，并按容量、超时或内存压力回收后台实例。
- 四端新增可扩展的地图 provider，提供高德地图适配与基础 MapContext 能力；地图厂商依赖和平台 Key 由宿主按需接入。

### 优化

- 隐藏期间暂停业务定时器和普通消息回调，恢复后按原顺序继续执行；退出、重启和跨小程序导航等终止性回调不受影响。
- PickerView 根据容器尺寸变化重新计算布局，保留挂载阶段的受控选中值。
- Input 和 Textarea 在输入法组词期间不再派发中间态 `bindinput`，选词完成后只派发一次最终值。
- Android 优先使用运行时 WindowInsets 和刘海区域计算状态栏高度，资源尺寸仅作为回退。

### 兼容性

- Android、iOS 和 HarmonyOS SDK 版本统一升级到 1.7.0。
- HarmonyOS 高德地图扩展模块 `@didi-dimina/map-amap` 与核心 SDK 同步升级到 1.7.0。
- 编译器版本保持 1.2.1，JSSDK 升级到 1.0.40。

## [v1.6.2] 2026-09-01

### 修复

- 修复 HarmonyOS 关闭小程序时没有退出动画的问题；关闭时一次性弹出小程序占用的原生路由，保留宿主页面及来源小程序页面。

### 兼容性

- Android、iOS 和 HarmonyOS SDK 版本统一升级到 1.6.2。

## [v1.6.1] 2026-08-31

### 新增

- Android、iOS、HarmonyOS 和 Web 支持配置虚拟文件协议前缀，统一向运行时注入 `globalThis.__VIRTUAL_FILE_PREFIX__`，文件 API、资源拦截及原生组件不再依赖固定的 `difile://`。
- `getFileSystemManager()` 将原型方法绑定为可枚举的实例属性，兼容 Taro 等依赖 `Object.keys()` 探测文件 API 的框架。
- Web 小程序列表支持根据横向滚动位置自动显示或隐藏导航按钮。

### 优化

- DMCC 视图编译器缓存共享命名模板、可选链改写及源码定位结果；在 63 页面 Taro UI 参考项目中，视图编译耗时由约 41.7 秒降至约 4.9 秒，并避免缓存键重复持有大段源码。
- Web bridge 启动协议统一校验 service、render 资源及首屏 `domReady`，通过 `resourceLoadId` 隔离过期回包，避免启动遮罩提前消失或永久等待。
- 优化 Canvas 2D `save`、`restore`、`reset` 状态反馈和批次压缩；小游戏首个上屏 Canvas 挂载后复用 `domReady` 就绪契约。
- 完善 HarmonyOS 图片写入、编码器版本兼容和直播播放器错误传播，并补充本地测试工作流及依赖校验。
- MMKV 升级到 2.4.2，Vue 升级到 3.5.42，`oxc-parser` 升级到 0.147.0。

### 修复

- 修复 Page 默认 `data` 对象在多个页面实例之间共享，导致实例状态相互污染的问题。
- 修复 HarmonyOS 胶囊按钮与 TabBar 事件回调不可由宿主组件传入的问题。
- 修复 Canvas 状态恢复时反馈序列不完整，以及小游戏首屏就绪后启动遮罩未及时关闭的问题。
- 修复 HarmonyOS 图片文件关闭、WebP 编码分支及 `AVPlayer` 创建失败时错误信息不完整的问题。

### 兼容性

- Android、iOS 和 HarmonyOS SDK 版本统一升级到 1.6.1。
- 编译器升级到 1.2.1，继续要求 Node.js 22.22.3 及以上版本并采用纯 ESM。
- JSSDK 升级到 1.0.38。

## [v1.6.0] 2026-08-28

### 新增

- Android、iOS、HarmonyOS 和 Web 支持多个不同 `appId` 的小程序运行时并存；跨小程序跳转时保留来源实例及其后台任务，返回时恢复原实例。
- 新增 `navigateToMiniProgram`、`navigateBackMiniProgram`、`exitMiniProgram` 和 `restartMiniProgram`，并支持卸载小程序及清理对应用户数据。
- Android、iOS、HarmonyOS 和 Web 支持微信小游戏 `game.js` 入口，新增上屏 Canvas、图片、动画帧、触摸及小游戏前后台事件基础能力。
- 补齐旧版 `CanvasContext` 跨端能力，统一 Canvas 触摸手势和 Label 激活行为。
- 新增 `openDocument`、网络状态变化订阅、Web `FileSystemManager.saveFile`、HEIF/HEIC 转码与 MIME 类型识别，并完善文件、权限、视频及屏幕管理能力。
- Android 支持嵌入式 WebView 与窗口 Insets 策略，完善原生组件交互和全面屏适配。
- HarmonyOS 新增 QuickJS 断点调试器、POSIX 调试传输及协议测试。
- 新增 Android、iOS、HarmonyOS 和 Web 共用的 Flutter 集成示例与接入文档。

### 优化

- 补齐跨小程序前后台生命周期、来源关系、回调排空及销毁边界，避免隐藏实例被误清理。
- 完善 Page、Component、App 的显示状态、兄弟组件顺序、页面卸载及 bridge listener 清理，补充真实组件重复创建和独立可见性回归测试。
- 编译器新增并发构建、worker 池资源限制、编译缓存、watch 调度与资源处理配置，减少构建耗时、CPU 峰值和内存占用。
- 优化视图与样式编译流程，清理无效 CSS token，并完善兼容性清单同步与包导出校验。
- 存储键升级为 v2 编码并兼容旧数据迁移；完善应用运行时恢复及小程序关闭后的导航栈收敛。
- Web 容器新增设备舞台和交互样式，优化逻辑视口尺寸、鼠标事件与开发服务器启动链路。
- Android 与 HarmonyOS 统一 QuickJS、libuv 的 CMake 接口；QuickJS 改为仓库内固定上游源码，libuv 保持 Android 静态链接、HarmonyOS 系统动态库，并新增跨端生命周期测试。
- 更新 QuickJS、libuv、Brotli、MMKV、Media3 及前端构建依赖，增加原生依赖版本校验与更新脚本。

### 修复

- 修复 iOS 重复发送 `pageUnload`、跨小程序生命周期顺序不一致及关闭小程序后页面栈未及时稳定的问题。
- 修复 Canvas `putImageData` 参数校验失败后残留数据、Web 样式隔离和鼠标悬停误触发问题。
- 修复 `getSystemInfoSync` 未优先使用逻辑视口尺寸、媒体处理参数边界及部分文件/权限异常路径。

### 兼容性

- Android、iOS 和 HarmonyOS SDK 版本统一升级到 1.6.0。
- 编译器升级到 1.2.0，迁移为纯 ESM，并将 Node.js 最低版本升级到 22.22.3。
- JSSDK 升级到 1.0.33。

## [v1.5.0] 2026-08-13

### 新增

- Android、iOS 和 HarmonyOS 新增原生 WebSocket `SocketTask`，完善连接、消息、关闭、错误及前后台生命周期语义。
- Android、iOS 和 HarmonyOS 新增 `wx.chooseMessageFile`，支持文件类型、扩展名和数量筛选。
- 完善 `wx.uploadFile`，支持上传进度与响应头回调。

### 优化

- Web 容器运行时拆分为独立的 `@dimina/fe-container-sdk`，完善多实例隔离、导航恢复及宿主适配能力。
- 完善 Socket、上传和文件选择的参数校验、异常清理与跨端回调一致性。

### 兼容性

- Android、iOS 和 HarmonyOS SDK 版本统一升级到 1.5.0。
- JSSDK 升级到 1.0.27。

## [v1.4.2] 2026-07-24

### 新增

- Android、iOS 和 HarmonyOS 支持无底包时通过 `updateManifestUrl` 完成首次安装，在 service/render 初始化前校验、下载并激活远程小程序包。
- Web 容器支持通过 `manifestUrl` 启动未预置在 `appList.json` 中的小程序，并从 manifest 指定的静态资源目录加载编译产物。

### 优化

- 首次安装复用现有包校验与原子替换链路，校验 `appId`、必需文件及可选 SHA-256，失败时终止本次启动并清理临时包。
- 保持已有底包快速启动和启动后后台更新语义，首次安装仅用于建立本地运行基线。

### 兼容性

- Android、iOS 和 HarmonyOS SDK 版本统一升级到 1.4.2。
- JSSDK 升级到 1.0.20。

## [v1.4.1] 2026-07-17

### 优化

- 优化小程序 App 初始化与资源加载时序，确保 `scene`、`path` 和 `query` 在 App 实例创建前正确传递。
- 完善 `getApp({ allowDefault: true })` 语义，支持 App 声明前的默认对象获取与属性合并。
- 优化 Android、iOS 和 HarmonyOS 的小程序关闭、重新进入和页面栈清理，避免多页面/多容器场景下的残留状态或资源误释放。
- Android 新增小程序 Activity 注册管理，完善同一 `appId` 下多 Activity 的生命周期与统一关闭处理。
- 优化 PageFrame 页面根节点结构与样式挂载，并完善项目混合页示例。

### 兼容性

- Android、iOS 和 HarmonyOS SDK 版本统一升级到 1.4.1。
- JSSDK 升级到 1.0.18。

## [v1.4.0] 2026-07-17

### 新增

- Android、iOS 和 HarmonyOS 新增文件系统 API，支持文件与目录管理、ZIP 读取及 Brotli 压缩文件解压。
- Android、iOS 和 HarmonyOS 新增蓝牙、TCP/UDP Socket 及局域网服务发现能力。
- Android 和 iOS 新增 `scanCode` 扫码能力，支持相机权限管理和二维码识别。
- HarmonyOS 新增 Canvas `toDataURL`、`getImageData` 和 `canvasToTempFilePath` 能力。
- 新增自定义 `tabBar`、主题变更监听、媒体查询监听和性能观测能力。
- 编译器新增自定义小程序文件扩展名配置，支持更灵活的模板、样式和视图脚本类型。

### 优化

- 完善 `getAppBaseInfo`、系统信息和菜单按钮几何信息，支持窗口变化后动态更新。
- 优化页面与组件生命周期、`setData`、properties/observer、relations、slot 和事件路径处理，进一步对齐微信小程序语义。
- 优化组件样式隔离、外部样式类和 CSS 作用域处理，提升组件嵌套与样式复用的兼容性。
- 优化 `Radio`、`ScrollView`、`Slider`、`Switch`、`Swiper`、`Textarea`、`Video` 和 `WebView` 等组件的交互、性能与无障碍属性。
- 优化编译器的 `import`/`include` 模板路径解析、WXS 处理、组件依赖遍历、兼容性诊断以及 rpx 到 vw 的转换。

### 修复

- 修复 Canvas 保存失败、跨域资源处理异常等问题。
- 修复 HarmonyOS 文件读写长度、图片选择和 `saveFileSync` 目录创建及错误处理问题。
- 修复 Android WebView 虚拟文件请求的 MIME 类型识别，并优化 Android/iOS WebView 的 `appId` 资源隔离与预加载。
- 修复 Button 内置样式权重过高、跨 realm 数组类型识别和扩展 API 订阅事件标识丢失问题。

### 兼容性

- Android、iOS 和 HarmonyOS SDK 版本统一升级到 1.4.0。
- 编译器升级到 1.1.0，Node.js 最低版本要求调整为 20。
- JSSDK 升级到 1.0.17。

## [v1.3.1] 2026-05-29

- Android、iOS 和 HarmonyOS 新增小程序远程更新管理，支持更新检查、资源下载、应用更新及 `updateManifestUrl` 配置。
- 三端补齐动态 TabBar API，支持 badge、red dot、样式和显隐状态更新。
- 完善 Canvas Promise 调用与 WebGL 支持。
- 扩展 API 支持 Promise-like 返回，并可通过 `Object.keys(wx)` 枚举宿主注册的自定义 API。
- 优化 QuickJS 错误信息和源码更新机制，改善页面容器与开发调试体验。
- Android、iOS 和 HarmonyOS SDK 升级到 1.3.1，JSSDK 升级到 1.0.11。

## [v1.3.0] 2026-05-18

- Android、iOS、HarmonyOS 及 Web 完善 TabBar 与 `switchTab` 能力，并优化图标、高度和弹窗堆叠处理。
- 新增 Video 组件及原生同层渲染支持，完善 Android、iOS 和 HarmonyOS 的视频控制与事件交互。
- 新增 Canvas 绘制、图片处理、`canvasToTempFilePath` 和 WebGL 能力。
- 新增小程序菜单与胶囊按钮，完善菜单按钮几何信息、宿主环境信息和多端 vConsole 调试。
- 优化生命周期、组件初始化、properties/observer、`setData` 批处理、slot、数据绑定和事件处理。
- 编译器新增兼容性诊断、sourcemap、`--force`、自定义应用类型与环境配置，并完善循环依赖、模块解析和表达式编译。
- 优化 Android WebView 资源加载与缓存、iOS 异步资源加载与 Swift Package Manager 集成、HarmonyOS 存储与布局处理。
- Android、iOS 和 HarmonyOS SDK 升级到 1.3.0，编译器升级到 1.0.16，JSSDK 升级到 1.0.10。

## [v1.2.0] 2026-04-07

- Android、iOS 和 HarmonyOS 新增 `extBridge`/`extOnBridge` 第三方扩展桥接，并支持自定义全局 API 命名空间。
- Web 端新增基于 hash 的小程序路由与刷新后页面栈恢复，并完善 WebSocket `SocketTask` 管理。
- 完善组件父子/ancestor-descendant relations、页面与组件生命周期、behavior 合并及 observer 执行语义。
- 新增多列 Picker，完善 Slider、RichText、IntersectionObserver 和复杂表达式绑定。
- 编译器迁移至 Oxc 解析与代码生成链路，优化 WXS、CSS、动态 slot、npm 模块和 Windows 路径处理。
- 优化 Android libuv 定时器与 WebView 缓存/资源请求，iOS Bridge 返回与 Xcode 26 构建，HarmonyOS 定时器、Promise 与 API 18 兼容性。
- 编译器升级到 1.0.12，JSSDK 升级到 1.0.5。

## [v1.1.3] 2025-08-22

- 编译器新增 TypeScript、Less、SCSS 和 npm 组件支持，并优化 WXS 循环依赖处理。
- 完善组件 attached/ready 生命周期、relations 建立、properties 访问和 observer 旧值传递。
- 优化 MovableView、PickerViewColumn、Slider 和 Swiper 交互，新增 Vant 与 Taro 示例。
- 修复 iOS WebView 非主线程执行 JavaScript 问题，统一 CocoaPods source tag 并简化 podspec 结构。
- 编译器升级到 1.0.8，JSSDK 升级到 1.0.3。

## [v1.1.2] 2025-07-01

- 修复 Android 同步存储 API 对 `JSONArray` 的序列化与反序列化问题。
- Android SDK 升级到 1.1.2。

## [v1.1.1] 2025-06-30

- 新增组件父子与 ancestor-descendant 关系管理。
- 重构 iOS WebView 生命周期、资源处理、状态机和复用校验。
- 修复 Android 虚拟资源 URL 中 `appId` 的字母数字匹配问题。
- 修复滚动穿透、behavior 无效对象处理和编译文件路径缺失时的异常。
- Android SDK 升级到 1.1.1。

## [v1.1.0] 2025-06-18

- 新增 Taro 3 编译产物兼容，完善代理 API 和资源基础路径处理。
- 优化编译器在 Windows 路径、跨分包共享组件、自依赖和同一组件被多页面引用时的编译逻辑。
- 优化 iOS WebView 池、预加载、URL Scheme 资源处理，新增振动 API 和暗色主题适配。
- HarmonyOS 新增 `chooseVideo`、核心日志和逻辑层 vConsole 输出，并优化 QuickJS 依赖与工程结构。
- 完善 Android 和前端测试/发布工作流，新增基于 tag 的发布日志生成。
- 编译器升级到 1.0.7，JSSDK 升级到 1.0.1。

## [v1.0.0] 2025-05-22

- Dimina 首次开源发布。
- 提供 DMCC 小程序编译器、逻辑层/视图层运行时、标准组件和原生 Bridge 基础能力。
- 提供 Android、iOS、HarmonyOS 和 Web 容器及对应接入示例。
- 编译器版本为 1.0.6，JSSDK 版本为 1.0.0。
