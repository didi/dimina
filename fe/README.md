# 星河小程序前端框架

## 项目结构

本项目由多个包组成：

- **common**：各分包通用公共工具函数。
- **compiler**：小程序源码编译工具。
- **components**：内置小程序标准组件。
- **container-sdk**：Web 端小程序容器运行时 SDK（`createContainer`，不含 UI），宿主可嵌入接入，用法见其 [README](https://didi.github.io/dimina/docs.html?doc=web-sdk)。
- **container-ui**：Web 与桌面宿主共用的应用列表、搜索、状态提示和 Logo 处理，通过宿主回调加载、打开及导入应用。
- **generator**：开发者自有模型接入、浏览器本地编译和隔离运行，入口集成在 Web 演示的「AI 创建」工作区，见 [Web AI 小程序生成](https://didi.github.io/dimina/docs.html?doc=ai-web)。
- **container**：容器 demo，消费 container-sdk，`index.html` 为演示入口（应用列表 + 手机壳）。
- **e2e**：编译小程序并在无头 Chromium 中启动 Web 容器，供业务项目编写端到端测试。
- **jdimina**：webview sdk，为 webview 组件提供调用协议。
- **render**：渲染层，负责 UI 展示与消息处理。
- **server**：Web 端网络请求代理服务器，用于处理跨域请求。
- **service**：逻辑层（JavaScript 运行时、worker 线程、消息通道）。

## 环境要求

要求使用 Node.js 22.22.3+ 和 pnpm 12.28.0+。仓库已配置 Volta Node.js 22.22.3，并通过 `packageManager` 固定 pnpm 12.28.0。如果使用 Volta，可直接在 `fe/` 目录执行 pnpm 命令。

工作区各子包通过 `volta.extends` 继承 `fe/package.json` 中的 Node.js 版本，避免进入子包执行脚本时回退到全局默认版本。新增工作区包时也应配置该继承关系；升级 Node.js 只需修改 `fe/package.json` 中的 Volta 配置，并同步 `.nvmrc` 和 `engines.node`。

## 开始使用
 
### 安装说明

```sh
# 进入前端工作区
cd fe

# 安装依赖
pnpm install
```

### 开发说明

```sh
# 编译 ../examples/miniprogram/ 目录下的所有小程序
pnpm compile

# 忽略本地编译缓存，强制重新编译 ../examples/miniprogram/ 目录下的所有小程序
pnpm compile --force

# 构建（开发环境，不压缩）
pnpm build:dev

# 构建（生产环境，压缩）
pnpm build

# 预览生产构建
pnpm preview

# Web 开发
pnpm dev

# 原生容器调试
pnpm dev:native

# 运行测试
pnpm test

# 生成小程序包
# 注意：需要 shared/jsapp 目录存在
pnpm generate:app

# 生成 SDK 包
# 注意：需要先执行构建命令
pnpm generate:sdk
```

`pnpm dev` 先构建依赖，再统一启动代理和 Vite；按 Ctrl+C 会同时停止两个服务。
开发端口 5173 被占用时会直接报错并停止本次启动的代理，不会自动切换端口。
`pnpm test:scripts` 包含真实开发进程的退出、重启和端口冲突回归；Windows 或本机开发端口正在使用时跳过这组进程测试。

### Web 容器 SDK 发布

[`@dimina/fe-container-sdk`](https://www.npmjs.com/package/@dimina/fe-container-sdk) 随仓库的 [Release 工作流](../.github/workflows/release.yml) 发布。版本取自 Git 标签，正式版使用 npm 的 `latest`，预发布版使用 `next`。移动端内置 JSSDK 仍由 `pnpm generate:sdk` 单独生成。

在 `fe/` 目录执行以下命令可以本地验证，不会发布。最后一步会在工作区外安装打好的包，检查 TypeScript 的 Bundler、NodeNext 两种解析方式和 Vite 构建。

```sh
pnpm --filter '@dimina/fe-container-sdk...' build
pnpm --filter @dimina/fe-container-sdk typecheck
pnpm --filter @dimina/fe-container-sdk test
pnpm --filter @dimina/fe-container-sdk test:package
```

发布任务通过 [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/) 授权。GitHub 仓库填 `didi/dimina`，工作流文件填 `release.yml`，Environment 留空，允许直接执行 `npm publish`。新绑定须在两天内完成首次 OIDC 发布。无需为 Web SDK 配置长期 Token。

CI 只上传通过验证的 `.tgz`，发布后会从公共仓库下载并逐字节比对。重试时优先选 **Re-run failed jobs**，复用原包。同版本内容一致时跳过上传，内容不一致时停止发布。

### Web 端到端测试

在 `fe/` 中运行以下命令。测试用 DMCC 编译小程序源码，并在无头 Chromium 中通过 Web SDK 启动小程序。仓库的前端 CI 也运行这组测试。

```sh
pnpm --filter '@dimina/compiler' --filter '@dimina/fe-container-sdk...' build
pnpm --filter @dimina/e2e exec playwright install --only-shell chromium
pnpm --filter @dimina/e2e test
```

Linux CI 若还需要浏览器的系统依赖，在 `playwright install` 命令中加 `--with-deps`。这套测试覆盖 Web Worker、页面 iframe、渲染和路由。原生权限、系统面板和各端 WebView 行为仍需在目标平台验证。

同一 pnpm 工作区内的业务测试可将 `@dimina/e2e` 作为 `workspace:^` 开发依赖。`projectRoot` 指向含 `app.json` 和 `project.config.json` 的源码目录，后者需声明 `appid`。`currentPage()` 返回当前小程序页面的 Playwright 帧定位器。需要模拟浏览器请求时，可通过 `preparePage(page)` 在启动前注册 Playwright 路由。测试结束后，工具会释放浏览器、静态资源服务和临时目录。

```js
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { withMiniProgram } from '@dimina/e2e'

test('点击按钮更新首页计数', async () => {
  await withMiniProgram({ projectRoot: fileURLToPath(new URL('./miniapp/', import.meta.url)) }, async ({ currentPage }) => {
    await currentPage().getByText('加一', { exact: true }).click()
    await currentPage().getByText('计数 1', { exact: true }).waitFor()
  })
})
```

### 资源生成工具

#### pnpm compile

编译 `../examples/miniprogram/` 目录下的所有小程序，并将产物输出到 `packages/container/public`。

默认情况下，命令会读取 `packages/container/public/compile-cache.json`：

- 完全未变化的小程序会整个跳过。
- 只有普通源文件变化时，会根据持久化依赖图计算受影响页面，并只运行需要的 view、logic 或 style 阶段。
- 编译器、JSON 配置或文件结构发生变化时，会自动回退为整个小程序全量编译。

如需忽略本地缓存并重新编译全部示例小程序，可以执行：

```sh
pnpm compile --force
```

也支持简写参数：

```sh
pnpm compile -f
```

#### pnpm generate:app

用于生成仓库原生示例的内置包。先执行 `pnpm compile`，再用这个命令打包 `packages/container/public/` 下以 `wx` 或 `dd` 开头的应用目录。独立宿主的打包步骤见[小程序接入指南](https://didi.github.io/dimina/docs.html?doc=integration#2-制作移动端宿主内置包)。

- `shared/jsapp` 必须已存在。每个应用会生成 `shared/jsapp/<appId>/config.json` 和同目录的 `<appId>.zip`。
- 打包时会自动递增已有包的版本号。

#### pnpm generate:sdk

将构建好的 SDK 打包并复制到仓库根目录的 `shared/jssdk` 中。

注意事项：
- 运行前必须先执行构建命令 `pnpm build` 或 `pnpm build:dev`
- 会自动递增 SDK 的版本号
- 生成的资源包括 `config.json` 配置文件和 `main.zip` SDK 包

### vConsole 调试

JSSDK 直接依赖 vConsole，并随 pageFrame 静态同步打包；只有检测到 vConsole 启用标记时才会初始化。`pageFrame` 会在 render 初始化前检查 URL 参数，Web 容器会通过 pageFrame URL 参数默认启用；三端 SDK 的调试位开启后也会追加同一个 URL 参数。

各端触发条件：
- Web 容器：加载 pageFrame 时总是追加 `?vconsole=1`
- Android：`Dimina.DiminaConfig.Builder().setDebugMode(true)`
- iOS：Debug 构建，或 `DMPAppConfig.isDebugMode = true`
- Harmony：debug HAP，或 `DMPAppConfig.isDebugMode = true`

注意事项：
- vConsole 随 pageFrame 静态同步打包，只有启用标记存在时才会初始化
- Web 容器默认追加启用标记；三端 native 由各自 debug 位控制是否追加启用标记

### dmcc 编译工具

请参考[编译工具使用说明](https://didi.github.io/dimina/docs.html?doc=compiler)。
