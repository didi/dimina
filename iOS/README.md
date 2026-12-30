# Dimina iOS SDK

## 系统要求

- iOS 15.0+
- Xcode 26.0+（Swift 6.2 或更高版本）

Dimina 的 `Package.swift` 声明 Swift tools 6.0，依赖的 [MMKV 2.5.0](https://github.com/Tencent/MMKV/blob/v2.5.0/Package.swift) 要求 Swift tools 6.2。Dimina 源码仍以 Swift 5 语言模式编译，宿主无需开启 Swift 6 严格并发模式。

## 快速接入

### 步骤 1: 添加 SDK 到项目

通过 Swift Package Manager 将 Dimina SDK 添加到自己的 iOS 宿主工程。首次接入内置包时，使用带资源的本地 Swift Package。

#### Swift Package Manager

1. 检出所需版本的 Dimina 仓库，按步骤 2 准备小程序包。
2. 在宿主应用的 Xcode 工程中选择 **File > Add Package Dependencies… > Add Local…**，选中含 `Package.swift` 的 Dimina 仓库根目录。
3. 将 **Dimina** product 添加到宿主 target。

Xcode 也支持使用仓库地址添加指定版本的远程依赖：

```txt
https://github.com/didi/dimina.git
```

当前 Swift Package 从仓库的 `shared/jssdk/` 直接打包运行时。部分旧标签的 `Package.swift` 仍引用 `Resources/JsSdk.bundle`，且目录里只有占位文件。使用这些旧版本时，请改用本地 Swift Package，并把同一版本的 `shared/jssdk/config.json` 和 `shared/jssdk/main.zip` 一起复制到 `iOS/dimina/Resources/JsSdk.bundle/`。

#### 依赖安装失败排查

如果 Xcode 提示 `no versions of 'dimina' match the requirement`，先核对版本标签和工具链。这个错误发生在依赖解析阶段，尚未编译 SDK 源码。

以 `1.7.7` 为例，Xcode 的 **Exact Version** 填写 `1.7.7`，对应的 Git 标签是 `v1.7.7`。在终端检查远端是否提供该标签：

```bash
git ls-remote --tags https://github.com/didi/dimina.git 'refs/tags/v1.7.7' 'refs/tags/v1.7.7^{}'
xcodebuild -version
xcrun swift --version
```

- 如果查询失败，先检查 GitHub 网络连接或 Git 代理配置；如果查询成功但没有输出，所选版本尚未提供对应标签。
- 同时检查终端和 **Xcode > About Xcode** 中的版本。接入当前 SDK 时，请使用 Xcode 26.0 或更高版本。将宿主切换为 Swift 5 语言模式无法解决工具链版本过低的问题。
- 标签存在且 Xcode 版本满足要求时，取消添加窗口，执行 **File > Packages > Reset Package Caches**，重新添加依赖并执行 **Resolve Package Versions**，让 Xcode 重新读取远端标签。

若仍失败，在宿主工程目录执行依赖解析并保留完整日志，将下面的 `Host` 替换为实际工程名和 scheme；使用 workspace 的工程将 `-project Host.xcodeproj` 替换为 `-workspace Host.xcworkspace`：

```bash
xcodebuild -resolvePackageDependencies -project Host.xcodeproj -scheme Host
```

根据日志区分标签不可用、工具链不兼容、源码依赖冲突和二进制下载失败。只选择核心 `Dimina` product 时，SwiftPM 仍可能下载同包内的高德 XCFramework；这类下载错误需要检查 Release 附件的访问情况。

### 步骤 2: 准备小程序资源

先按[小程序接入指南](https://didi.github.io/dimina/docs.html?doc=integration)生成小程序 ZIP 和宿主 `config.json`。将业务包按下方目录结构放入宿主的 `JsApp.bundle`，并将整个 bundle 加入应用 target 的 **Copy Bundle Resources**。

使用本地 Swift Package 时，也可以在 Dimina 仓库根目录执行下列命令，业务包路径和 appId 请换成自己的值。

```sh
cp -R /path/to/native-package/wx0123456789abcdef iOS/dimina/Resources/JsApp.bundle/
```

SDK 按 `appId` 查找小程序。Swift Package 和宿主的 `JsApp.bundle` 都有同名应用时，优先使用 Swift Package 中配置完整、入口文件有效的包。如果配置不可用、`appId` 与目录名不一致，或 `main/logic.js`、`main/app-config.json` 缺失或为空，SDK 会继续查找宿主包。应用列表、跨小程序跳转和安装使用相同的选择规则，同一 `appId` 只显示一次。

旧包可以省略配置中的 `appId`，此时使用目录名。只有版本号、缺少展示或入口信息的旧包仍可由宿主显式启动，不会覆盖配置完整的同名包。通过 `installMiniProgram` 安装且有效的宿主管理包不会被内置包替换。

仓库示例工程会在构建时通过 `copy-shared-resources.sh` 从 `shared/jsapp/` 和 `shared/jssdk/` 同步资源，使用该示例时将业务包放入 `shared/jsapp/`。

`JsApp.bundle` 下每个小程序文件夹包含以下内容：

1. `config.json` - 小程序配置文件，包含以下字段：

```json5
{
  "appId": "wx92269e3b2f304afc", // 小程序唯一标识
  "name": "小程序名称",
  "path": "example/index", // 小程序入口路径
  "versionCode": 1, // 启动小程序时会根据版本号确认是否需要更新
  "versionName": "1.0.0"
}
```

2. `[appId].zip` - 小程序代码包，文件名需与 appId 一致

目录结构示例：

```txt
JsApp.bundle/
  ├── wx92269e3b2f304afc/
  │   ├── config.json
  │   └── wx92269e3b2f304afc.zip
  └── wxbaf4b47de04f1d8a/
      ├── config.json
      └── wxbaf4b47de04f1d8a.zip
```

内置包会在启动时按 `versionCode` 复制或解压到应用沙盒目录后运行。动态下发、远程下载和 `wx.getUpdateManager` 的职责边界请参考[小程序包更新说明](https://didi.github.io/dimina/docs.html?doc=update)。

### 步骤 3: 启动小程序

以下步骤适用于全屏启动。需要在卡片或底部弹层中运行时，请参阅[嵌入原生页面](https://didi.github.io/dimina/docs.html?doc=integration#嵌入原生页面)。

```swift
import Dimina
import SwiftUI

struct ContentView: View {
    var body: some View {
        Button("启动小程序") {
            launchMiniProgram()
        }
    }

    func launchMiniProgram() {
        if let windowScene = UIApplication.shared.connectedScenes.first as? UIWindowScene,
            let window = windowScene.windows.first
        {
            let navController = UINavigationController()

            // 创建一个新的 ContentView 作为根视图，可以自行替换
            let contentView = ContentView()
            let hostingController = UIHostingController(rootView: contentView)
            
            hostingController.navigationItem.title = "星河小程序"

            // 设置为根视图
            navController.viewControllers = [hostingController]
            window.rootViewController = navController

            // 创建小程序配置和实例
            let manager: DMPAppManager = DMPAppManager.sharedInstance()
            var appConfig: DMPAppConfig = DMPAppConfig(appName: "小程序名称", appId: "wx92269e3b2f304afc")
            appConfig.isDebugMode = true
            // appConfig.updateManifestUrl = "https://example.com/jsapp/wx92269e3b2f304afc.json" // 可选：远程更新 manifest
            let app: DMPApp = manager.appWithConfig(appConfig: appConfig)

            // 设置导航
            app.getNavigator()!.setup(navigationController: navController)

            // 启动小程序
            Task { @MainActor in
                let launchConfig: DMPLaunchConfig = DMPLaunchConfig()
                await app.launch(launchConfig: launchConfig)
            }
        }
    }
}
```

卸载已安装包时，默认保留小程序 Storage 和持久文件；传入 `clearUserData: true` 才会一并清除：

```swift
try await DMPAppManager.sharedInstance().uninstallMiniProgram(
    appId: "wx92269e3b2f304afc"
)
```

并发更新、待更新包清理和各端完整行为见[小程序包更新说明](https://didi.github.io/dimina/docs.html?doc=update)。

#### 调试模式与 vConsole

在启动前设置 `appConfig.isDebugMode = true`，可为指定小程序启用 vConsole。启用后，SDK 会在加载 pageFrame 时追加 `?vconsole=1`。SDK 的 Debug 构建还会在 iOS 16.4 及以上将 WKWebView 标为可检查，供 Safari Web Inspector 调试渲染层。

JSSDK 直接依赖 vConsole，并随 pageFrame 静态同步打包；只有检测到该启用标记时，pageFrame 才会在 render 初始化前同步初始化 vConsole。

启用后，逻辑线程的 `console.log/info/warn/error/debug` 和 `wx.request` 请求记录会转发到 vConsole。`MiniProgram Storage` 是当前小程序 MMKV 缓存的编辑面板，通过原生 MMKV 快照读取，普通与加密存储用 `encrypted` 字段区分，支持以 JSON 新增、编辑值和确认删除，操作立即生效并重新读取 MMKV；也可点击 Refresh 手动刷新；vConsole 自带的 Storage 页仍显示 WebView 存储。未开启调试时不采集这些数据，目前不包含上传、下载和 WebSocket 流量。


### 关闭小程序

当不再需要小程序时，可以关闭它：

```swift
try await app.closeMiniProgram()

// MainActor 上销毁全部小程序实例，保留持久化数据
try await DMPAppManager.sharedInstance().destroyAllMiniPrograms()
```

`closeMiniProgram()` 会先完成页面退出、App/Page 隐藏和可能存在的来源小程序恢复，再销毁运行时。`destroy()` 是底层资源回收入口，不应代替可见小程序的正常关闭。

## Objective-C 工程接入

OC 工程也通过上面的 Swift Package Manager 步骤添加 **Dimina** product，不需要把宿主迁移为 Swift。以下示例要求 SDK 提供 `DMPObjC*` 接口；未提供这些类的旧版本需要先升级。

在 `.m` 文件导入 SwiftPM 生成的模块（`Enable Modules (C and Objective-C)` 设为 `YES`，不需要宿主 Bridging Header）：

```objc
@import Dimina;
```

在主线程创建实例，并接入宿主现有的 `UINavigationController`：

```objc
DMPObjCManager *manager = DMPObjCManager.shared;
[manager setupWithApiNamespaces:@[]];
DMPObjCAppConfig *config = [[DMPObjCAppConfig alloc]
    initWithAppName:@"小程序名称" appId:@"wx92269e3b2f304afc"];
config.isDebugMode = YES; // 按需开启，线上通常关闭
// 没有内置包时，设置真实的远程 manifest 地址：
// config.updateManifestUrl = @"https://your-server/jsapp/wx92269e3b2f304afc.json";
DMPObjCApp *app = [manager appWithConfig:config];
[app setupWithNavigationController:self.navigationController];

DMPObjCLaunchConfig *launch = [DMPObjCLaunchConfig new];
launch.query = @{ @"from": @"objc-host" };
launch.launchAnimated = @YES;
[app launchWithConfig:launch completion:^(BOOL launched) {
    if (!launched) {
        NSLog(@"小程序启动失败或有操作正在进行");
    }
}];
```

- 宿主需持有 `DMPObjCApp`，后续可调用 `hideWithCompletion:` 保留后台实例、`closeWithCompletion:` 正常退出并销毁，或 `[manager destroyAllMiniProgramsWithCompletion:...]` 销毁全部实例。这些关闭接口的回调参数是 `NSError *`，成功为 `nil`，不会清除持久化用户数据。
- 管理器和实例接口在主线程调用，异步完成回调也在主线程执行一次。启动返回 `YES` 表示原生启动路径成功，不代表 JS 页面已触发 `onReady`。
- `appEntryPath`、`query`、`scene`、`referrerInfo` 等启动字段与 Swift 版本一致。可选布尔值使用 `NSNumber *`，`nil` 保留 SDK 默认值，显式关闭应传 `@NO`。启动配置在调用时复制，之后修改不会影响本次启动。
- 首次启动前设置导航容器；同一实例再次进入时直接调用 `launchWithConfig:completion:`，避免重复重设导航栈。
- 资源准备方式与 Swift 接入相同。内置包可以放在宿主或本地 SDK 的 `JsApp.bundle` 中。已准备好 JSSDK 的宿主也可配置 `updateManifestUrl` 下载小程序首包。

可复制的完整控制器示例：[DMPExampleViewController.h](Examples/ObjectiveC/DMPExampleViewController.h)、[DMPExampleViewController.m](Examples/ObjectiveC/DMPExampleViewController.m)。把它们加入链接了 Dimina product 的 OC target，将控制器放入宿主导航栈，再从按钮调用 `openMiniProgram`。示例中的 appId 和资源/manifest 需替换成实际小程序。

可在仓库根目录运行 `bash iOS/Examples/ObjectiveC/verify.sh`，构建真实 SwiftPM SDK 并编译 arm64/x86_64 模拟器 OC 示例；这项检查不包含启动运行或真机验证。

此适配覆盖宿主启动与实例生命周期；Swift 扩展模块、地图 provider 等协议暂未通过此 OC facade 导出。

## 权限处理

如果小程序会使用相机、位置等系统能力，需要在 `Info.plist` 中添加对应的权限说明：

```xml
<key>NSCameraUsageDescription</key>
<string>小程序需要使用您的相机</string>
<key>NSLocationWhenInUseUsageDescription</key>
<string>小程序需要使用您的位置信息</string>
```


## 示例项目

运行命令：
```bash
open iOS/dimina.xcodeproj
```

使用 Xcode 打开 `dimina.xcodeproj` 可以查看示例项目。示例工程构建前会执行 `copy-shared-resources.sh`，将根目录 `shared/jsapp` 和 `shared/jssdk` 中的资源同步到 `iOS/dimina/Resources`。

## 运行测试

在 Xcode 中选择已安装的 iOS 模拟器，再执行 **Product > Test**。命令行可先用 `xcrun simctl list devices available` 获取设备标识，在仓库根目录运行：

```bash
xcodebuild test \
  -project iOS/dimina.xcodeproj \
  -scheme dimina \
  -destination 'platform=iOS Simulator,id=<SIMULATOR_UDID>' \
  -resultBundlePath /tmp/DiminaTests.xcresult
```

GitHub Actions 固定使用 macOS 26 和 Xcode 26.5，并选择与 iOS Simulator SDK 主次版本一致的 runtime。缺少对应模拟器时会创建或安装，等待启动完成后再执行完整测试，不会回退到旧 runtime。

### 模拟器的 JavaScriptCore 兼容性

部分模拟器 runtime 的 JavaScriptCore 地址处理差异可能导致 PAG 重复播放时在 `JSRopeString::resolveToBuffer` 或 JSC 编译线程崩溃。出现此类问题时，应保留完整指针、崩溃指令和 runtime 版本，并用同一构建产物检查 runtime 兼容性。

选择 runtime 后需检查 PAG 的两种传输方式、像素结果和完整播放流程。模拟器的兼容性限制不改变 SDK 的最低 iOS 支持版本。
