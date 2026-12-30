# Dimina Harmony SDK

Dimina Harmony SDK 用于在 HarmonyOS 应用中加载和运行小程序，并提供导航、分享、消息及宿主扩展能力。

## 系统环境

- HarmonyOS 5.0.0+
- `compatibleSdkVersion`: 12

命令行构建使用 JDK 17，并确保 `JAVA_HOME` 和 `PATH` 指向同一版本。不要直接复用新版 IDE 的 JBR：CLI `6.0.2.640` 的打包器在 JBR 25 下存在空路径清理问题，可能删除构建工作目录。CI 配置固定 JDK 17；其他 CLI 版本也应先确认其 Java 兼容范围。

## 快速接入

### 步骤 1：安装 SDK

```sh
ohpm install @didi-dimina/dimina
```

### 步骤 2：初始化

在应用的 EntryAbility 中初始化 DMPApp：

```ts
const dmpConfig: DMPEntryContext = {
  getContext: (): common.UIAbilityContext => {
    return this.context;
  },
  getWindowStage: (): window.WindowStage => {
    return windowStage;
  }
};
DMPApp.init(dmpConfig, { virtualFilePrefix: 'host-file://' });
```

### 步骤 3：配置路由

在已经存在的 Navigation 中绑定 routerFactory。如果业务侧已经定义了 routerFactory，需要合并 Dimina 的页面路由：

```ts
  Navigation(this.pageInfos) {
        .....
  }
  .navDestination(this.routerFactory)

  @Builder
  routerFactory(name: string, paramMap: Map<string, Object>) {
    if (name == DMPPage.ROUTE_NAME) {
      DMPPage({ uri: name, param: paramMap });
    } else if (name == DMPPhotoPreview.ROUTE_NAME) {
      DMPPhotoPreview({ uri: name, param: paramMap });
    }
  }
```

#### `wx.navigateTo` 的过渡背景

新页加载时，ArkWeb 透出页面容器的底色。页面 JSON 的 `backgroundColor` 优先于 `app.json` 的 `window.backgroundColor`，显式配置的白色也会保留。建议固定主题的页面把这个值设成与首屏 WXSS 相同的颜色。

两处都未配置时，SDK 会尝试沿用来源页当前覆盖整个视口的纯色背景，适用于通过 WXSS 切换深浅色的页面。候选图层需要同时覆盖视口中心和四角，且自身和祖先都完全不透明。读取不到纯色时回退到来源页的原生底色。图片、渐变或局部色块无法可靠推断目标页主题。过渡底色不会改写目标页样式，也不要求小程序预加载页面。

推荐用上面的 `DMPPage` 接入。自定义 `NavDestination` 时，应直接挂载 `DMPPageContainer` 并让它覆盖页面区域，避免宿主的白色遮罩盖住容器。`domReady` 表示页面 DOM 已挂载，ArkWeb 可能仍在绘制首帧。

### 步骤 4：引入小程序业务代码

