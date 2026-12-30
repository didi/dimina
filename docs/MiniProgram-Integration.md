# 将已有小程序接入 Dimina

[文档中心](./README.md) · [能力参考](./API-Reference.md) · [接入与排查](./Integration-Troubleshooting.md)

正式接入时，在已有或新建的宿主工程中添加目标平台的 Dimina SDK。小程序源码可以留在原工程，编译后的资源可供多个平台使用。第一次接入可以先选一个目标平台，把小程序首页跑起来。想先体验容器，可以打开[在线演示](https://didi.github.io/dimina/)或在本地运行[仓库示例](../README.md#最快上手)。

## 1. 编译小程序源码

使用 Node.js 22.22.3+。如果小程序依赖 npm 组件，请先按 [npm 组件接入步骤](../fe/packages/compiler/docs/npm-support.md) 生成 `miniprogram_npm/`。在包含 `app.json` 的小程序源码目录中执行以下命令。

```sh
npx @dimina/compiler build -c . -s ./dist
```

DMCC 从源码目录下的 `project.config.json` 读取 `appid`。同目录的 `project.private.config.json` 可以覆盖该字段。如果使用 `miniprogramRoot` 把源码放在子目录，`-c` 应指向 `app.json` 所在的子目录，并在那里提供包含 `appid` 的 `project.config.json`。

使用 Taro、uni-app 等框架时，先构建微信小程序，再将 `-c` 指向构建产物中 `app.json` 所在的目录。

编译成功后，`dist/<appId>/` 下有 `main/app-config.json`、`main/logic.js`、页面视图、样式、静态资源，以及项目使用的分包。`main/app-config.json` 是 DMCC 生成的运行时配置。移动端内置包需要的 `config.json` 和 ZIP 在第 2 步制作。命令选项见 [DMCC 使用说明](../fe/packages/compiler/README.md)。

新版 DMCC 和运行时按页面逻辑宽度将 WXSS 声明和内联样式中的 `rpx` 换算为 `px`。桌面端默认按窗口宽度缩放，逻辑宽度保持 414，逻辑高度随窗口比例变化。在 `app.json` 中设置 `resizable: true` 后，窗口宽度变化时会重新换算 `rpx`。已有小程序包重新编译后即可采用这套换算。

- **Web** 将 `dist/` 部署到 `resourceBaseUrl`，按 [Web 容器 SDK](../fe/packages/container-sdk/README.md) 提供 `pageFrame.html`，再调用 `openApp({ appId })`。部署在站点子目录时，将该目录设为 `resourceBaseUrl`，例如 `/miniapps/`。
- **桌面** 将 `dist/` 用作 `packagesDir`，按[桌面客户端接入](./Desktop-Integration.md)调用 `openApp`。
- **Android、iOS、Harmony** 继续制作下面的宿主内置包。

## 2. 制作移动端宿主内置包

在 macOS 或 Linux 上，从上一步的目录运行以下命令。将 `app_id` 替换为自己编译产物的目录名。

```sh
app_id=wx0123456789abcdef
package_dir="$PWD/native-package/$app_id"
mkdir -p "$package_dir"
(
  cd "dist/$app_id" &&
  rm -f "$package_dir/$app_id.zip" &&
  zip -qr "$package_dir/$app_id.zip" .
)
unzip -Z1 "$package_dir/$app_id.zip"
```

ZIP 打开后应直接看到 `main/` 和项目使用的分包目录。用图形压缩工具时，选中 `dist/<appId>/` **里面的全部内容**，让包内路径保持为 `main/app-config.json`、`main/logic.js` 等。

在 ZIP 旁创建 `native-package/<appId>/config.json`。这是内置包的元数据，由宿主打包流程提供。下面的 `path` 要换成项目的实际入口，默认首页可取编译配置中的 `app.entryPagePath` 或 `app.pages[0]`。

```json
{
  "appId": "wx0123456789abcdef",
  "name": "我的小程序",
  "path": "pages/index/index",
  "versionCode": 1,
  "versionName": "1.0.0"
}
```

最后得到：

```text
native-package/
└── wx0123456789abcdef/
    ├── config.json
    └── wx0123456789abcdef.zip
```

`appid`、宿主启动时传入的 `appId`、元数据中的 `appId`、目录名和 ZIP 文件名应使用同一个 ID。更新内置包时递增 `versionCode`，SDK 才会用新包替换已有的普通缓存包。

## 3. 放入宿主并首次启动

将整个 `<appId>/` 目录复制到对应位置，然后按目标平台文档初始化 SDK 并启动：

| 平台 | `<appId>/` 的上级目录 | 启动方式 |
| --- | --- | --- |
| Android | 宿主模块 `app/src/main/assets/jsapp/` | [Android SDK](../android/README.md#步骤-4-启动小程序) 中的 `startMiniProgram` |
| iOS | 宿主的 `JsApp.bundle/`，或本地 Swift Package 的 `iOS/dimina/Resources/JsApp.bundle/` | 按 [iOS SDK](../iOS/README.md#快速接入) 添加 Swift Package，再调用 `app.launch`。当前版本自动打包 JSSDK |
| HarmonyOS | 宿主模块 `entry/src/main/resources/rawfile/jsapp/` | [Harmony SDK](../harmony/dimina/README.md#步骤-5创建小程序并启动) 中的路由绑定、包加载与 `launch` |

其他宿主与扩展安装方式：

- **Flutter 宿主**：通过[各端原生 SDK](./Flutter-Integration.md)启动。
- **远程动态下发**：首次跑通内置包后，如需独立下发资源，可接入[远程 manifest](./MiniProgram-Update.md)。
- **宿主自行安装 ZIP**：如果宿主直接调用 `installMiniProgram` 安装 ZIP，请将 `config.json` **放进 ZIP 根目录**，参见[本地安装包格式](./Host-Package-Management.md#安装包格式)。

先验证首页和页面跳转，再按[能力参考](./API-Reference.md)核对业务使用的组件与 `wx` API，以及目标平台的权限和宿主配置。

## 嵌入原生页面

卡片、列表中的固定区域或底部弹层可以复用第 1、2 步的编译产物和内置包。宿主负责区域的位置、宽高、圆角、遮罩和转场，SDK 负责区域内的页面栈和交互。需要全屏时继续使用第 3 步的启动方式。

多个区域可以同时展示不同 `appId` 的小程序。每个区域使用一个独立容器。同一个 `appId` 在运行中或退到后台后仍占用实例，切换容器或展示方式前先关闭它。下面使用[卡片示例](../examples/miniprogram/embedded-card)的应用 ID 和入口。

卡片通过 `wx.navigateToMiniProgram` 打开的另一个小程序也在该区域内运行。返回后恢复原卡片，关闭整个区域会一并释放其中的页面和小程序。

做底部弹层时，可以把弹层的内容视图作为容器。拖动时直接修改内容视图的布局高度，无需反复启动小程序。只做平移或缩放动画时，逻辑视口保持不变。弹层关闭时按下方各平台的方式释放实例。

### Android

按 [Android SDK](../android/README.md) 初始化，在 `ComponentActivity` 的主线程中传入专用的 `ViewGroup`。例如在布局中为 `FrameLayout` 设置 `350dp × 320dp`。

```kotlin
val card = findViewById<FrameLayout>(R.id.card)
val handle = Dimina.getInstance().launchEmbedded(
    activity = this,
    container = card,
    miniProgram = MiniProgram("wx4750000000000000", name = "卡片", path = "pages/card"),
    onClose = { card.visibility = View.GONE }
)
```

SDK 等待布局得到有效尺寸后加载内容。可调用 `handle.hide()` 和 `handle.show()` 保留页面并控制显隐。宿主可以将返回操作交给 `handle.navigateBack()`，它会优先处理卡片内的弹窗、页面和由卡片打开的其他小程序。回到最初的根页后，该方法返回 `false`，由宿主处理返回。移除区域前调用 `handle.close()`，宿主 Activity 销毁时 SDK 也会关闭实例。

卡片使用宿主的 `ComponentActivity`，不会创建 `DiminaActivity`。只实现了 `handleAction(DiminaActivity, …)` 的自定义处理器仅适用于全屏启动。两种模式共用的宿主能力可以通过 [Android 扩展模块](./API-Reference.md#android-扩展模块)注册，供小程序用 `wx.extBridge` 调用。

### iOS

在 `UIViewController` 中将 `card` 加入视图树，约束其宽高为 `350 × 320` pt。布局完成后在主线程的异步方法里调用以下代码。SDK 将独立的子导航控制器挂到 `card` 上，无需为它调用 `getNavigator().setup`。

```swift
let config = DMPAppConfig(appName: "卡片", appId: "wx4750000000000000")
let app = DMPAppManager.sharedInstance().appWithConfig(appConfig: config)
let started = await app.launchEmbedded(
    in: card, parent: self, launchConfig: DMPLaunchConfig(appEntryPath: "pages/card")
)
```

容器尺寸为零、未加入指定父控制器的视图树或实例已在运行时，启动返回 `false`。保留启动成功的 `app`，移除卡片前调用 `try await app.closeMiniProgram()`。

### HarmonyOS

按 [Harmony SDK](../harmony/dimina/README.md) 在 EntryAbility 中调用 `DMPApp.init` 后使用 `DMPEmbeddedView`。组件自带导航栈和包加载流程，移除组件会关闭对应实例。

```ts
import { DMPAppConfig, DMPEmbeddedView } from '@didi-dimina/dimina'

@Component
struct MiniProgramCard {
  @State visible: boolean = true
  @State compact: boolean = false
  private config: DMPAppConfig = new DMPAppConfig('卡片', 'wx4750000000000000')

  build() {
    Column() {
      Button('调整大小').onClick(() => { this.compact = !this.compact })
      if (this.visible) {
        Stack() {
          DMPEmbeddedView({
            appConfig: this.config,
            entryPath: 'pages/card',
            onClose: (): void => { this.visible = false }
          })
        }.width(this.compact ? 280 : 350).height(this.compact ? 260 : 320).clip(true)
      }
    }
  }
}
```

可通过 `onLaunch` 获取启动结果，通过 `onAppCreated` 注册宿主扩展。卡片内的输入框唤起软键盘时，首次按返回键先收起键盘。若同一宿主页面有多张卡片，返回键会优先处理可见弹窗、预览、详情页或卡片打开的其他小程序，每次只处理一张卡片。根页默认关闭卡片。传入 `onRootBack` 时由宿主决定根页的返回行为。

### 视口与验收

- `wx.getWindowInfo()` 和 `wx.getSystemInfoSync()` 的 `windowWidth`、`windowHeight` 取当前页面可用区域的逻辑尺寸。`screenWidth`、`screenHeight` 保留设备信息。卡片不再叠加全屏导航栏、胶囊和系统安全区，宿主应将容器放在合适的安全区域内。
- 使用内置 TabBar 时，窗口高度扣除 TabBar 实际占用的高度。例如在 320 × 240 的容器里，若底栏占 50，页面首次读取的窗口就是 320 × 190。进入不带底栏的详情页后，窗口为 320 × 240。
- 页面可在 `onResize(event)` 中读取 `event.size.windowWidth` 和 `event.size.windowHeight`。需要跨页面监听时，先检查 `wx.canIUse('onWindowResize')`，再用 `wx.onWindowResize(listener)` 订阅，卸载时用 `wx.offWindowResize(listener)` 取消。
- 示例使用 `<page-meta root-font-size="16px" />`、`1rem` 内边距和 `10rem` 高的面板。在逻辑屏幕为 390 × 844 的设备上，容器为 350 × 320 时面板应为 318 × 160。将容器改成 280 × 260 后面板应为 248 × 160。固定的 `20rem` 内容高度仍为 320，超出视口的部分在卡片内滚动。
- 点击示例的面板、详情、弹窗和菜单，检查跳转及遮罩是否留在卡片内，并在弹窗显示时点击外部原生按钮。系统权限请求、系统选择器等仍按平台规则展示。

## 使用仓库示例的打包脚本

用仓库自带的原生示例试跑时，可以按以下步骤生成共享资源：

1. 将小程序源码放入 `examples/miniprogram/<项目目录>/`。
2. 在 `fe/` 安装依赖并执行 `pnpm compile`，将示例编译到 `fe/packages/container/public/<appId>/`。
3. 执行 `pnpm generate:app`，脚本会读取其中以 `wx` 或 `dd` 开头的应用目录，生成 `shared/jsapp/<appId>/config.json` 和同目录的 `<appId>.zip`。

原生示例会同步这份共享资源，每次生成都会递增已有包的版本号。更多命令见[前端工作区说明](../fe/README.md#资源生成工具)。
