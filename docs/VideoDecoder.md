# 视频逐帧解码

[文档中心](./README.md) · [能力参考](./API-Reference.md) · [本地文件缓存](./FileSystemManager.md) · [WXWebAssembly](./WXWebAssembly.md)

`wx.createVideoDecoder()` 在 Android、iOS、Harmony 的原生容器中提供逐帧视频解码。需要同时更新 service SDK 和原生 SDK；现有发布包不会因为更新编译器而获得该能力。Web 使用浏览器的 WebCodecs，使用前通过 `wx.canIUse('createVideoDecoder')` 检查。

创建对象时不开始解码；`start`、`seek`、`stop`、`remove` 返回 Promise；`getFrameData` 同步返回下一帧或 `null`。内部使用 Android MediaExtractor / MediaCodec、iOS AVAssetReader、Harmony AVSource / AVDemuxer / AVCodec；Web 使用 MP4Box 解析 MP4 和 WebCodecs 解码。

```js
if (!wx.canIUse('createVideoDecoder')) throw new Error('当前容器不支持视频解码')
const decoder = wx.createVideoDecoder()
decoder.on('ended', () => console.log('全部帧已取出'))
await decoder.start({ source: '/assets/video.mp4', mode: 1 })

// 在播放器自己的渲染循环中调用；null 表示当前没有可用帧。
function nextFrame() {
  const frame = decoder.getFrameData()
  if (frame) {
    const rgba = new Uint8Array(frame.data)
    // 使用 frame.width、frame.height 上传 WebGL 纹理或绘制 Canvas。
  }
}
await decoder.seek(500) // 毫秒；清空旧帧，从目标时间开始输出。
// 离开页面或不再使用时释放资源。
await decoder.remove()
```

`source` 支持小程序包内路径、当前小程序的 `difile://` 用户或临时文件以及 HTTP(S) 视频源。Android、iOS 远程文件先下载到当前小程序临时目录；iOS 在停止、重新开始、移除或加载失败时删除本次下载文件。Harmony 使用系统媒体源加载能力。网络失败、无视频轨、系统不支持的编码或资源限制会拒绝控制操作，运行中解码失败由 `getFrameData()` 抛出。

`mode: 1` 是默认值，尽快解码；`mode: 0` 按帧的 PTS 控制输出速度，计时从取出第一帧开始。`getFrameData()` 返回紧密排列的 RGBA `ArrayBuffer`、实际帧宽高和微秒 `pts` / `pkPts`。只有系统提供 DTS 时才返回 `dts` / `pkDts`，不能依赖这些可选字段。控制操作执行期间返回 `null`。每次返回的像素缓冲区独立于后续帧。各系统对视频旋转、色彩空间、网络源和编码格式的处理需要在目标设备验证；此接口不输出音轨。

Harmony 在创建解码器前检查视频尺寸和 NV12 输出能力，优先使用系统推荐及硬件解码器；不适用时选择支持该素材的软件解码器。例如，硬件解码器的最小尺寸可能大于视频尺寸。没有可用解码器时，`start()` 明确报告编码、尺寸及输出格式的支持限制。

Harmony 的新版原生 SDK 直接在所属逻辑线程创建帧的 `ArrayBuffer`，避免逐帧经过 Worker、JSON 和 Base64 转换；解码器控制仍异步执行，取帧不等待系统解码。需要同步更新 Service 与原生 SDK 才能使用此路径；旧容器继续使用兼容的取帧通道。

Android、iOS 的新版原生 SDK 也以二进制交付视频帧：Android 将独立的 RGBA `ByteArray` 通过原生值桥接转为 `ArrayBuffer`，iOS 将 RGBA `Data` 在所属 JS 线程转为 `ArrayBuffer`。两端均省去像素的 Base64 编解码，Android 同时省去帧结果的 JSON 字符串序列化。需配套支持二进制帧的 Service；旧原生容器的 Base64 返回格式仍由 Service 兼容。

