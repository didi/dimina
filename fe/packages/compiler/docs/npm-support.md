# 小程序 npm 支持

DMCC 可以解析和编译已经生成到 `miniprogram_npm` 目录中的小程序 npm 组件。

## 功能特性

- 解析 `miniprogram_npm` 目录中的组件
- 从当前目录逐级向工程根目录查找 npm 组件
- 编译组件及其依赖，并把结果写入 DMCC 产物
- 保留相对路径和小程序绝对路径组件引用

## 使用方法

### 1. 安装 npm 包

以下示例使用 Node.js 22.22.3 或更高版本。所有命令都在小程序源码目录执行，目录中应有 `app.json` 和声明了 `appid` 的 `project.config.json`。如果还没有 `package.json`，先执行 `npm init -y`。

```sh
npm install @vant/weapp
```

### 2. 构建 npm

`npm install` 将依赖安装到 `node_modules/`。DMCC 从 `miniprogram_npm/` 读取组件，首次安装或更新依赖后，请用以下任一方式生成该目录。

- **微信开发者工具**　打开小程序项目，选择「工具 → 构建 npm」。
- **命令行**　安装构建工具，在 `package.json` 同级新建 `pack-npm.mjs`，然后运行脚本。

```sh
npm install --save-dev miniprogram-ci@2.1.31
```

```js
import path from 'node:path'
import ci from 'miniprogram-ci'

const result = await ci.packNpmManually({
  packageJsonPath: path.join(import.meta.dirname, 'package.json'),
  miniprogramNpmDistDir: import.meta.dirname,
})
console.log(result)
```

```sh
node pack-npm.mjs
```

构建后，确认 `miniprogram_npm/@vant/weapp/tag/index.json` 和 `miniprogram_npm/@vant/weapp/cell/index.json` 已生成。

### 3. 在页面中使用组件

在 `pages/index/index.json` 的 `usingComponents` 中声明组件。路径保留 `@vant/weapp` 包名，省略 `miniprogram_npm/` 前缀和文件扩展名。

```json
{
  "usingComponents": {
    "van-tag": "@vant/weapp/tag/index",
    "van-cell": "@vant/weapp/cell/index"
  }
}
```

在 `pages/index/index.wxml` 中使用对应的标签。

```xml
<view>
  <van-tag type="success">已支付</van-tag>
  <van-cell title="配送方式" value="快递" />
</view>
```

### 4. 编译项目

```sh
npx @dimina/compiler build -c . -s ./dist
```

编译成功后，打开 `dist/<appId>/main/app-config.json`。示例页面的 `modules["pages/index/index"].usingComponents` 中，`van-tag` 应指向 `/miniprogram_npm/@vant/weapp/tag/index`，`van-cell` 应指向 `/miniprogram_npm/@vant/weapp/cell/index`。

## 组件寻址规则

以 `./` 或 `../` 开头的路径相对于声明组件的文件解析，以 `/` 开头的路径相对于小程序源码根目录解析。对于 npm 组件，DMCC 从声明所在目录逐级向上查找，直到源码根目录。

例如，`pages/index/index.json` 中的 `@vant/weapp/tag/index` 会按以下顺序查找。

1. `pages/index/miniprogram_npm/@vant/weapp/tag/index`
2. `pages/miniprogram_npm/@vant/weapp/tag/index`
3. `miniprogram_npm/@vant/weapp/tag/index`

## 项目结构示例

```txt
miniprogram/
├── app.js
├── app.json
├── pages/index/
│   ├── index.js
│   ├── index.json
│   ├── index.wxml
│   └── index.wxss
├── miniprogram_npm/@vant/weapp/
│   ├── tag/
│   ├── cell/
│   └── ...
├── node_modules/
├── package.json
├── pack-npm.mjs                # 使用命令行构建 npm 时需要
└── project.config.json
```

## 支持的文件类型

编译器会处理以下类型的文件：

- `.js` - JavaScript 文件
- `.json` - 配置文件
- `.wxml` - 模板文件
- `.ddml` - 模板文件
- `.wxss` - 样式文件
- `.ddss` - 样式文件
- `.wxs` - 视图脚本
- `.ts` - TypeScript 文件
- `.less` - Less 样式文件
- `.scss` - Sass 样式文件
- `.sass` - Sass 缩进语法文件
- `package.json` - 包配置文件

## 注意事项

1. **组件标识**：npm 组件必须在其 `.json` 文件中设置 `"component": true`
2. **文件完整性**：组件至少需要配置文件和逻辑文件；逻辑文件可以是 `.js` 或 `.ts`
3. **路径规范**：遵循微信小程序的组件路径规范
4. **依赖管理**：组件的 `usingComponents` 依赖会继续进入编译流程
5. **缓存**：通过仓库编译入口运行时，未变化文件可以复用持久化编译缓存

## 错误排查

### 组件找不到
- 确认 `miniprogram_npm` 目录存在
- 检查组件的 `.json` 文件是否正确配置
- 验证组件文件是否完整

### 编译失败
- 检查组件的依赖关系是否正确
- 确认 npm 包是否为小程序兼容版本
- 查看编译器输出的错误信息

## 相关链接

- [小程序自定义组件文档](https://developers.weixin.qq.com/miniprogram/dev/framework/custom-component/)
