# Dimina 能力与兼容性参考

[文档中心](./README.md) · [架构图](./Architecture-Diagram.md) · [生命周期](./Architecture-Lifecycle.md)

本文记录当前经过确认的模板标签、内置组件、`wx` API 和宿主扩展能力。它是兼容性基线，不等同于微信小程序完整能力集合，也不保证同名能力在四个平台上的细节完全一致。

使用本页时建议按以下顺序判断：

1. 确认语法、组件或 API 已列入支持范围。
2. 查看目标平台列；未支持的平台必须提供降级路径。
3. 在运行时使用 `wx.canIUse()`（目标平台支持时）保护可选能力。
4. 对相机、定位、文件、同层渲染等平台相关能力，在真机验证权限、失败回调和最终画面。

> 本文档是编译器兼容性提示清单的唯一数据源。修改组件表或 API 表后，需要在 `fe/` 下运行 `pnpm --filter @dimina/compiler sync:compat` 生成对应 JS 文件；可运行 `pnpm --filter @dimina/compiler check:compat` 只读检查两者是否一致。

宿主字体的注册与使用方法见[复用宿主 App 的字体](./Host-Fonts.md)。
宿主图片的注册与使用方法见[复用宿主 App 的图片](./Host-Images.md)。

## 语法兼容处理

Dimina 的 render runtime 使用 Vue，但模板编译器和组件 runtime 会把以下行为统一为小程序语义：

- **具名插槽的显示逻辑**

    同一组件下的多个同名具名插槽会按声明顺序合并渲染。例如 `<text slot="info">成功</text><text slot="info">失败</text>` 会同时显示两个节点；动态插槽也使用相同的合并规则。

- **组件属性的默认值**

    属性声明会独立于 Vue props 完成默认值、主类型转换和 `optionalTypes` 匹配。布尔属性使用小程序真值转换，未传入的字符串、数字、布尔、数组属性分别回退为 `''`、`0`、`false`、`[]`，初始化和后续更新采用同一规则。

- **循环内的访问限制**

    同一节点同时声明 `wx:for` 和 `wx:if` 时，编译器会先建立循环作用域，再在作用域内执行条件判断，因此 `wx:if` 可以直接访问当前项和索引。

- **组件样式隔离**

    自定义组件支持 `isolated`、`apply-shared` 和 `shared` 三种样式隔离模式。未声明时默认为 `isolated`；`apply-shared` 允许 `app.wxss`、页面 WXSS 和共享组件样式进入组件内部；`shared` 在此基础上也允许组件 WXSS 作用于页面及其他允许共享的组件，但不会穿透 `isolated` 组件的内部节点。

    `styleIsolation` 可以写在组件 JSON 或 `Component({ options })` 中；旧写法 `addGlobalClass: true` 等同于 `apply-shared`。运行时新增或移除节点时会继续沿用相同隔离边界，无需业务代码补样式类。

- **使用未预先声明的 data 字段**

    Page 和 Component 可以通过 `setData()` 新增未在初始 `data` 中声明的字段。service 会立即把字段写入逻辑数据；render 收到更新后会补充对应的 Vue 响应式根字段并刷新组件代理，因此模板可以直接使用新增字段。

    顶层字段和嵌套路径均受支持。路径中不存在的中间节点会根据下一段路径自动创建为对象或数组；方括号只接受数字下标，字段名中的点号或方括号需要使用反斜杠转义。

    ```js
    Page({
      data: {},
      onLoad() {
        this.setData({
          status: 'ready',
          'user.profile.name': 'Dimina',
          'items[0]': { id: 1 },
          'literal\\.key': 'value',
        })
      },
    })
    ```

    上例中的 `status`、`user`、`items` 和 `literal.key` 都不需要提前声明。直接执行 `this.data.status = 'ready'` 只会修改当前逻辑层对象，不会建立一次可靠的跨线程视图更新；需要让模板更新时仍应使用 `setData()`。

- **组件初始属性与生命周期**

    默认情况下，`created` 中可读取属性默认值；父组件传入的初始值会在 `created` 后写入，然后依次执行 data observer 和 property observer。如果组件开启 `options.propertyEarlyInit: true`，则初始属性和 observer 会在 `created` 前完成。`lifetimes` 中的同名回调优先于顶层生命周期字段，behavior 也遵循相同规则。

- **纯数据字段与 Behavior 定义过滤器**

    `options.pureDataPattern` 支持用正则标记仅供逻辑层使用的顶层字段；组件 JSON 中的同名配置字符串优先于 JS 配置。纯字段继续参与逻辑数据和数据 observer，初始值、`setData()` 更新及父组件属性更新均不会把它们写入渲染数据。

    `Behavior({ definitionFilter })` 会在引用者定义准备阶段执行；自身过滤器可接收直接依赖的过滤器数组。Component 和 Page 的定义过滤发生在字段与 Behavior 合并之前。

- **组件查询的自定义导出**

    启用 `wx://component-export` 后，`selectComponent()`、`selectAllComponents()` 和 `selectOwnerComponent()` 均会调用目标的 `export(owner)`，其中 owner 是查询发起者。返回 `undefined` 时使用目标组件实例，返回 `null` 或其它值时保留该结果。

    查询支持 `#id`、`.class` 及其复合形式、后代、`>`、跨组件边界的 `>>>` 和逗号分组。结果按 WXML 逻辑节点顺序返回，并遵循组件和 slot 边界；匹配普通视图时保留 `null`，不会跳过该节点查找后续组件。标签名和属性选择器不在支持范围内。行为与适用范围见[运行时行为参考](./Runtime-Behavior-Review.md)。

## 组件列表

该表是编译器兼容性清单的数据源，因此保持单列格式。

| 组件               |
| ------------------ |
| block              |
| button             |
| canvas             |
| checkbox           |
| checkbox-group     |
| cover-image        |
| cover-view         |
| form               |
| icon               |
| image              |
| input              |
| label              |
| map                |
| movable-area       |
| movable-view       |
| navigation-bar     |
| navigator          |
| picker             |
| picker-view        |
| picker-view-column |
| progress           |
| radio              |
| radio-group        |
| rich-text          |
| scroll-view        |
| slider             |
| slot               |
| swiper             |
| swiper-item        |
| switch             |
| template           |
| text               |
| textarea           |
| video              |
| view               |
| web-view           |
| wxs                |
| include            |
| import             |

说明：

