# Dimina 文档中心

Dimina（星河小程序）由 DMCC 编译器、逻辑层与渲染层运行时、内置组件，以及 Android、iOS、Harmony、Web 和桌面容器组成。本目录用于解释这些模块如何协作，并提供能力边界、生命周期和小程序包更新等专题说明。

> 如果你只想运行示例，请先回到[项目首页](https://didi.github.io/dimina/docs.html?doc=readme#最快上手)。这里更适合准备接入 SDK、排查跨端差异或参与框架开发的读者。

## 按目标开始

| 你的目标 | 建议先读 | 接下来 |
| --- | --- | --- |
| 将已有小程序接入自己的宿主 | [小程序接入指南](https://didi.github.io/dimina/docs.html?doc=integration) | 编译源码、制作资源包并首次启动 |
| 了解 Dimina 如何工作 | [架构总览](https://didi.github.io/dimina/docs.html?doc=architecture) | [实现细节](https://didi.github.io/dimina/docs.html?doc=architecture-details) |
| 在 Electron / Tauri / Qt / .NET 中打开小程序 | [桌面客户端接入](https://didi.github.io/dimina/docs.html?doc=desktop-integration) | [独立窗口 SDK](https://didi.github.io/dimina/docs.html?doc=desktop) |
| 构建桌面端小程序宿主 | [桌面容器](https://didi.github.io/dimina/docs.html?doc=desktop-host) | 构建、运行与宿主能力 |
| 在 Web 用自有模型生成小程序 | [Web AI 小程序生成](https://didi.github.io/dimina/docs.html?doc=ai-web) | 本地编译、隔离预览与模型协议 |
| 判断某项能力是否可用 | [能力参考](https://didi.github.io/dimina/docs.html?doc=api-reference) | 对应平台的 SDK 接入文档 |
| 排查接入失败、调试多端问题或贴合宿主外观 | [小程序接入与排查](https://didi.github.io/dimina/docs.html?doc=troubleshooting) | 对应平台的调试入口 |
| 查看框架行为与适用范围 | [运行时行为参考](https://didi.github.io/dimina/docs.html?doc=runtime-behavior) | 编译、组件、存储与网络契约 |
| 从 Flutter 宿主启动小程序 | [Flutter 宿主接入](https://didi.github.io/dimina/docs.html?doc=flutter) | [Android/iOS/Harmony 示例工程](https://didi.github.io/dimina/docs.html?doc=flutter-example) |
| 排查页面或组件初始化时序 | [生命周期](https://didi.github.io/dimina/docs.html?doc=lifecycle) | `service` / `render` 运行时源码与测试 |
| 接入多小程序切换与后台保留 | [多小程序运行](https://didi.github.io/dimina/docs.html?doc=multi-mini-program) | 跨小程序导航 API 与各端 AppManager |
| 编译和运行微信小游戏 | [微信小游戏运行](https://didi.github.io/dimina/docs.html?doc=mini-game) | `game.js`、Canvas 与三端运行类型透传 |
| 在 Harmony 调试逻辑层 JavaScript | [Harmony JavaScript 断点调试](https://didi.github.io/dimina/docs.html?doc=js-debugging) | DMCC source map 与 QuickJS attach |
| 排查 Canvas 节点、绘制顺序、内存限制或导出生命周期 | [Canvas 运行架构](https://didi.github.io/dimina/docs.html?doc=canvas) | compiler、service / render 与三端 native 导出实现 |
| 接入 libpag、加载 Wasm 或逐帧解码视频 | [WXWebAssembly](https://didi.github.io/dimina/docs.html?doc=wasm) | [视频解码](https://didi.github.io/dimina/docs.html?doc=video-decoder)、包内 Brotli 读取与逻辑层 WebGL Canvas |
| 接入内置包或远程更新 | [小程序包更新](https://didi.github.io/dimina/docs.html?doc=update) | 对应平台的 Bundle Loader 实现 |
| 接入地图、选择地图服务商及配置 Key | [地图接入](https://didi.github.io/dimina/docs.html?doc=map) | provider 接口、平台差异与最小示例 |
| 扩展 Android 原生组件的承载方式 | [原生组件承载后端](https://didi.github.io/dimina/docs.html?doc=native-component-backend) | 后端工厂、布局/触摸、生命周期与同层限制 |
| 在页面内嵌入 H5 卡片、表单或图表 | [web-view 局部嵌入（Dimina 扩展）](https://didi.github.io/dimina/docs.html?doc=web-view) | embedded 扩展属性、CSS 尺寸、滚动与消息通道 |
| 查看 WebSocket API、事件与平台限制 | [WebSocket 能力](https://didi.github.io/dimina/docs.html?doc=websocket) | 对应平台的 Manager 与校验源码 |
| 排查点击、长按或 `label` 激活的行为 | [触摸事件与手势](https://didi.github.io/dimina/docs.html?doc=touch) | `components` 的手势与组件源码 |
| 参与前端框架开发 | [前端工程说明](https://didi.github.io/dimina/docs.html?doc=fe-workspace) | [贡献指南](https://didi.github.io/dimina/docs.html?doc=contributing) |

## 核心阅读路径

1. [架构总览](https://didi.github.io/dimina/docs.html?doc=architecture)：从源码、编译产物到各端容器的运行链路。
2. [实现细节](https://didi.github.io/dimina/docs.html?doc=architecture-details)：编译器产物结构、双线程模型、通信通道与页面容器。
3. [生命周期](https://didi.github.io/dimina/docs.html?doc=lifecycle)：App、页面和组件的关键调用时机与约束。
4. [能力参考](https://didi.github.io/dimina/docs.html?doc=api-reference)：模板标签、内置组件、API 和扩展 Bridge 的支持状态。
5. [多小程序运行](https://didi.github.io/dimina/docs.html?doc=multi-mini-program)：多运行时登记、前后台切换、返回协议与保留边界。
6. [微信小游戏运行](https://didi.github.io/dimina/docs.html?doc=mini-game)：小游戏工程识别、编译产物、Canvas 入口和当前边界。
7. [Canvas 运行架构](https://didi.github.io/dimina/docs.html?doc=canvas)：legacy / node / 小游戏入口、DOM 归属、操作队列、内存预算与导出生命周期。
8. [小程序包更新](https://didi.github.io/dimina/docs.html?doc=update)：内置包、远程 manifest、校验、安装与 `wx.getUpdateManager()`。
9. [WebSocket 能力](https://didi.github.io/dimina/docs.html?doc=websocket)：公开 API、`SocketTask` 方法、事件数据、连接规则与平台限制。
10. [触摸事件与手势](https://didi.github.io/dimina/docs.html?doc=touch)：手势事件的合成规则、传播与 `catch`、`label` 激活和容器事件归属。
11. [Harmony JavaScript 断点调试](https://didi.github.io/dimina/docs.html?doc=js-debugging)：QuickJS attach、虚拟脚本路径与 source map 配置。

## 平台接入

| 平台 | 逻辑执行环境 | 视图容器 | 接入文档 |
| --- | --- | --- | --- |
| Android | QuickJS | Android WebView | [Android SDK](https://didi.github.io/dimina/docs.html?doc=android) |
| iOS | JavaScriptCore | WKWebView | [iOS SDK](https://didi.github.io/dimina/docs.html?doc=ios) |
| Harmony | QuickJS | Harmony WebView | [Harmony SDK](https://didi.github.io/dimina/docs.html?doc=harmony) |
| Web | Web Worker | Browser | [前端框架与容器](https://didi.github.io/dimina/docs.html?doc=fe-workspace) |
| 桌面（macOS / Windows / Linux） | Web Worker | 系统 WebView | [独立窗口 SDK](https://didi.github.io/dimina/docs.html?doc=desktop) |

Flutter 应用通过原生全屏容器接入三端 SDK，参见 [Flutter 宿主接入](https://didi.github.io/dimina/docs.html?doc=flutter)。

## 仓库模块

```text
dimina/
├── fe/          # DMCC、service、render、组件和 Web 容器
├── android/     # Android SDK、QuickJS 引擎与示例
├── iOS/         # iOS SDK 与示例
├── harmony/     # Harmony SDK 与示例
├── desktop/     # 桌面运行时与 Electron / Tauri / Qt / .NET 调用库
├── shared/      # 各原生端共享的小程序包与 JS SDK
├── docs/        # 架构、能力和机制文档
└── static/      # README 与文档引用的图片
```

## 文档约定

- 文档中的“逻辑层”指运行小程序业务逻辑与生命周期的 service runtime；“渲染层”指 Vue 驱动的 render runtime。
- `publish` 用于逻辑层和渲染层之间经容器转发的消息；`invoke` 用于逻辑层或渲染层调用容器能力。
- 能力表表示仓库当前确认的实现状态，不等同于微信小程序完整能力集合；业务代码仍应使用 `wx.canIUse()` 做运行时保护。
- `main/app-config.json` 是 DMCC 生成的运行时配置。移动端内置包的 `config.json` 由宿主提供，与 ZIP 放在同一目录。

## 本地验证

前端文档涉及的命令以 `fe/` 为工作目录：

```sh
cd fe
pnpm install
pnpm compile
pnpm test
pnpm lint
```

提交文档变更前，请至少确认相对链接有效、示例路径与当前仓库一致，并在修改能力表后运行：

```sh
cd fe
pnpm --filter compiler sync:compat
git diff -- packages/compiler/src/common/compatibility-reference.js
```

确认生成文件的变化与能力表一致；如果能力名称没有变化，生成文件应保持不变。该检查用于核对编译器兼容性提示和[能力参考](https://didi.github.io/dimina/docs.html?doc=api-reference)是否同步。