先按[小程序接入指南](https://didi.github.io/dimina/docs.html?doc=integration)将 DMCC 产物打成 ZIP 并生成宿主 `config.json`。把包含这两个文件的 `<appId>/` 目录放入宿主的 `entry/src/main/resources/rawfile/jsapp/`。仓库示例工程会在构建时从 `shared/jsapp/` 同步资源。

每个小程序文件夹需包含以下内容：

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
rawfile/
  └── jsapp/
      ├── wx92269e3b2f304afc/
      │   ├── config.json
      │   └── wx92269e3b2f304afc.zip
      └── wxbaf4b47de04f1d8a/
          ├── config.json
          └── wxbaf4b47de04f1d8a.zip
```

内置包会在启动时按 `versionCode` 解压到应用沙盒版本目录后运行。动态下发、远程下载和 `wx.getUpdateManager` 的职责边界请参考[小程序包更新说明](https://didi.github.io/dimina/docs.html?doc=update)。

### 步骤 5：创建小程序并启动

以下步骤适用于全屏启动。需要在卡片或底部弹层中运行时，请参阅[嵌入原生页面](https://didi.github.io/dimina/docs.html?doc=integration#嵌入原生页面)。

1. 创建小程序实例

```ts
const appConfig: DMPAppConfig = new DMPAppConfig("小程序名称", "appId")//appId 小程序唯一标识
appConfig.isDebugMode = true
// appConfig.updateManifestUrl = "https://example.com/jsapp/appId.json" // 可选：远程更新 manifest
this.app = DMPAppManager.sharedInstance().appWithConfig(appConfig)
```

2. 绑定当前NavPathStack

```ts
this.app.router.init(this.pageInfos)
this.app.startPackageLoader(getContext(this) as common.UIAbilityContext)
```

3. 启动配置

```ts
const launchConfig: DMPLaunchConfig = new DMPLaunchConfig()
launchConfig.openType = DMPOpenType.NavigateTo
this.app.launch(launchConfig)
```

`DMPApp` 可以由宿主持有，但 `closeDimina()` 会释放其 Worker、页面和原生监听。再次打开同一实例时，
仍需按上述顺序调用 `startPackageLoader()` 和 `launch()`；SDK 会重新注册应用并完整重建临时运行态。
如果宿主自行维护 appId 到实例的映射，不要在已有新实例运行时复用更早关闭的同 appId 实例。

宿主主动关闭小程序时，调用统一退出入口：

```ts
await this.app.closeMiniProgram()
```

该入口会通过 `DMPAppManager.exitMiniProgram` 完成生命周期派发、运行时回收，并在存在来源小程序时恢复来源。`closeDimina()` 是底层关闭原语，不负责跨小程序来源恢复。

卸载已安装包时，默认保留小程序 Storage 和持久文件；第二个参数传 `true` 才会一并清除：

```ts
await DMPAppManager.sharedInstance().uninstallMiniProgram('appId')
await DMPAppManager.sharedInstance().uninstallMiniProgram('appId', true)
```

并发更新、待更新包清理和各端完整行为见[小程序包更新说明](https://didi.github.io/dimina/docs.html?doc=update)。

### 宿主网络拦截

首次调用 `appWithConfig()` 前设置 `DMPAppConfig.networkInterceptor`，可为该小程序统一校验目标地址并注入请求头。拦截覆盖 `wx.request`、`wx.downloadFile`（含流式下载）、`wx.uploadFile` 和 `wx.connectSocket`。未设置回调时，SDK 继续使用默认传输。

以下示例按协议、域名和端口组成的完整 origin 校验目标，并从宿主读取当前 token。

```ts
import { url } from '@kit.ArkTS';
import { DMPAppConfig, DMPNetworkRequest, DMPNetworkRequestOptions, DMPSocketTransportFactory } from '@didi-dimina/dimina';

function createAppConfig(readAccessToken: () => string, socketFactory?: DMPSocketTransportFactory): DMPAppConfig {
  const config = new DMPAppConfig('小程序名称', 'appId');
  const allowedOrigins = new Set<string>(['https://api.example.com', 'wss://socket.example.com']);

  config.networkInterceptor = (request: DMPNetworkRequest): DMPNetworkRequestOptions | null => {
    const target = url.URL.parseURL(request.url);
    if (!allowedOrigins.has(target.origin)) return null;

    const token = readAccessToken();
    return token ? { headers: { Authorization: `Bearer ${token}` } } : null;
  };
  config.networkWebSocketTransportFactory = socketFactory;
  return config;
}
```

回调接受 `api`、`url`、`method` 和 `headers`。返回 `{}` 允许发送，返回 `headers` 可按大小写不敏感的字段名覆盖小程序请求头。返回 `null` 或抛出异常会拒绝请求。SDK 会按目标地址设置 `Host` 等传输层字段。启用拦截后的 HTTP 传输会直接返回 3xx 响应，由小程序发起的下一次请求仍需通过宿主检查。

回调始终在宿主主线程同步执行。`wx.request` 和文件传输所在的 Worker 通过 SDK 内部消息等待审批，请求头只交给原生传输。回调超时会拒绝请求。宿主可在回调内读取已缓存的凭据，服务端应避免在响应中回显鉴权信息。

需要拦截 `wx.connectSocket` 时，宿主还要配置 `networkWebSocketTransportFactory`。工厂每次返回一个实现 `DMPSocketTransport` 的新客户端，负责校验服务端证书及主机名、遇到握手重定向时终止连接，并支持关闭尚未完成的握手。系统 WebSocket 会自动处理握手重定向，当前没有关闭该行为的选项。配置拦截器后，缺少此工厂会拒绝 WebSocket 连接。

此配置作用于上述 4 个 `wx` API（`request`、`downloadFile`、`uploadFile`、`connectSocket`），且仅对当前 `DMPAppConfig` 对应的实例生效。通过 `wx.navigateToMiniProgram` 打开的子小程序不会自动继承来源小程序的拦截器；WebView 页面流量、渲染层资源加载、宿主分包下载，以及 `wx.getImageInfo`、`wx.getVideoInfo`、`TCPSocket`、`UDPSocket` 等其他外联能力不经过此拦截器。

### 调试模式与 vConsole

当 `appConfig.isDebugMode = true`，或当前 HAP 为 debug 包时，SDK 会在加载 pageFrame 时追加 `?vconsole=1`。

JSSDK 直接依赖 vConsole，并随 pageFrame 静态同步打包；只有检测到该启用标记时，pageFrame 才会在 render 初始化前同步初始化 vConsole。

启用后，逻辑线程的 `console.log/info/warn/error/debug` 和 `wx.request` 请求记录会转发到 vConsole。`MiniProgram Storage` 是当前小程序 MMKV 缓存的编辑面板，通过原生 Storage API 读取，支持以 JSON 新增、编辑值和确认删除，操作立即生效并重新读取 MMKV；也可点击 Refresh 手动刷新；vConsole 自带的 Storage 页仍显示 WebView 存储。未开启调试时不采集这些数据，目前不包含上传、下载和 WebSocket 流量。

逻辑层 QuickJS 的断点、单步、变量查看和表达式求值需要 Debug HAP、DMCC `--sourcemap`
产物及显式调试端口。完整配置与 HDC 端口转发步骤见
[Harmony 逻辑层 JavaScript 断点调试](https://didi.github.io/dimina/docs.html?doc=js-debugging)。