Android 的 YUV 转换在 C++ 中同步读取解码器的直接缓冲区，复用平面步幅和相邻像素的色度计算，保留裁切、BT.601 / BT.709、全范围 / 有限范围的原有字节结果。JNI 校验 position、limit、步幅和最后一个采样位置，输出独立的 RGBA 字节；非直接缓冲区保留 Kotlin 路径。iOS 使用 Accelerate 交换 BGRA 通道，正确处理源行填充并保留 alpha。解码器仍最多预取两帧，已返回的缓冲区在后续取帧、seek、stop 和 remove 后保持独立有效。

事件、配额与生命周期控制：

- **事件与预取上限**：支持 `on` / `off` 多监听及 `start`、`stop`、`seek`、`ended` 事件（暂不发送 `bufferchange`）。`ended` 在最后一帧取出后的下一次取帧触发一次，`seek` 或重新 `start` 后可再次触发。原生解码器内部最多预取 2 帧；Web 在 2 帧就绪后暂停提交输入，浏览器解码重排和异步像素复制合计最多保留 8 个输出帧。
- **资源配额与销毁**：每个小程序最多保留 4 个解码器；单帧不超过 `2,097,152` 像素，单边不超过 `4096`，超限直接报错而不隐式缩放。`remove()` 立即使对象失效且未完成的控制操作不能恢复；小程序销毁/重启及 Web 页面卸载会自动释放资源。
- **取消语义**：`stop()` 可取消尚未完成的 `start()`（被取消的 Promise 拒绝，旧控制回复不会恢复播放状态），停止完成后可重新 `start()`；iOS 的 `stop()` / `remove()` 同步取消进行中的远程下载。

## 性能与兼容性

取帧吞吐包含系统解码、RGBA 转换和向 JavaScript 交付缓冲区的开销。完整动画还包含纹理传输、WebGL 执行和页面合成，需结合业务素材、构建配置及宿主环境评估。

Android 原生像素转换使用双精度运算并禁止浮点乘加收缩，以保留像素截断和舍入规则；原生端不保留解码器缓冲区地址。直接缓冲区、行步幅、裁切、色彩范围和输出所有权的实现说明及检查入口位于 `native/media/tests`。

## Web 支持范围

Web 要求 HTTPS 或 localhost 安全上下文，浏览器提供 `VideoDecoder`、`EncodedVideoChunk` 和 `OffscreenCanvas`。`canIUse` 检查这些接口，不能保证任意编码都可解码；`start` 会调用浏览器的编码能力检查，失败时拒绝 Promise。MP4 中的具体编码、浏览器与显卡组合决定实际可用范围。

支持 MP4 包内路径、异步文件系统可读的沙箱文件和 HTTP(S) 地址，远程地址遵守浏览器 CORS。单个源文件最多 128 MiB；超限报错。MP4 保留解码顺序、PTS 和前置编辑时间偏移，按 WebCodecs 的呈现顺序输出帧，并串行复制 RGBA 以保留顺序。一个编码样本不保证产生一个输出帧。seek 从前一个关键帧解码并丢弃目标时间之前的帧。多段或变速的 MP4 编辑列表明确拒绝。`stop` / `remove` 取消远程读取和待处理控制，关闭旧解码器并丢弃过期输出。

libpag 写出的 MP4 使用 Worker 运行时文件，关闭小程序后消失。Web 不提供音轨或 `bufferchange`，文件持久化和同步读取范围见[文件系统说明](./FileSystemManager.md#web-运行时文件)。

## libpag 能力边界

不依赖 Wasm、使用视频序列的 [libpag lite 微信版本](https://github.com/Tencent/libpag/blob/main/web/lite/wechat/README.md) 可用此接口接入；其上游限制为单个 BMP 视频序列，仍需用实际 PAG 文件在三端验收。

完整 `libpag-miniprogram@4.5.85` 所需的逻辑层 `WXWebAssembly` 已接入真实 Wasm 引擎，支持业务模块导入前初始化、JS imports、Memory / Table 和包内 `.wasm.br` 加载。平台要求、接入示例和执行范围见 [WXWebAssembly 说明](./WXWebAssembly.md)。Render WebView 的 WebAssembly 与逻辑层执行能力分别检测。

完整播放器还需要可用的逻辑层 WebGL Canvas。含视频序列的 PAG 需同时具备视频解码、纹理上传和动画调度能力；Wasm 初始化或数据解析成功不能单独保证最终画面与播放性能。
