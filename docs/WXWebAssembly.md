# WXWebAssembly 与 libpag

[文档中心](./README.md) · [能力参考](./API-Reference.md) · [视频逐帧解码](./VideoDecoder.md) · [本地文件缓存](./FileSystemManager.md)

逻辑层在业务模块加载前安装全局 `WXWebAssembly`，用于运行 `libpag-miniprogram@4.5.85` 所需的 Wasm。Android、Harmony 的 QuickJS 和 iOS 的 JavaScriptCore 通过 WAMR 解释器执行真实 Wasm；不需要 JIT。必须同时更新 service SDK 和原生 SDK，更新编译器不能让旧容器获得执行能力。

iOS 使用系统 JavaScriptCore 的 `ArrayBuffer.prototype.transfer` 分离扩容前的缓冲区，需要 iOS 17.4 或更高版本，并在运行时检查该方法。此方法的系统支持见 [WebKit 17.4 发布说明](https://webkit.org/blog/15063/webkit-features-in-safari-17-4/)。缺少该能力时不安装 `WXWebAssembly`，`wx.canIUse('WXWebAssembly')` 返回 `false`；SDK 其他功能的最低系统版本不变。Web 使用浏览器自身的 WebAssembly，包内文件读取仍取决于容器文件系统能力。

## 接入 libpag

在导入库前检查能力：libpag 在模块求值时就读取 `WXWebAssembly`，不能等到 `PAGInit` 才检查。

```js
if (!wx.canIUse('WXWebAssembly')) {
  throw new Error('当前容器不支持 PAG Wasm')
}
const { PAGInit } = require('libpag-miniprogram')
const PAG = await PAGInit({ locateFile: file => `/utils/${file}` })
const fs = wx.getFileSystemManager()
const { data } = await fs.readFile({ filePath: '/assets/animation.pag' })
const pagFile = await PAG.PAGFile.load(data)
// 创建播放器时还需要可用的 WebGL Canvas；使用完后调用 pagFile.destroy()。
```

包内资源与路径规则：

- **编译产物保留**：将同一版本库中的 `libpag.wasm.br` 放入小程序包 `utils/` 目录，编译器会保留 `.wasm`、`.wasm.br`、`.pag` 和 `.mp4` 的相对路径与二进制内容（含主包、分包和 `miniprogram_npm`），不依赖静态字符串分析。
- **加载路径与解压**：`locateFile` 返回相对于小程序包的路径（支持前导 `/`），不要传宿主文件系统绝对路径；也支持未压缩 `.wasm` 和当前小程序 `difile://` 沙箱文件。`.br` 通过 `readCompressedFile({ compressionAlgorithm: 'br' })` 解压，其余走无编码 `readFile`；HTTP(S) 地址不能直接传入 Wasm API，须先下载到沙箱再加载。

## 已实现的执行契约

| 能力 | 行为 |
| --- | --- |
| `compile(source)` | 接受本地路径、ArrayBuffer 或带偏移的 TypedArray / DataView，返回 Module 的 Promise |
| `instantiate(source, imports)` | 字节或路径返回 `{ module, instance }`；Module 返回 Instance，均为 Promise |
| `validate(bytes)` | 校验二进制是否可由当前引擎执行 |
| `new Module(bytes)`、`Module.imports/exports` | 同步编译及 imports / exports 元数据 |
| `new Instance(module, imports)` | 实例独立链接同步 JavaScript 函数 imports，暴露 `instance.exports` |
| 导出函数 | 支持 i32、i64 / BigInt、f32、f64、多返回值、同步回调、原始 JS 异常与 Wasm trap |
| 导出 Memory | `buffer` 直接共享线性内存；`grow` 保留内容、分离旧 ArrayBuffer，并提供新的 buffer |
| 导出 Table | `length`、`get(index)`；函数身份稳定，可直接调用；空槽返回 `null` |
| 导出 Global | `value`、`valueOf()`，按模块声明限制可写性 |
| 错误类型 | `CompileError`、`LinkError`、`RuntimeError`；越界和扩容失败按相应 API 抛错 |

Wasm 内部的 `memory.grow` 同样会分离旧 buffer，包含增长后立即调用 JavaScript import 的情况。增长后应重新获取 `memory.buffer`；libpag 的 Emscripten 层会更新 HEAP 视图。失败的增长保留原 buffer。并发读取同一路径只共享正在进行的编译，实例及其 imports、内存独立；后续加载会重新读取文件。

`memory.buffer` 的内存由 Wasm 实例持有，调用 `transfer()` 或 `transferToFixedLength()` 会抛出 `TypeError`。需要独立副本时使用 `slice()`；普通 ArrayBuffer 的转移行为不受影响。将 buffer 传给 `validate` 或编译接口不会使原 buffer 失效。

每个小程序的 JSContext / QuickJS context 独立保存 Wasm 模块和实例。销毁或重启时在所属逻辑线程分离缓冲区、释放回调和执行引擎资源。模块、实例在当前小程序存活期间保留；业务应复用初始化后的 PAG，并及时销毁 PAG 文件、播放器等对象，避免重复初始化积累线性内存。

## 支持边界

原生实现覆盖 libpag 4.5.85 使用的函数 imports、模块内定义的 Memory / Table 和导出调用。它不是整个 WebAssembly JavaScript 标准的实现：不支持宿主创建的 `new Memory` / `new Table` / `new Global`、非函数 imports、Table 的 `set` / `grow`、流式编译、共享内存、线程、SIMD、WASI 或多内存。上述构造器会明确拒绝；导出的 Memory / Table / Global 对象可按上表使用。库升级后需重新核对二进制和 JS 包装层。

完整动画依赖逻辑层可用的 WebGL Canvas，含视频序列的 PAG 还依赖 `wx.createVideoDecoder`。Web 需要 OffscreenCanvas / Worker WebGL，视频另需安全上下文、WebCodecs 及相应编码支持。Wasm 初始化成功或 `PAGView.flush()` 返回成功，不能单独保证最终画面、持续播放性能或物理上屏帧率。

接入时须同时更新原生 SDK、Service 和 Render 产物。原生 Wasm 的开发检查入口见 [原生 Wasm 测试说明](../native/wasm/README.md)。

## 资源与生命周期

- **Harmony 混淆保留**：发布包开启混淆时，SDK 的 `consumer-rules.txt` 保留动态 API 方法、Worker 消息字段、WebView 代理、Node-API 导出名及资源加载 `bridgeId` / `pagePath`。新增跨字符串调用或序列化边界接口时，需同步更新保留规则与 `harmony/scripts/bridge-obfuscation.test.mjs`。
- **Harmony 定时器释放**：原生定时器在一次性回调执行时移除登记并释放捕获的 JS 引用，取消或销毁后由 libuv 关闭回调释放原生内存；取帧轮询应及时清理已结束的定时器以防回调累积。
- **示例 libpag 补丁**：随包 libpag 4.5.85 补丁在销毁时先停止取帧轮询再设 `isDestroyed`，EOF 保留未消费尾帧及索引；容器支持异步缓冲区分配且重复播放时，同一解码器提前预取下一轮首帧（每个读取器最多额外保留 1 帧、8 MiB，超预算取消预取走正常 seek；暂停后手动 seek、销毁与迟到回调不沿用旧预取）。重建 npm 产物或升级库时需保留补丁或确认上游行为，并运行 `harmony/scripts/libpag-video-reader.test.mjs` 与 `harmony/scripts/libpag-buffer-pipeline.test.mjs`（属示例依赖补丁，非原生 SDK 公开 API）。

## Canvas 传输

- **同步查询与通道握手**：原生 Canvas 桥接在逻辑线程同步返回 WebGL 查询、资源创建和像素读取结果；Harmony Worker 与 UI 线程通过异步回包保持活跃并在超时或页面关闭时明确报错。Harmony 原生二进制通道仅在 Render 声明协议能力并握手成功后启用，同步查询、异步发布和脚本共用 FIFO；原生提交开始后出错即取消请求，不回退重放 GPU 操作。
- **Android / iOS 二进制传输与编码**：需要 JSSDK 资源 73 及配套原生 SDK，编码器位于共用 `native/canvas`，仅在 Render 声明编码能力且节省至少 25% 时启用 `rle32-v1`（不可压缩数据保留原字节）。Android 走经握手的 WebMessage ArrayBuffer 端口（按 [WebMessageCompat 能力检查要求](https://developer.android.com/reference/androidx/webkit/WebMessageCompat) 探测支持），iOS 走页面独占一次性本地二进制资源（因公开 [WKWebView 异步脚本参数](https://developer.apple.com/documentation/webkit/wkwebview/callasyncjavascript(_:arguments:in:in:completionhandler:)) 不接受 `Data`）。
- **背压预算与超时（JSSDK 74）**：脚本、异步纹理上传与后续查询保持 FIFO；异步上传窗口达 32 项或 8 MiB 时 Service 等待执行确认再提交（总预算 256 项 / 64 MiB）。页面关闭或复用会释放待处理数据并过滤旧代次，旧 Render、缺系统能力或握手失败时回退原通道（Android 额外要求 Render 声明确认回包能力）。iOS 本地资源接收器仅对同步查询检查提交截止时间，已接收异步发布在出队时开始计时单次执行超时（需 JSSDK 74 及配套原生 SDK）。JNI 保留未提供字段的缺省语义及数组空值 / 显式 `null`。

## 纹理解码与像素所有权

- **浏览器 Wasm 解码内核**：Render 对大块 RGBA 的 RLE 恒定尾部上传合并 Base64 与 RLE 解码，复用固定 8 MiB Wasm 工作区（Base64 主体按 16 字符 SIMD 校验解码，末组严检填充；RLE 完整解析后按需展开，调用后清空工作区；缺 SIMD / `TextEncoder` / Wasm 权限时回退 JS 解码器，不改变 `WXWebAssembly` 原生范围）。C 源码与构建脚本位于 `fe/packages/common/src/core/canvas-decode-kernel.c` 和 `fe/packages/common/scripts/build-canvas-decode.mjs`（修改后需用带 `wasm32` 后端的 LLVM clang 与 `wasm-ld` 重新生成，普通 Vite 构建不需要）。
- **零拷贝上传与像素所有权**：同步纹理上传校验完整 RLE 数据后直接消费临时解码视图，WebGL 调用结束或异常时立即恢复像素存储状态并清空工作区；需保留数据的接口仍返回独立副本。仅当展开前缀与省略尾部 alpha 均为 255 时才临时关闭 `UNPACK_PREMULTIPLY_ALPHA_WEBGL` 并在 `finally` 恢复。原生视频帧仅在 QuickJS 返回独立持有 `ArrayBuffer` 时附带 `dataOwned: true` 以省去防御性复制；解码模式 1 生成的可选 RLE 候选包（最多弱引用登记 32 项）随独立 RGBA 缓冲区释放并计入 QuickJS 内存预算，复用前逐字节核对原始像素。
- **Harmony NV12 与 EOS 排空**：Harmony NV12 转换复用约 8 KiB 双精度只读表（保留 FMA 顺序与标量路径），ARM64 中性色度像素（U/V=128）使用额外 2 KiB 亮度表，详见[视频逐帧解码](./VideoDecoder.md)。输入 EOS 仅表示压缩数据送完，输出未结束时前向 seek 继续排空同一解码器，仅输出 EOS 完成后仍缺目标帧时才恢复异步 seek；未达目标即结束返回 EOF 不补帧。

## 缓冲区与帧调度

- **私有异步 WebGL 缓冲区**：Service 与 Render 协商启用，预分配等待真实 GL 创建结果（公共 `createBuffer()` 仍同步返回）；最多为 16 个活动请求准备当前对象并另留 2 个未来空缓冲区（不提前生成视频帧），取消或上下文变化时释放未用对象。全局播放器所有者仅在串行 Wasm 队列内设清，异步准备显式传递所有者避免串扰。
- **代理回收与 QuickJS 内存预算**：异步分配完成后解除闭包捕获；Render 确认缓冲区已删且不再被 WebGL1 绑定 / VAO 引用后经反馈附带释放确认（每次最多 128 条），Service 将代理移入弱引用索引增量清理（非当前 VAO 持有的缓冲区继续强引用）。原生取帧先接管像素缓冲区再创建结果对象，QuickJS 在自动回收预算中计入待接管容量（失败恢复原预算，为硬上限预留一半空间，显式 GC 阈值优先）。
- **RAF 帧流与 Harmony 硬件 VSync**：原生 Canvas 在 Render 声明 `animationFrameStream: 1` 后提供私有 RAF 订阅（最多 4 个未确认回调，超限等待确认不补发旧帧，隐藏/暂停/销毁时取消并通过新请求标识过滤迟到回调）。Harmony 由 `OH_NativeVSync` 驱动含视频 PAG 的私有硬件帧订阅（公开 `requestAnimationFrame()` 仍走浏览器时钟），最多 4 个未确认回调，受代次与所有者存活保护，不可用时回退浏览器路径。

## 性能边界

播放器连续读取常用 WebGL 状态时，Service 将查询合并为一次实际 Render 读回；修改状态、调用扩展、调整画布尺寸或进入下一轮任务后，旧结果失效。Wasm 仍由解释器执行，播放性能取决于素材复杂度、视频编码、纹理传输、系统调度和页面合成。

持续播放时可读取 `PAGView.getDebugData()` 的 `FPS` 与 `flushTime`，首秒和首次资源加载期间的数据不代表稳定播放性能。`PAG.flush` 完成帧率反映运行时执行，不能直接作为物理上屏帧率，也不构成对任意素材持续帧率的保证。

## Web Canvas 与视频

Web 的 `<canvas type="webgl">` 节点通过 OffscreenCanvas 将绘制权交给逻辑 Worker，WebGL 查询、资源创建和像素读取由浏览器同步执行。通过 `createSelectorQuery().fields({ node: true })` 获取节点；传递在 selector 回调之前完成，同一节点重复查询返回同一对象。页面卸载释放 Worker 的 Canvas 和视频解码资源。`wx.createOffscreenCanvas` 在支持该能力的 Web Worker 中也使用浏览器画布。

含视频的 PAG 使用 WebCodecs 解码 MP4；需要 HTTPS 或 localhost 安全上下文，以及浏览器支持对应编码。`wx.canIUse('createVideoDecoder')` 检查接口是否存在，具体视频的编码支持在 `start()` 时检查。libpag 同步写出的 MP4 保存在当前 Worker 的运行时文件空间，随后异步读取和解码；这些文件随小程序关闭消失，不会持久化到 OPFS。详见[文件系统的 Web 范围](./FileSystemManager.md#web-运行时文件)。
