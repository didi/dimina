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

## 使用仓库示例的打包脚本

用仓库自带的原生示例试跑时，可以按以下步骤生成共享资源：

1. 将小程序源码放入 `examples/miniprogram/<项目目录>/`。
2. 在 `fe/` 安装依赖并执行 `pnpm compile`，将示例编译到 `fe/packages/container/public/<appId>/`。
3. 执行 `pnpm generate:app`，脚本会读取其中以 `wx` 或 `dd` 开头的应用目录，生成 `shared/jsapp/<appId>/config.json` 和同目录的 `<appId>.zip`。

原生示例会同步这份共享资源，每次生成都会递增已有包的版本号。更多命令见[前端工作区说明](../fe/README.md#资源生成工具)。
