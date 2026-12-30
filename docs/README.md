# Dimina 文档中心

Dimina（星河小程序）由 DMCC 编译器、逻辑层与渲染层运行时、内置组件，以及 Android、iOS、Harmony、Web 和桌面容器组成。本目录按「快速接入 → 架构机制 → 专题能力 → 工程维护」组织，方便快速查找接入步骤、跨端边界与实现细节。

> 如果你只想先运行内置示例，可以回到[项目首页](https://didi.github.io/dimina/docs.html?doc=readme#最快上手)或直接体验在线模拟器。本中心面向准备接入 SDK、排查跨端差异或参与框架开发的开发者。

## 快速开始与五端接入

第一次接入建议按 **编译打包 → 选定平台接入 → 核对能力表** 的顺序推进：

| 场景 | 推荐文档 | 说明 |
| --- | --- | --- |
| 将已有小程序接入宿主 | [小程序接入指南](https://didi.github.io/dimina/docs.html?doc=integration) | 从源码编译、制作资源包到首次启动，也可选择[嵌入原生页面](https://didi.github.io/dimina/docs.html?doc=integration#嵌入原生页面) |
| 核对已支持的组件与 API | [能力参考](https://didi.github.io/dimina/docs.html?doc=api-reference) | 模板标签、内置组件、API 与平台差异基线 |
| 排查接入失败与外观定制 | [接入与排查](https://didi.github.io/dimina/docs.html?doc=troubleshooting) | 启动诊断、调试入口与宿主外观适配 |
| 从 Flutter 宿主启动小程序 | [Flutter 宿主接入](https://didi.github.io/dimina/docs.html?doc=flutter) | 原生全屏容器接入，附 [Flutter 示例工程](https://didi.github.io/dimina/docs.html?doc=flutter-example) |

### 五端容器与 SDK

| 平台 | 逻辑执行环境 | 视图容器 | 接入文档 |
| --- | --- | --- | --- |
| Android | QuickJS (JNI) | Android WebView | [Android SDK](https://didi.github.io/dimina/docs.html?doc=android) |
| iOS | JavaScriptCore | WKWebView | [iOS SDK](https://didi.github.io/dimina/docs.html?doc=ios) |
| Harmony | QuickJS Worker | Harmony WebView | [Harmony SDK](https://didi.github.io/dimina/docs.html?doc=harmony) |
| Web | Web Worker | Browser (`iframe`) | [Web 容器 SDK](https://didi.github.io/dimina/docs.html?doc=web-sdk) |
| 桌面（macOS / Windows / Linux） | Web Worker | 系统 WebView | [桌面客户端接入](https://didi.github.io/dimina/docs.html?doc=desktop-integration) · [独立窗口 SDK](https://didi.github.io/dimina/docs.html?doc=desktop) |

## 架构与运行机制

建议从[架构总览](https://didi.github.io/dimina/docs.html?doc=architecture)建立全局认知，再按需要深入细节文档：

| 主题 | 文档 | 覆盖内容 |
| --- | --- | --- |
| 整体链路与架构图 | [架构总览](https://didi.github.io/dimina/docs.html?doc=architecture) | 源码编译、资源包、双线程运行时与五端承载总览 |
| 内部实现细节 | [实现细节](https://didi.github.io/dimina/docs.html?doc=architecture-details) | 产物结构、通信协议、页面容器与源码入口 |
| 生命周期与就绪时序 | [生命周期](https://didi.github.io/dimina/docs.html?doc=lifecycle) | App / Page / Component 调用顺序、状态机与就绪屏障 |
| 行为契约与兼容边界 | [运行时行为参考](https://didi.github.io/dimina/docs.html?doc=runtime-behavior) | 编译、组件、存储与网络语义契约 |
| 多小程序协作 | [多小程序运行](https://didi.github.io/dimina/docs.html?doc=multi-mini-program) | 多运行时登记、前后台切换与跨小程序导航 |
| 实例保活策略 | [小程序保活机制](https://didi.github.io/dimina/docs.html?doc=miniprogram-retention) | 后台保留、协作式挂起与内存回收边界 |
| 内置包与远程更新 | [小程序包更新](https://didi.github.io/dimina/docs.html?doc=update) | 沙盒解压、远程 manifest、校验安装与 `UpdateManager` |
| 宿主包管理接口 | [宿主包管理](https://didi.github.io/dimina/docs.html?doc=host-package-management) | 宿主侧自定义包安装、版本清理与查询职责 |
| 插槽事件归属 | [Slot 事件归属](https://didi.github.io/dimina/docs.html?doc=slot-event-ownership) | 自定义组件 `<slot>` 内事件归属与传播规则 |
| 浏览器 AI 生成 | [Web AI 小程序生成](https://didi.github.io/dimina/docs.html?doc=ai-web) | 自有模型接入、浏览器本地编译与隔离沙箱预览 |

## 专题能力与宿主定制

| 主题 | 文档 | 覆盖内容 |
| --- | --- | --- |
| Canvas 绘图与导出 | [Canvas 运行架构](https://didi.github.io/dimina/docs.html?doc=canvas) | legacy / node / 小游戏入口、操作队列与内存预算 |
| 地图服务商接入 | [地图接入](https://didi.github.io/dimina/docs.html?doc=map) | provider 抽象、Key 配置、平台差异与 [iOS 高德扩展](https://didi.github.io/dimina/docs.html?doc=ios-map-amap) |
| WebSocket 长连接 | [WebSocket 能力](https://didi.github.io/dimina/docs.html?doc=websocket) | `SocketTask` API、事件补发、串行队列与平台限制 |
| 触摸与手势合成 | [触摸事件与手势](https://didi.github.io/dimina/docs.html?doc=touch) | 序列状态机、`bind`/`catch` 传播与 `label` 激活 |
| 局部嵌入 H5 | [web-view 局部嵌入](https://didi.github.io/dimina/docs.html?doc=web-view) | `embedded` 扩展属性、尺寸滚动与消息通道 |
| 原生组件承载扩展 | [原生组件承载后端](https://didi.github.io/dimina/docs.html?doc=native-component-backend) | Android 后端工厂、布局触摸与同层限制 |
| 宿主字体注入 | [宿主字体配置](https://didi.github.io/dimina/docs.html?doc=host-fonts) | 宿主预置字体注册与小程序样式引用 |
| 宿主图片协议 | [宿主图片加载](https://didi.github.io/dimina/docs.html?doc=host-images) | 宿主自定义图片 ID / 目录协议与原生同步 |
| 文件系统能力 | [FileSystemManager](https://didi.github.io/dimina/docs.html?doc=file-system) | 沙盒目录边界、同步/异步文件 API 与编码支持 |
| Wasm 与视频解码 | [WXWebAssembly](https://didi.github.io/dimina/docs.html?doc=wasm) · [VideoDecoder](https://didi.github.io/dimina/docs.html?doc=video-decoder) | libpag、Wasm 加载、包内 Brotli 读取与逐帧视频解码 |
| 微信小游戏 | [微信小游戏运行](https://didi.github.io/dimina/docs.html?doc=mini-game) | `game.js` 工程识别、编译产物与 Canvas 运行模式 |
| Harmony 断点调试 | [Harmony JS 断点调试](https://didi.github.io/dimina/docs.html?doc=js-debugging) | DMCC source map 与 QuickJS 逻辑层 attach |

## 工程、工具与发布

| 主题 | 文档 | 说明 |
| --- | --- | --- |
| 前端工程与命令 | [前端工程说明](https://didi.github.io/dimina/docs.html?doc=fe-workspace) | monorepo 分包结构、开发调试与打包脚本 |
| 编译器使用手册 | [DMCC 编译器](https://didi.github.io/dimina/docs.html?doc=compiler) | CLI 命令、[TS / 样式预处理](https://didi.github.io/dimina/docs.html?doc=compiler-ts-styles)与 [npm 依赖](https://didi.github.io/dimina/docs.html?doc=compiler-npm) |
| 桌面宿主与发布 | [桌面容器说明](https://didi.github.io/dimina/docs.html?doc=desktop-host) · [桌面原生 API](https://didi.github.io/dimina/docs.html?doc=desktop-native-apis) | 含 [Tauri 插件接入](https://didi.github.io/dimina/docs.html?doc=desktop-tauri)与 [桌面 SDK 发布](https://didi.github.io/dimina/docs.html?doc=desktop-releasing) |
| 共享资源与基准 | [共享资源说明](https://didi.github.io/dimina/docs.html?doc=shared-assets) · [性能基准测试](https://didi.github.io/dimina/docs.html?doc=benchmark) | 多端示例包同步流程与 Web 运行时基准 |
| 版本记录与贡献 | [更新日志](https://didi.github.io/dimina/docs.html?doc=changelog) · [贡献指南](https://didi.github.io/dimina/docs.html?doc=contributing) | 变更历史、PR 规范与问题反馈流程 |

## 仓库模块

```text
dimina/
├── fe/          # DMCC 编译器、service、render、组件、Web 容器与 AI 工作区
├── android/     # Android SDK、QuickJS 引擎与示例工程
├── iOS/         # iOS SDK（Swift Package）与示例工程
├── harmony/     # Harmony SDK、QuickJS Worker 与示例工程
├── desktop/     # 桌面运行时与 Electron / Tauri / Qt / .NET 调用库
├── native/      # 跨端原生桥与 Wasm 运行时模块
├── shared/      # 各原生端共享的小程序包与离线 JSSDK
├── docs/        # 架构、能力、机制文档与 SVG 架构图
└── static/      # README 与文档引用的示例截图
```

## 文档约定

- **逻辑层 / 渲染层**：「逻辑层」指运行业务逻辑与生命周期的 service runtime；「渲染层」指 Vue 驱动的 render runtime。
- **两类消息通道**：`publish` 用于逻辑层与渲染层之间经容器转发的数据与事件；`invoke` 用于调用容器或原生能力。
- **能力基线**：能力表表示仓库当前已确认的实现状态，不等同于微信小程序完整能力集合，业务代码仍应使用 `wx.canIUse()` 做运行时保护。
- **两类配置文件**：`main/app-config.json` 是 DMCC 生成的运行时配置；移动端内置包的根 `config.json` 由宿主提供，与 ZIP 放在同一目录。

## 本地验证

前端相关文档涉及的命令以 `fe/` 为工作目录：

```sh
cd fe
pnpm install
pnpm compile
pnpm test
pnpm lint
```

提交文档或能力表变更前，请确认链接与路径有效；若修改了[能力参考](https://didi.github.io/dimina/docs.html?doc=api-reference)，请同步运行兼容性基线校验：

```sh
cd fe
pnpm --filter compiler sync:compat
git diff -- packages/compiler/src/common/compatibility-reference.js
```

确认生成文件的变化与能力表一致；若未改动能力名称，生成文件应保持不变。