- 该列表包含运行时内置组件，以及编译期支持的 WXML 模板标签（如 `slot`、`template`、`wxs`、`include`、`import`）。
- [`picker`](https://developers.weixin.qq.com/miniprogram/dev/component/picker.html) 默认为普通选择器。不传 `value` 时，普通选择器初值为 `0`，多列和地区选择器为 `[]`，日期选择器为本地当天，默认精度为天。时间选择器未确认时表单值为空字符串，弹层初始定位到 `start` 或 `00:00`。取消选择不会提交滚轮中的临时值。
- `<picker mode="region">` 使用一份离线区划数据，`level` 可选 `province`、`city`、`region`（默认）或 `sub-district`。默认选中各列首项，街道数据仅在需要第四列时加载。区划覆盖不全时，选择停在已有层级。`value` 传入名称数组，确认后 `bindchange` 的 `detail.value` 和 `detail.code` 分别为名称和区划码数组。用 `custom-item` 添加的选项对应空区划码。数据源不含邮编，`detail.postcode` 返回空字符串。
- `map` 提供基于宿主 provider 的基础能力。Android / iOS / Harmony 可选接入高德原生 SDK，Web 使用高德 JS API；需要注册 provider、配置平台 Key 和隐私授权。详见[地图接入](./Map-Integration.md)。
- `video` 在 Android / iOS / Harmony / Web 上都参与页面的 CSS 层叠。可以用 `z-index` 调整视频和其他页面元素的前后顺序。运行时切换 `controls` 只改变控件显示。
- 播放本地视频时，将 `wx.chooseVideo` 返回的 `tempFilePath` 直接传给 `video.src`。原生端也支持使用 `wx.downloadFile` 返回的临时路径，Web 的 `chooseVideo` 返回会话期 `blob:` 路径。代码包视频是 Dimina 的兼容能力。[微信小程序 video 文档](https://developers.weixin.qq.com/miniprogram/dev/component/video.html)
- `web-view` 的 `embedded` 是 **Dimina 扩展属性**，不属于微信小程序规范。设置 `embedded="{{true}}"` 可使用局部 iframe，支持 CSS 尺寸、圆角、滚动和视图遮挡；接入方式、H5 消息与部署限制见 [web-view 局部嵌入（Dimina 扩展）](./Web-View.md)。
- tabBar 已支持 Android / iOS / Harmony。

### Android 原生组件承载限制

Android 宿主可将原生视图放在 WebView 下方，通过透明占位和 Web 命中测试实现页面元素覆盖原生视图。使用该承载方式的组件有以下限制：

- 原生组件不真正参与 DOM 渲染树、CSS `z-index` 层叠和浏览器 compositor 合成。
- HTML 元素可以覆盖在原生组件上方；原生组件只能通过透明占位区域显示出来。
- 暂不支持 CSS `clip-path`、复杂 `transform`、filter、mask、非矩形裁剪等效果与原生组件同步。
- 手势以 Web 侧命中测试为准：触摸命中原生占位节点时转发给原生组件，命中 HTML 覆盖元素时由 WebView 自己处理。
- WebView 透明仅在存在可见原生组件时按需开启，组件全部卸载或隐藏后会恢复默认背景。

## 模板语法支持

| 能力       | 支持说明                                                                                                      |
| ---------- | ------------------------------------------------------------------------------------------------------------- |
| `slot`     | 支持默认插槽、具名插槽，以及 `slot="{{name}}"` 形式的动态插槽。具名插槽会转换为 Vue 插槽语法。                |
| `template` | 支持通过 `<template name="...">` 定义模板，并通过 `<template is="..." data="...">` 使用模板。模板内容会在编译期收集并注入。 |
| `wxs`      | 支持内联 WXS 和 `src` 外链 WXS；支持 WXS 内部 `require` 相对路径依赖，npm 组件内的 WXS 路径会做适配。          |
| `include`  | 支持将目标 WXML/DDML 文件中除 `template`、`wxs`、`dds` 外的内容内联到当前位置；`include` 节点上的条件属性会保留并包裹到生成节点上。 |
| `import`   | 支持导入目标 WXML/DDML 文件中的 `template` 与相关 WXS 依赖，导入节点本身会在编译期移除。                      |

## 自定义全局 API 命名空间

Android、iOS 与 Harmony SDK 支持宿主配置自定义的全局 API 命名空间，使小程序可以通过自定义前缀（如 `custom.xxx()`）访问与 `wx.xxx()` 相同的 API 集合。命名空间必须在逻辑引擎创建前配置。

### 使用场景

自定义命名空间主要用于兼容已有别名，例如让同一份业务代码通过 `myapp.xxx()` 调用宿主暴露的 API。它只是 `wx` API 集合的额外入口，不会自动隔离数据、权限或不同租户的运行时。

### 宿主接入方式

#### Web 命名空间

仓库内默认 Web 容器会在创建 Worker 时读取宿主提供的 `getApiNamespaces()`，但当前没有对外暴露与原生 SDK 等价的 `AppManager.setup()` 公共接口。直接使用默认 Web 示例时请继续使用 `wx`；自定义宿主需要在创建逻辑 Worker 前把命名空间注入容器配置。

#### Android 命名空间

```kotlin
val config = Dimina.DiminaConfig.Builder()
    .addApiNamespace("myapp")
    .build()

Dimina.init(context, config)
```

#### iOS 命名空间

```swift
DMPAppManager.sharedInstance().setup(apiNamespaces: ["myapp"])
```

#### HarmonyOS 命名空间

```ts
DMPApp.init(context, { apiNamespaces: ["myapp"] })
```

## 自定义虚拟文件协议前缀

虚拟文件前缀缺省为 `difile://`。自定义值必须是以 `://` 结尾的自定义 URI scheme，不能使用 `http`、`https`、`file`、`dimina` 等系统或 SDK 保留 scheme，并在首个小程序逻辑引擎创建前配置；SDK 会把同一个归一化后的值同时用于原生路径解析和 service 层 `wx.env.USER_DATA_PATH`。

```ts
// Web：按容器实例隔离
createContainer({ mount, virtualFilePrefix: 'host-file://' })
```

```kotlin
// Android
Dimina.DiminaConfig.Builder()
    .setVirtualFilePrefix("host-file://")
    .build()
```

```swift
// iOS
DMPAppManager.sharedInstance().setup(
    apiNamespaces: [],
    virtualFilePrefix: "host-file://"
)
```

```ts
// HarmonyOS
DMPApp.init(context, { virtualFilePrefix: 'host-file://' })
```

## 页面滚动与下拉刷新

页面支持 `onPullDownRefresh` 和 `onReachBottom`，使用 `Page` 或 `Component` 注册的页面均可接收。`app.json` 的 `window` 配置作为默认值，页面 JSON 中的同名字段优先，包含显式的 `false` 和 `0`。

| 配置 | 默认值 | 说明 |
| --- | --- | --- |
| enablePullDownRefresh | false | 开启页面顶部下拉刷新手势 |
| onReachBottomDistance | 50 | 触底距离，单位为 CSS px；进入范围触发一次，离开后可再次触发 |
| backgroundColor | #fff | 下拉刷新区域背景色 |
| backgroundTextStyle | dark | 刷新指示器颜色，支持 dark / light |

刷新结束时调用 `wx.stopPullDownRefresh()`；也可通过 `wx.startPullDownRefresh()` 主动开始刷新，触发同一个页面事件。刷新进行中不会重复触发。`scroll-view` 的内部滚动和刷新继续使用组件自己的事件。

升级时需同步更新渲染、逻辑运行时，并使用新版编译器重新编译小程序，使页面滚动配置进入渲染产物。仅替换原生安装包不能补充旧产物缺少的配置。

## API 列表

状态说明：`✓` 表示该平台已有对应实现；`✗` 表示当前未提供。能力入口存在但目标平台未实现时，仍按不支持处理。本表是已经完成源码链路核对的兼容性基线；API 尚未列入表格只表示“未完成兼容性确认”，不能据此判断它未实现。

重点能力与宿主前提说明：

- **窗口尺寸**在 Web、桌面端和移动端的[嵌入式容器](./MiniProgram-Integration.md#嵌入原生页面)中可通过 `wx.onWindowResize(listener)` 监听。移动端全屏模式暂不提供该监听，请用 `wx.canIUse('onWindowResize')` 判断。`wx.offWindowResize(listener)` 移除指定监听，省略参数时移除全部监听。桌面端固定宽度模式下，仅改变缩放比例不会触发回调。
- **软键盘高度**：`wx.onKeyboardHeightChange` 在软键盘高度变化时回调 `{ height }`，收起时高度为 `0`；`wx.offKeyboardHeightChange` 接收原监听函数，省略参数时移除全部监听。Web 端根据浏览器可视视口估算高度，需浏览器在键盘弹出/收起时更新可视视口。
- **地图**：`createMapContext` 通过共享 Render 路由到宿主选择的 provider。移动端需接入可选原生 provider 模块，Web 需配置 JS provider；未配置时调用会失败。详见[地图接入](./Map-Integration.md)。
- **蓝牙权限**：宿主需声明系统权限（仓库示例已补齐 Android 蓝牙/定位权限、iOS 蓝牙用途说明和 HarmonyOS `ohos.permission.ACCESS_BLUETOOTH`，集成 SDK 的宿主应用需提供等价配置）。
- **局域网权限**：Android 需声明 `INTERNET`，多播发现需 `CHANGE_WIFI_MULTICAST_STATE`，`TCPSocket.bindWifi`（微信仅在 Android 提供）还需申请 `ACCESS_FINE_LOCATION` 且 Android 13+ 同时需要 `NEARBY_WIFI_DEVICES`；iOS 需配置 `NSLocalNetworkUsageDescription`，使用 mDNS 时还须在 `NSBonjourServices` 中列出实际服务类型；HarmonyOS 需声明 `ohos.permission.INTERNET`。
- **跨小程序导航与呈现**：从宿主已打包的目标资源按 `appId` 解析入口，当前 `envVersion` 仅支持 `release`，不解析 `shortLink`。`navigateToMiniProgram` 可省略 `path` 使用目标首页；Web 端支持 `noRelaunchIfPathUnchanged`，原生端传 `true` 时明确返回不支持；`navigateBackMiniProgram` 仅能返回直接打开当前实例的来源小程序；`restartMiniProgram` 必须提供 `path` 且会重建完整运行时。呈现采用「一个前台实例 + 后台实例栈」（A 打开 B 时保留 A 实例并仅触发 Hide，B 退出后恢复 A 并触发 Show），详见[多小程序运行](./Multi-Mini-Program.md)。
- **微信小游戏**：通过 `app.runtimeType = "game"` 进入无 Page/WXML 的 Canvas 运行模式，共享 Service/Render 负责入口、Canvas、触摸与前后台事件，四端容器透传运行类型，详见[微信小游戏运行](./Mini-Game.md)。

| 分类          | API 名称                         | Android | iOS | Harmony | Web |
| ------------- | -------------------------------- | ------- | --- | ------- | --- |
| 地图          | createMapContext                 | ✓       | ✓   | ✓       | ✓   |
|               | chooseLocation                   | ✓       | ✓   | ✓       | ✗   |
|               | getLocation                      | ✓       | ✓   | ✓       | ✓   |
|               | getFuzzyLocation                 | ✓       | ✓   | ✓       | ✗   |
|               | openLocation                     | ✓       | ✓   | ✓       | ✗   |
|               | startLocationUpdate              | ✓       | ✓   | ✓       | ✓   |
|               | stopLocationUpdate               | ✓       | ✓   | ✓       | ✓   |
|               | onLocationChange                 | ✓       | ✓   | ✓       | ✓   |
|               | offLocationChange                | ✓       | ✓   | ✓       | ✓   |
|               | onLocationChangeError            | ✓       | ✓   | ✓       | ✓   |
|               | offLocationChangeError           | ✓       | ✓   | ✓       | ✓   |
| 基础          | env                              | ✓       | ✓   | ✓       | ✓   |
| 文件          | getFileSystemManager             | ✓       | ✓   | ✓       | ✓   |
|               | FileSystemManager.saveFile       | ✓       | ✓   | ✓       | ✓   |
|               | openDocument                     | ✓       | ✓   | ✓       | ✗   |
| 基础 - 应用事件 | onError                         | ✓       | ✓   | ✓       | ✓   |
|               | offError                         | ✓       | ✓   | ✓       | ✓   |
|               | onUnhandledRejection             | ✓       | ✓   | ✓       | ✓   |
|               | offUnhandledRejection            | ✓       | ✓   | ✓       | ✓   |
|               | onPageNotFound                   | ✓       | ✓   | ✓       | ✓   |
|               | offPageNotFound                  | ✓       | ✓   | ✓       | ✓   |
|               | onAppShow                        | ✓       | ✓   | ✓       | ✓   |
|               | offAppShow                       | ✓       | ✓   | ✓       | ✓   |
|               | onAppHide                        | ✓       | ✓   | ✓       | ✓   |
|               | offAppHide                       | ✓       | ✓   | ✓       | ✓   |
| 基础 - 小游戏生命周期 | onShow                       | ✓       | ✓   | ✓       | ✓   |
|               | offShow                          | ✓       | ✓   | ✓       | ✓   |
|               | onHide                           | ✓       | ✓   | ✓       | ✓   |
|               | offHide                          | ✓       | ✓   | ✓       | ✓   |
|               | canIUse                          | ✓       | ✓   | ✓       | ✓   |
| 基础 - 更新   | getUpdateManager                 | ✓       | ✓   | ✓       | ✓   |
| 基础 - 系统   | openSystemBluetoothSetting       | ✓       | ✗   | ✗       | ✗   |
|               | getWindowInfo                    | ✓       | ✓   | ✓       | ✓   |
|               | getSystemSetting                 | ✓       | ✓   | ✓       | ✗   |
|               | getSystemInfoSync                | ✓       | ✓   | ✓       | ✗   |
|               | getSystemInfoAsync               | ✓       | ✓   | ✓       | ✓   |
|               | getSystemInfo                    | ✓       | ✓   | ✓       | ✗   |
|               | getAppBaseInfo                   | ✓       | ✓   | ✓       | ✓   |
|               | getDeviceInfo                    | ✓       | ✓   | ✓       | ✓   |
|               | onThemeChange                    | ✓       | ✓   | ✓       | ✓   |
|               | offThemeChange                   | ✓       | ✓   | ✓       | ✓   |
| 设备 - 蓝牙   | openBluetoothAdapter             | ✓       | ✓   | ✓       | ✗   |
|               | closeBluetoothAdapter            | ✓       | ✓   | ✓       | ✗   |
|               | getBluetoothAdapterState         | ✓       | ✓   | ✓       | ✗   |
|               | startBluetoothDevicesDiscovery   | ✓       | ✓   | ✓       | ✗   |
|               | stopBluetoothDevicesDiscovery    | ✓       | ✓   | ✓       | ✗   |
|               | getBluetoothDevices              | ✓       | ✓   | ✓       | ✗   |
|               | getConnectedBluetoothDevices     | ✓       | ✓   | ✓       | ✗   |
|               | onBluetoothAdapterStateChange    | ✓       | ✓   | ✓       | ✗   |
|               | offBluetoothAdapterStateChange   | ✓       | ✓   | ✓       | ✗   |
|               | onBluetoothDeviceFound           | ✓       | ✓   | ✓       | ✗   |
|               | offBluetoothDeviceFound          | ✓       | ✓   | ✓       | ✗   |
| 设备 - 低功耗蓝牙 | createBLEConnection             | ✓       | ✓   | ✓       | ✗   |
|               | closeBLEConnection              | ✓       | ✓   | ✓       | ✗   |
|               | getBLEDeviceServices            | ✓       | ✓   | ✓       | ✗   |
|               | getBLEDeviceCharacteristics     | ✓       | ✓   | ✓       | ✗   |
|               | readBLECharacteristicValue      | ✓       | ✓   | ✓       | ✗   |
|               | writeBLECharacteristicValue     | ✓       | ✓   | ✓       | ✗   |
|               | notifyBLECharacteristicValueChange | ✓    | ✓   | ✓       | ✗   |
|               | getBLEDeviceRSSI                | ✓       | ✓   | ✓       | ✗   |
|               | setBLEMTU                       | ✓       | ✗   | ✓       | ✗   |
|               | getBLEMTU                       | ✓       | ✓   | ✓       | ✗   |
|               | onBLEConnectionStateChange      | ✓       | ✓   | ✓       | ✗   |
|               | offBLEConnectionStateChange     | ✓       | ✓   | ✓       | ✗   |
|               | onBLECharacteristicValueChange | ✓       | ✓   | ✓       | ✗   |
|               | offBLECharacteristicValueChange | ✓      | ✓   | ✓       | ✗   |
|               | onBLEMTUChange                  | ✓       | ✓   | ✓       | ✗   |
|               | offBLEMTUChange                 | ✓       | ✓   | ✓       | ✗   |
|               | isBluetoothDevicePaired         | ✓       | ✗   | ✗       | ✗   |
|               | makeBluetoothPair               | ✓       | ✗   | ✗       | ✗   |
| 路由          | reLaunch                         | ✓       | ✓   | ✓       | ✓   |
|               | redirectTo                       | ✓       | ✓   | ✓       | ✓   |
|               | navigateTo                       | ✓       | ✓   | ✓       | ✓   |
|               | navigateBack                     | ✓       | ✓   | ✓       | ✓   |
|               | switchTab                        | ✓       | ✓   | ✓       | ✓   |
|               | navigateToMiniProgram            | ✓       | ✓   | ✓       | ✓   |
|               | navigateBackMiniProgram          | ✓       | ✓   | ✓       | ✓   |
|               | exitMiniProgram                  | ✓       | ✓   | ✓       | ✓   |
|               | restartMiniProgram               | ✓       | ✓   | ✓       | ✓   |
| 界面 - 交互   | showToast                        | ✓       | ✓   | ✓       | ✓   |
|               | showModal                        | ✓       | ✓   | ✓       | ✓   |
|               | showLoading                      | ✓       | ✓   | ✓       | ✓   |
|               | showActionSheet                  | ✓       | ✓   | ✓       | ✓   |
|               | hideToast                        | ✓       | ✓   | ✓       | ✓   |
|               | hideLoading                      | ✓       | ✓   | ✓       | ✓   |
| 界面 - 导航栏 | setNavigationBarTitle            | ✓       | ✓   | ✓       | ✓   |
|               | setNavigationBarColor            | ✓       | ✓   | ✓       | ✓   |
|               | showNavigationBarLoading         | ✓       | ✓   | ✓       | ✓   |
|               | hideNavigationBarLoading         | ✓       | ✓   | ✓       | ✓   |
|               | enableAlertBeforeUnload          | ✓       | ✓   | ✓       | ✓   |
|               | disableAlertBeforeUnload         | ✓       | ✓   | ✓       | ✓   |
| 界面 - 状态栏 | miniapp.hideStatusBar            | ✓       | ✓   | ✓       | ✗   |
|               | miniapp.showStatusBar            | ✓       | ✓   | ✓       | ✗   |
| 界面 - 窗口   | onWindowResize                   | ✓       | ✓   | ✓       | ✓   |
|               | offWindowResize                  | ✓       | ✓   | ✓       | ✓   |
| 界面 - 滚动   | pageScrollTo                     | ✓       | ✓   | ✓       | ✓   |
| 界面 - 下拉刷新 | startPullDownRefresh             | ✓       | ✓   | ✓       | ✓   |
| 界面 - 下拉刷新 | stopPullDownRefresh              | ✓       | ✓   | ✓       | ✓   |
| 界面 - 菜单   | getMenuButtonBoundingClientRect  | ✓       | ✓   | ✓       | ✓   |
|               | onMenuButtonBoundingClientRectWeightChange | ✓ | ✓ | ✓ | ✓ |
|               | offMenuButtonBoundingClientRectWeightChange | ✓ | ✓ | ✓ | ✓ |
| 界面 - 自定义组件 | nextTick                       | ✓       | ✓   | ✓       | ✓   |
| 界面 - 动画   | createAnimation                  | ✓       | ✓   | ✓       | ✓   |
| 界面 - 字体   | loadFontFace                     | ✓       | ✓   | ✓       | ✓（网络字体） |
| 界面 - Canvas | createCanvasContext              | ✓       | ✓   | ✓       | ✓   |
|               | createOffscreenCanvas            | ✓       | ✓   | ✓       | ✓   |
|               | createCanvas                     | ✓       | ✓   | ✓       | ✓   |
|               | createImage                      | ✓       | ✓   | ✓       | ✓   |
|               | canvasGetImageData               | ✓       | ✓   | ✓       | ✓   |
|               | canvasPutImageData               | ✓       | ✓   | ✓       | ✓   |
|               | canvasToTempFilePath             | ✓       | ✓   | ✓       | ✓   |
| 设备 - 小游戏触摸 | onTouchStart                   | ✓       | ✓   | ✓       | ✓   |
|               | offTouchStart                    | ✓       | ✓   | ✓       | ✓   |
|               | onTouchMove                      | ✓       | ✓   | ✓       | ✓   |
|               | offTouchMove                     | ✓       | ✓   | ✓       | ✓   |
|               | onTouchEnd                       | ✓       | ✓   | ✓       | ✓   |
|               | offTouchEnd                      | ✓       | ✓   | ✓       | ✓   |
|               | onTouchCancel                    | ✓       | ✓   | ✓       | ✓   |
|               | offTouchCancel                   | ✓       | ✓   | ✓       | ✓   |
| WXML          | createSelectorQuery              | ✓       | ✓   | ✓       | ✓   |
|               | createIntersectionObserver       | ✓       | ✓   | ✓       | ✓   |
| 网络          | request                          | ✓       | ✓   | ✓       | ✓   |
|               | downloadFile                     | ✓       | ✓   | ✓       | ✓   |
| 网络 - 请求任务 | RequestTask.abort               | ✓       | ✓   | ✓       | ✓   |
|               | RequestTask.onHeadersReceived     | ✓       | ✓   | ✓       | ✓   |
|               | RequestTask.offHeadersReceived    | ✓       | ✓   | ✓       | ✓   |
|               | RequestTask.onChunkReceived       | ✓       | ✓   | ✓       | ✓   |
|               | RequestTask.offChunkReceived      | ✓       | ✓   | ✓       | ✓   |
| 网络 - 下载任务 | DownloadTask.abort              | ✓       | ✓   | ✓       | ✓   |
|               | DownloadTask.onHeadersReceived    | ✓       | ✓   | ✓       | ✓   |
|               | DownloadTask.offHeadersReceived   | ✓       | ✓   | ✓       | ✓   |
|               | DownloadTask.onProgressUpdate     | ✓       | ✓   | ✓       | ✓   |
|               | DownloadTask.offProgressUpdate    | ✓       | ✓   | ✓       | ✓   |
| 网络 - 上传   | uploadFile                       | ✓       | ✓   | ✓       | ✗   |
|               | UploadTask.abort                 | ✓       | ✓   | ✓       | ✗   |
|               | UploadTask.onProgressUpdate      | ✓       | ✓   | ✓       | ✗   |
|               | UploadTask.offProgressUpdate     | ✓       | ✓   | ✓       | ✗   |
|               | UploadTask.onHeadersReceived     | ✓       | ✓   | ✓       | ✗   |
|               | UploadTask.offHeadersReceived    | ✓       | ✓   | ✓       | ✗   |
| 网络 - mDNS 局域网发现 | startLocalServiceDiscovery      | ✓       | ✓   | ✓       | ✗   |
|               | stopLocalServiceDiscovery         | ✓       | ✓   | ✓       | ✗   |
|               | onLocalServiceDiscoveryStop       | ✓       | ✓   | ✓       | ✗   |
|               | offLocalServiceDiscoveryStop      | ✓       | ✓   | ✓       | ✗   |
|               | onLocalServiceFound               | ✓       | ✓   | ✓       | ✗   |
|               | offLocalServiceFound              | ✓       | ✓   | ✓       | ✗   |
|               | onLocalServiceLost                | ✓       | ✓   | ✓       | ✗   |
|               | offLocalServiceLost               | ✓       | ✓   | ✓       | ✗   |
|               | onLocalServiceResolveFail         | ✓       | ✓   | ✓       | ✗   |
|               | offLocalServiceResolveFail        | ✓       | ✓   | ✓       | ✗   |
| 网络 - UDP    | createUDPSocket                   | ✓       | ✓   | ✓       | ✗   |
|               | UDPSocket.bind                    | ✓       | ✓   | ✓       | ✗   |
|               | UDPSocket.close                   | ✓       | ✓   | ✓       | ✗   |
|               | UDPSocket.connect                 | ✓       | ✓   | ✓       | ✗   |
|               | UDPSocket.send                    | ✓       | ✓   | ✓       | ✗   |
|               | UDPSocket.write                   | ✓       | ✓   | ✓       | ✗   |
|               | UDPSocket.setTTL                  | ✓       | ✓   | ✓       | ✗   |
|               | UDPSocket.onClose                 | ✓       | ✓   | ✓       | ✗   |
|               | UDPSocket.offClose                | ✓       | ✓   | ✓       | ✗   |
|               | UDPSocket.onError                 | ✓       | ✓   | ✓       | ✗   |
|               | UDPSocket.offError                | ✓       | ✓   | ✓       | ✗   |
|               | UDPSocket.onListening             | ✓       | ✓   | ✓       | ✗   |
|               | UDPSocket.offListening            | ✓       | ✓   | ✓       | ✗   |
|               | UDPSocket.onMessage               | ✓       | ✓   | ✓       | ✗   |
|               | UDPSocket.offMessage              | ✓       | ✓   | ✓       | ✗   |
| 网络 - TCP 客户端 | createTCPSocket                | ✓       | ✓   | ✓       | ✗   |
|               | TCPSocket.bindWifi                | ✓       | ✗   | ✗       | ✗   |
|               | TCPSocket.close                   | ✓       | ✓   | ✓       | ✗   |
|               | TCPSocket.connect                 | ✓       | ✓   | ✓       | ✗   |
|               | TCPSocket.write                   | ✓       | ✓   | ✓       | ✗   |
|               | TCPSocket.onBindWifi              | ✓       | ✗   | ✗       | ✗   |
|               | TCPSocket.offBindWifi             | ✓       | ✗   | ✗       | ✗   |
|               | TCPSocket.onClose                 | ✓       | ✓   | ✓       | ✗   |
|               | TCPSocket.offClose                | ✓       | ✓   | ✓       | ✗   |
|               | TCPSocket.onConnect               | ✓       | ✓   | ✓       | ✗   |
|               | TCPSocket.offConnect              | ✓       | ✓   | ✓       | ✗   |
|               | TCPSocket.onError                 | ✓       | ✓   | ✓       | ✗   |
|               | TCPSocket.offError                | ✓       | ✓   | ✓       | ✗   |
|               | TCPSocket.onMessage               | ✓       | ✓   | ✓       | ✗   |
|               | TCPSocket.offMessage              | ✓       | ✓   | ✓       | ✗   |
| 网络 - WebSocket | connectSocket                    | ✓       | ✓   | ✓       | ✓   |
|               | sendSocketMessage                | ✓       | ✓   | ✓       | ✓   |
|               | closeSocket                      | ✓       | ✓   | ✓       | ✓   |
|               | onSocketOpen                     | ✓       | ✓   | ✓       | ✓   |
|               | onSocketMessage                  | ✓       | ✓   | ✓       | ✓   |
|               | onSocketError                    | ✓       | ✓   | ✓       | ✓   |
|               | onSocketClose                    | ✓       | ✓   | ✓       | ✓   |
|               | SocketTask.send                  | ✓       | ✓   | ✓       | ✓   |
|               | SocketTask.close                 | ✓       | ✓   | ✓       | ✓   |
|               | SocketTask.onOpen                | ✓       | ✓   | ✓       | ✓   |
|               | SocketTask.onMessage             | ✓       | ✓   | ✓       | ✓   |
|               | SocketTask.onError               | ✓       | ✓   | ✓       | ✓   |
|               | SocketTask.onClose               | ✓       | ✓   | ✓       | ✓   |
| 数据缓存      | setStorageSync                   | ✓       | ✓   | ✓       | ✗   |
|               | getStorageSync                   | ✓       | ✓   | ✓       | ✗   |
|               | removeStorageSync                | ✓       | ✓   | ✓       | ✗   |
|               | clearStorageSync                 | ✓       | ✓   | ✓       | ✗   |
|               | setStorage                       | ✓       | ✓   | ✓       | ✓   |
|               | getStorage                       | ✓       | ✓   | ✓       | ✓   |
|               | removeStorage                    | ✓       | ✓   | ✓       | ✓   |
|               | clearStorage                     | ✓       | ✓   | ✓       | ✓   |
|               | getStorageInfoSync               | ✓       | ✓   | ✓       | ✗   |
|               | getStorageInfo                   | ✓       | ✓   | ✓       | ✓   |
|               | batchSetStorageSync              | ✓       | ✓   | ✓       | ✗   |
|               | batchGetStorageSync              | ✓       | ✓   | ✓       | ✗   |
|               | batchSetStorage                  | ✓       | ✓   | ✓       | ✓   |
|               | batchGetStorage                  | ✓       | ✓   | ✓       | ✓   |
| 媒体 - 图片   | saveImageToPhotosAlbum           | ✓       | ✓   | ✓       | ✗   |
|               | previewImage                     | ✓       | ✓   | ✓       | ✗   |
|               | getImageInfo                     | ✓       | ✓   | ✓       | ✓   |
|               | previewMedia                     | ✓       | ✓   | ✓       | ✓   |
|               | compressImage                    | ✓       | ✓   | ✓       | ✗   |
|               | chooseImage                      | ✓       | ✓   | ✓       | ✗   |
|               | chooseMessageFile                | ✓       | ✓   | ✓       | ✗   |
| 媒体 - 视频   | chooseMedia                      | ✓       | ✓   | ✓       | ✗   |
|               | chooseVideo                      | ✓       | ✓   | ✓       | ✓   |
|               | getVideoInfo                     | ✓       | ✓   | ✓       | ✓   |
|               | saveVideoToPhotosAlbum           | ✓       | ✓   | ✓       | ✗   |
|               | compressVideo                    | ✓       | ✓   | ✓       | ✗   |
|               | createVideoDecoder               | ✓       | ✓   | ✓       | ✓   |
|               | VideoDecoder.start               | ✓       | ✓   | ✓       | ✓   |
|               | VideoDecoder.seek                | ✓       | ✓   | ✓       | ✓   |
|               | VideoDecoder.stop                | ✓       | ✓   | ✓       | ✓   |
|               | VideoDecoder.remove              | ✓       | ✓   | ✓       | ✓   |
|               | VideoDecoder.getFrameData        | ✓       | ✓   | ✓       | ✓   |
|               | VideoDecoder.on                  | ✓       | ✓   | ✓       | ✓   |
|               | VideoDecoder.off                 | ✓       | ✓   | ✓       | ✓   |
| 开放接口 - 授权 | getSetting                     | ✓       | ✓   | ✓       | ✓   |
|               | openSetting                      | ✓       | ✓   | ✓       | ✗   |
|               | authorize                        | ✓       | ✓   | ✓       | ✓   |
| 设备 - 联系人 | chooseContact                    | ✓       | ✓   | ✓       | ✗   |
|               | addPhoneContact                  | ✓       | ✓   | ✓       | ✗   |
| 设备 - 剪贴板 | setClipboardData                 | ✓       | ✓   | ✓       | ✓   |
|               | getClipboardData                 | ✓       | ✓   | ✓       | ✓   |
| 设备 - 震动   | vibrateShort                     | ✓       | ✓   | ✓       | ✗   |
|               | vibrateLong                      | ✓       | ✓   | ✓       | ✗   |
| 设备 - 键盘   | hideKeyboard                     | ✓       | ✓   | ✓       | ✗   |
| 设备 - 键盘   | onKeyboardHeightChange           | ✓       | ✓   | ✓       | ✓   |
| 设备 - 键盘   | offKeyboardHeightChange          | ✓       | ✓   | ✓       | ✓   |
| 设备 - 网络   | getNetworkType                   | ✓       | ✓   | ✓       | ✓   |
|               | onNetworkStatusChange            | ✓       | ✓   | ✓       | ✓   |
|               | offNetworkStatusChange           | ✓       | ✓   | ✓       | ✓   |
| 设备 - 电话   | makePhoneCall                    | ✓       | ✓   | ✓       | ✗   |
| 设备 - 扫码   | scanCode                         | ✓       | ✓   | ✓       | ✗   |
| 设备 - 屏幕   | onUserCaptureScreen              | ✗       | ✗   | ✓       | ✗   |
|               | offUserCaptureScreen             | ✗       | ✗   | ✓       | ✗   |
|               | setKeepScreenOn                  | ✓       | ✓   | ✓       | ✓   |
| 第三方扩展    | extBridge                        | ✓       | ✓   | ✓       | ✓   |
|               | extOnBridge                      | ✓       | ✓   | ✓       | ✓   |
|               | extOffBridge                     | ✓       | ✓   | ✓       | ✓   |

补充说明：

- 使用扩展模块订阅事件前，请确认宿主已更新到[支持取消订阅的运行时](#wxextoffbridge)。
- 兼容性确认按完整链路验收：service 公开入口、目标平台注册与参数/返回契约、持续事件的多监听/注销语义、权限与资源销毁、文档行以及 compiler 兼容性基线必须一起核对。service 中存在入口不代表四个平台都已完成容器实现；反过来，表中暂时缺行也不代表 native 已有实现不存在。`scanCode` 就是一次“原生三端已实现、表格漏登记”的存量审计结果。
- Web 的 `authorize` 当前支持浏览器可请求的相机、麦克风和定位 scope；浏览器无法打开系统应用权限页，因此 `openSetting` 明确不支持。Web 的 `chooseVideo` 返回会话期 `blob:` 临时路径；视频相册写入和编码压缩没有浏览器等价系统能力，`saveVideoToPhotosAlbum`、`compressVideo` 明确不支持。
- `compressVideo` 的精细编码参数受平台编码器能力约束：Android 和 HarmonyOS 会请求目标码率/分辨率，iOS 依据 `quality`/`resolution` 选择系统导出预设；编码器可能降级参数，但不会用原文件复制冒充压缩结果。
- `createVideoDecoder` 提供后台逐帧解码、同步 RGBA 取帧、异步控制和 `start` / `stop` / `seek` / `ended` 事件；编码格式受系统解码器限制，最终播放效果还取决于纹理上传与渲染链路；Web 需安全上下文、OffscreenCanvas 和 WebCodecs，并在 start 时检查 MP4 编码支持。`bufferchange` 和音轨暂不支持。接入与 libpag 的 Wasm 能力边界见[视频解码说明](./VideoDecoder.md)。
- 全局 `WXWebAssembly` 提供 libpag 4.5.85 所需的真实 Wasm 执行，包含同步 imports / exports、线性内存扩容、Table 取函数及包内 Brotli 加载；通过 `wx.canIUse('WXWebAssembly')` 检查。iOS 需要系统 JavaScriptCore 支持 ArrayBuffer 分离（iOS 17.4+）。它不属于 `wx` 对象上的方法，支持范围和接入方式见 [WXWebAssembly](./WXWebAssembly.md)。
- `getUpdateManager` 只负责更新状态通知和重启入口，包下载、校验和动态下发流程请参考[小程序包更新说明](./MiniProgram-Update.md)。
- `chooseMessageFile` 在 Android、iOS 和 HarmonyOS 上使用系统文件选择器。宿主无法访问微信会话记录，因此 `time` 返回文件修改时间（取不到时为选择时间），不是微信会话发送时间；选中文件会先复制到当前小程序的临时沙箱并返回 `difile://` 路径。
- `chooseLocation` 使用移动端宿主配置的原生地图 provider 打开选点界面。接入条件、返回字段和权限说明见[移动端选点](./Map-Integration.md#移动端选点)。
- 位置 API 的坐标系、模糊授权要求和前台定位生命周期见[定位与查看位置](./Map-Integration.md#定位与查看位置)。
- `FileSystemManager.saveFile` 会把临时文件保存到当前小程序隔离的 `wx.env.USER_DATA_PATH`。Web 端使用浏览器 Origin Private File System，要求安全上下文且 `tempFilePath` 必须是当前页面可读取的 URL；不支持时通过 `fail` 明确返回错误。
- `openDocument` 支持 `doc`、`docx`、`xls`、`xlsx`、`ppt`、`pptx` 和 `pdf`。Android 调用已安装的系统文档应用，iOS 使用 Quick Look，HarmonyOS 使用 PreviewKit；系统没有可用预览器或文件不可读时会走 `fail`。iOS 会按 `showMenu` 尽量隐藏或显示 Quick Look 操作入口；Android 与 HarmonyOS 的菜单由系统预览器决定，无法保证与微信客户端完全一致。
- `uploadFile` 在 Android、iOS 和 HarmonyOS 上同步返回 `UploadTask`，支持 `abort`、上传进度和响应头监听；Web 暂不支持。基础上传参数 `url`、`filePath`、`name`、`header`、`formData`、`timeout` 已对齐。`enableHttp2`、`enableQuic`、`enableProfile` 的平台加速或性能信息暂不保证。
- HarmonyOS 系统 socket 的绑定接口本身是异步的；`UDPSocket.bind()` 未指定端口时会先选定并同步返回一个临时端口，最终绑定成功以 `onListening` 为准，端口冲突等失败通过 `onError` 返回。Android 与 iOS 会直接返回内核实际绑定的端口。

## 系统状态栏

Dimina 使用微信多端框架的 [wx.miniapp.hideStatusBar](https://developers.weixin.qq.com/miniprogram/dev/platform-capabilities/miniapp/api/miniapp/hideStatusBar.html) 和 [wx.miniapp.showStatusBar](https://developers.weixin.qq.com/miniprogram/dev/platform-capabilities/miniapp/api/miniapp/showStatusBar.html) 控制顶部时间、电量等系统图标。微信文档标注 iOS 1.5.8 起可用，Dimina 同时支持 Android 和 HarmonyOS。跨环境运行时先检查能力。

```js
if (wx.canIUse('miniapp.hideStatusBar')) {
  wx.miniapp.hideStatusBar({ fail: console.error })
}
// 同一页面需要恢复显示时调用 wx.miniapp.showStatusBar()
```

- 普通小程序默认显示。设置随页面实例保留，切换 Tab、打开新页或返回时使用目标页的状态。退出小程序后恢复宿主状态。两个接口都接受 `success`、`fail` 和 `complete`，省略回调时返回 Promise。
- [小游戏](https://developers.weixin.qq.com/minigame/dev/reference/configuration/app.html) 读取 `game.json` 顶层布尔值 `showStatusBar`，默认 `false`。普通小程序的 `app.json` 和页面 JSON 没有这个配置项。
- `navigationStyle: "custom"` 只影响小程序导航栏。隐藏系统状态栏会保留胶囊、底部系统导航和屏幕开孔所需的安全区。iOS 宿主需使用控制器管理状态栏，定制容器应将 `childForStatusBarHidden` 转交当前页面。
- 需同时更新三端原生 SDK 与共享 JSSDK。旧宿主和 Web 不注册上述方法。

## 第三方扩展 Bridge

第三方扩展 Bridge 允许宿主向小程序暴露自定义能力，小程序通过 `wx.extBridge`、`wx.extOnBridge`、`wx.extOffBridge` 三个 API 与之通信，无需修改框架核心代码。

### 通信模型

```text
小程序 JS
  │  wx.extBridge / wx.extOnBridge / wx.extOffBridge
  ▼
Service 逻辑层（JS）
  │  invokeAPI → container
  ▼
Container（Android / iOS / Harmony / Web）
  │  路由到已注册的 ExtModuleHandler
  ▼
宿主扩展模块
```

### wx.extBridge

**用途**：向指定宿主扩展模块发起一次性调用，支持异步回调。

在 Android、iOS、Harmony 和 Web 中，扩展事件按 `module` 和 `event` 分发。即使事件与内置 API 或宿主注册的 API 同名，`wx.extBridge` 也会调用指定的扩展模块。模块未注册时会触发 `fail` 和 `complete`。升级时请同时更新宿主 SDK 和它使用的 JSSDK。

**参数**

| 参数       | 类型     | 必填 | 说明                         |
|------------|----------|------|------------------------------|
| `module`   | string   | 是   | 目标模块名，须与宿主注册时一致 |
| `event`    | string   | 是   | 事件名称                     |
| `data`     | object   | 否   | 传递给模块的参数，默认 `{}`   |
| `success`  | function | 否   | 调用成功的回调                |
| `fail`     | function | 否   | 调用失败的回调                |
| `complete` | function | 否   | 调用结束（无论成功/失败）的回调 |

**示例**

```js
wx.extBridge({
  module: 'UserModule',
  event: 'getUserInfo',
  data: { uid: '001' },
  success(res) {
    console.log('用户信息：', res)
  },
  fail(err) {
    console.error('获取失败：', err.errMsg)
  },
})
```

### wx.extOnBridge

**用途**：订阅宿主扩展模块的事件推送（如传感器数据、登录状态变化等）。同一小程序重复订阅相同的 `module` 和 `event` 时，新订阅会替换旧订阅。

> **注意**：`module` 不能为空，也不能为保留名 `DMServiceBridgeModule`。

**参数**

| 参数        | 类型     | 必填 | 说明                             |
|-------------|----------|------|----------------------------------|
| `module`    | string   | 是   | 目标模块名                       |
| `event`     | string   | 是   | 事件名称                         |
| `callBack`  | function | 是   | 每次事件推送时触发的回调函数      |
| `isSustain` | boolean  | 否   | 默认 `true`。设为 `false` 时，收到首次推送后自动取消订阅 |

**示例**

```js
wx.extOnBridge({
  module: 'UserModule',
  event: 'onStatusChange',
  callBack(res) {
    console.log('用户状态：', res.status)
  },
})
```

### wx.extOffBridge

**用途**：传入订阅时使用的 `module` 和 `event` 即可取消订阅，无需传入 `callBack`。取消后，已在队列中的旧消息也不会再触发回调。重复取消不会重复执行宿主的清理函数。

> **运行时版本**　Android、iOS 和 HarmonyOS 宿主需使用 JSSDK 1.1.4（版本码 123）或更高版本。Web 宿主需使用包含此修复的 Web SDK 重新构建。已发布的 `@dimina/fe-container-sdk@1.9.4` 无法可靠取消订阅，升级前可通过 [Web 扩展模块](#web-扩展模块) 的 `getStatus` 事件按需查询。仅重新编译小程序无法更新宿主运行时。

> **注意**：`module` 不能为空，也不能为保留名 `DMServiceBridgeModule`。

**参数**

| 参数     | 类型   | 必填 | 说明       |
|----------|--------|------|------------|
| `module` | string | 是   | 目标模块名 |
| `event`  | string | 是   | 事件名称   |

**示例**

```js
wx.extOffBridge({
  module: 'UserModule',
  event: 'onStatusChange',
})
```

### 宿主接入：注册扩展模块

宿主只需调用对应平台的注册 API，实现一个处理函数即可。同一个处理函数同时承载 `extBridge`（一次性）和 `extOnBridge`（持续订阅）两种场景：

- **一次性调用**：执行后调用 `success` / `fail`，函数返回 `void` / `null` / `nil`。
- **持续订阅**：启动事件监听并返回取消函数。宿主收到取消请求或小程序销毁时，框架会调用该函数。

宿主处理器需要自行校验 `module`、`event` 和 `data`，并在调用敏感能力前完成权限与业务身份检查。不要把任意方法反射或文件路径直接暴露给小程序。

#### Web 扩展模块

按 [Web 容器 SDK](../fe/packages/container-sdk/README.md) 安装依赖，在调用 `openApp()` 前注册模块。已有容器实例时，直接在该实例上调用 `registerExtModule()`。宿主提供挂载元素 `#root`、异步用户查询函数 `fetchUser` 和同步状态查询函数 `getStatus`。

```js
import { createContainer } from '@dimina/fe-container-sdk'
import '@dimina/fe-container-sdk/style.css'

const container = createContainer({ mount: document.getElementById('root') })
container.registerExtModule('UserModule', ({ event, data, success, fail }) => {
  if (event === 'getUserInfo') {
    if (typeof data?.uid !== 'string' || !data.uid) {
      fail?.({ errMsg: 'getUserInfo: missing uid' })
      return
    }
    fetchUser(data.uid).then(res => success?.(res)).catch(err => fail?.({ errMsg: err.message }))
    return
  }

  if (event === 'getStatus') {
    success?.({ status: getStatus() })
    return
  }

  if (event === 'onStatusChange') {
    const timer = setInterval(() => success?.({ status: getStatus() }), 1000)
    return () => clearInterval(timer)
  }

  fail?.({ errMsg: `UserModule: unknown event "${event}"` })
})
```

在 Web SDK 1.9.4 上，小程序可以在页面显示或用户点击刷新时调用以下代码。每次调用只读取一次状态，无需取消订阅。

```js
wx.extBridge({
  module: 'UserModule',
  event: 'getStatus',
  success(res) {
    console.log('用户状态：', res.status)
  },
})
```

#### Android 扩展模块

```kotlin
Dimina.getInstance().registerExtModule("UserModule") { event, data, callback ->
    when (event) {
        "getUserInfo" -> {
            val uid = data.optString("uid")
            val info = fetchUserSync(uid)          // 同步或异步均可
            callback.onSuccess(JSONObject().apply {
                put("name", info.name)
                put("uid", info.uid)
            })
            null  // 一次性调用，无需取消函数
        }
        "onStatusChange" -> {
            // 持续订阅：返回取消订阅的 Runnable
            val job = statusObserver.observe { status ->
                callback.onSuccess(JSONObject().apply { put("status", status) })
            }
            Runnable { job.cancel() }
        }
        else -> {
            callback.onFail(JSONObject().apply {
                put("errMsg", "UserModule: unknown event \"$event\"")
            })
            null
        }
    }
}
```

#### Harmony 扩展模块

按 [HarmonyOS SDK 接入步骤](../harmony/dimina/README.md) 通过 OHPM 安装依赖。这里的 `app` 是 `DMPAppManager.sharedInstance().appWithConfig(appConfig)` 返回的实例。

```ts
import { DMPMap } from '@didi-dimina/dimina'

app.registerExtModule('UserModule', (event, data, callback) => {
  if (event === 'getUserInfo') {
    // 一次性调用
    const uid = data.get('uid') as string
    fetchUser(uid).then(info => {
      callback.onSuccess(new DMPMap({ name: info.name, uid: info.uid }))
    }).catch(err => {
      callback.onFail(new DMPMap({ errMsg: err.message }))
    })
    return null  // 一次性调用，无需取消函数
  }

  if (event === 'onStatusChange') {
    // 持续订阅：返回取消函数
    const timer = setInterval(() => {
      callback.onSuccess(new DMPMap({ status: getStatus() }))
    }, 1000)
    return () => clearInterval(timer)
  }

  callback.onFail(new DMPMap({ errMsg: `UserModule: unknown event "${event}"` }))
  return null
})
```

#### iOS 扩展模块

```swift
DMPAppManager.sharedInstance().registerExtModule("UserModule") { event, data, callback in
    switch event {
    case "getUserInfo":
        let uid = data["uid"] as? String ?? ""
        fetchUser(uid: uid) { info in
            callback.onSuccess(DMPMap(["name": info.name, "uid": info.uid]))
        }
        return nil  // 一次性调用

    case "onStatusChange":
        // 持续订阅：返回取消闭包
        let token = statusObserver.observe { status in
            callback.onSuccess(DMPMap(["status": status]))
        }
        return { statusObserver.remove(token) }

    default:
        callback.onFail(DMPMap(["errMsg": "UserModule: unknown event \"\(event)\""]))
        return nil
    }
}
```

### 生命周期说明

| 时机                   | 行为                                       |
|------------------------|--------------------------------------------|
| `wx.extOnBridge` 调用  | 框架调用宿主处理函数，保存返回的取消函数      |
| `wx.extOffBridge` 调用或单次订阅收到首次推送 | 框架移除小程序回调，并通知宿主执行取消函数、清除订阅记录 |
| 重复订阅同一事件        | 框架自动先取消旧订阅，再建立新订阅           |
| 小程序销毁             | 框架执行所有未取消的订阅的取消函数，防止泄漏  |

### 本地文件缓存

Android、iOS、Harmony 的 FileSystemManager 读写、目录操作、Promise/回调用法和容量边界见 [FileSystemManager 本地文件缓存](./FileSystemManager.md)。
