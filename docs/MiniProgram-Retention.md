# 小程序多实例与后台留存

[文档中心](./README.md) · [多小程序运行](./Multi-Mini-Program.md) · [生命周期与就绪时序](./Architecture-Lifecycle.md)

不同 `appId` 可以同时保留运行状态；同一个 `appId` 从宿主入口再次打开时优先复用仍在缓存中的实例，恢复当前页面栈。实例已被回收时走冷启动，重新执行 `App.onLaunch`、`Page.onLoad`。

## 关闭界面与销毁实例

点击原生胶囊或菜单的关闭按钮，会隐藏界面并保留 JS 运行时和页面。Web 的 `closeApp` 同样保留实例。隐藏时派发页面和应用的隐藏生命周期，恢复时派发显示生命周期；隐藏不会触发页面卸载。

宿主主动销毁、重新进入、应用更新和卸载继续使用原来的清理流程。小程序自身的 `exitMiniProgram`、`navigateBackMiniProgram` 等显式路由 API 保持现有契约。

| 平台 | 隐藏并保留 | 再次打开 | 主动销毁 |
| --- | --- | --- | --- |
| Android | `Dimina.hideMiniProgram(appId)` | `startMiniProgram(activity, miniProgram)` | `Dimina.closeMiniProgram(appId)` |
| iOS | `try await app.hideMiniProgram()` | `appWithConfig` 取得实例，设置导航控制器后 `await app.launch(...)` | `try await app.closeMiniProgram()` |
| Harmony | `await app.hideMiniProgram()` | `appWithConfig` 取得实例后 `startDimina(...)` | `await app.closeMiniProgram()` |
| Web | `container.closeApp(app)` | `container.openApp({ appId })` | `container.application.destroyRootView(app)` |

Web 基础示例列表打开小程序时不再传入 `destroy: true`。宿主仍可显式传入该选项，在打开新小程序时释放其他实例。

上述“主动销毁”属于 Dimina 的宿主接口契约，会释放页面与运行时，保留 Storage 等持久化数据。`exitMiniProgram` 在当前 Dimina 中也会销毁实例；不要将这一实现约定当作微信客户端保证立即回收进程或内存的承诺。

## 销毁所有小程序实例

原生宿主可调用 `destroyAllMiniPrograms`，关闭前台、后台保活及跨小程序来源实例，释放页面、JS 引擎、连接和订阅。不会恢复来源小程序，不卸载代码包，不清除 Storage 或文件系统等持久化数据；如需清理或隔离持久化数据，由宿主另行处理。

```kotlin
// Android，主线程；旧 Activity 的退出和引擎销毁在系统/引擎队列中完成。
Dimina.getInstance().destroyAllMiniPrograms()
```

```swift
// iOS，MainActor
try await DMPAppManager.sharedInstance().destroyAllMiniPrograms()
```

```typescript
// Harmony，UI 线程
await DMPAppManager.sharedInstance().destroyAllMiniPrograms()
```

调用前后的并发与异常处理：

- **调用时机**：调用前应暂停宿主的新启动请求，待销毁成功后再恢复。空实例池或已完成后的重复调用安全；再次打开走冷启动。
- **并发冲突处理**：iOS / Harmony 与进行中的跨小程序导航、安装或卸载事务冲突时会抛出错误，iOS 也会拒绝与正在启动或页面路由中的实例重叠；宿主应等待该操作完成后重试，不要吞掉错误并误判为全部销毁成功。Harmony 单个实例关闭失败时会继续尝试其余实例，最后汇总报告失败，便于重试剩余实例。
- **Android 清理细节**：使调用前已发出的启动 Intent 失效，取消已登记页面的初始化任务，防止旧页面晚到的销毁回调误清新实例；小程序 TabBar 随所属页面释放，共享任务/导航栈中的宿主页面保持不变。

## 再次进入的参数和生命周期

- **默认恢复参数**：从宿主重新打开缓存实例时页面栈不变，`App.onShow` 的 `path` / `query` 对应当前页面，`scene` / `referrerInfo` 使用本次进入参数。未提供场景值时按宿主入口 `1001` 处理，不复用旧的来源小程序信息；完成返回后，旧的来源关系不再用于后续后台销毁。
- **显式传入新路径与 query**：Android `startMiniProgram` 传入 `path`，或 iOS / Harmony `DMPLaunchConfig` 传入 `appEntryPath` / `query` 时，`App.onShow` 和 `getEnterOptionsSync()` 使用本次进入的路径及 query（显式路径不含 query 且未另传 query 时返回空对象，不沿用旧参数）；未提供路径时使用保留的当前页面参数。Android 会在同一 JS 运行时记住最近一次明确进入的参数供最近任务列表或系统前后台恢复复用，直到下一次明确进入替换或运行时销毁；iOS / Harmony 当前仅覆盖此次进入事件，普通系统前后台切换重新读取当前页面的 `path` / `query`。
- **热启动边界**：热启动不重新执行 `App.onLaunch`，`globalData` 继续保留，`getLaunchOptionsSync()` 仍返回该实例首次冷启动的参数（仅销毁重建后更新）；该参数更新不会重建保留的页面栈，也不会额外触发 `Page.onLoad`。
- **隐藏与显示顺序**：隐藏依次触发当前页 `Page.onHide` → `App.onHide`，恢复依次触发 `App.onShow` → 当前页 `Page.onShow`。宿主仍在系统后台时，重新挂载页面不等于实际显示，显示生命周期会延迟到宿主回到前台时再派发。

## 各平台如何保留页面

- Android：每个小程序入口使用独立的 Activity 任务栈。重新打开时将原任务移到前台，保留子页面和已加载的 Tab；普通页面导航仍在同一任务内进行。关闭界面返回调用方任务，小程序任务可出现在系统最近任务列表中。不会使用 `CLEAR_TOP` 截断原页面栈。
- iOS：导航器保留原页面控制器及其 WebView，隐藏时将它们从宿主导航栈摘除。恢复时重新挂载原控制器，销毁时释放保存的页面。
- Harmony：隐藏时只移除原生路由入口，保留页面记录、Web 节点、JS Worker 和 TabBar 状态。恢复时根据原记录重建路由壳，继续使用原 Web 节点。键盘和事件订阅跟随界面解绑，TabBar 消息按 appIndex 隔离。
- Web：继续使用容器私有的 appId 实例登记表，保留逻辑 Worker、页面 bridge 与 iframe。

Android、iOS 和 Harmony 的后台实例不能操作前台导航栈。销毁后台实例只释放自己的资源，不弹出其他小程序或宿主的页面。

## 生命周期与资源边界

- **进程内留存语义**：留存状态属于当前宿主进程，不是磁盘快照。宿主进程被系统终止、Android 后台 Activity 被回收或实例被显式销毁后，下次打开走冷启动。后台留存不申请操作系统后台执行权限，也不保证宿主切到系统后台后定时器或网络任务继续执行。
- **内存占用与 TabBar 队列上限**：每个保留实例仍占用 JS 和 WebView 内存，宿主可通过主动销毁入口释放不再需要的实例。Harmony 隐藏期间的 TabBar 更新在恢复时应用，待处理更新最多 128 条，超限会失败以避免无限积压。
- **逻辑层协作式挂起**：四端共用逻辑层挂起机制，`App.onHide` 执行后暂停 `setTimeout`、`setInterval` 和普通业务消息回调（含网络、扩展事件与 Canvas 动画回调）。`App.onShow` 时恢复，定时器继续剩余等待时间，周期定时器不补跑隐藏期间错过的次数；业务消息按接收顺序恢复并保留独立任务边界（浏览器用单个 `MessageChannel`，原生运行时用计时器调度，始终只保留一个待执行恢复任务），确保前一条消息产生的 Promise 微任务完成后再派发下一条，且已失效的定时器回调不会在快速隐藏/恢复后重复执行。
- **挂起边界与版本要求**：资源初始化、页面生命周期、销毁屏障和跨小程序导航的成功/失败/完成回调继续分发，避免隐藏后的退出或重启操作互相阻塞。挂起不抢占正在执行的 JS 或微任务，不冻结整个 Worker、WebView、原生网络或媒体任务，已到达未分发的业务消息仍占内存。原生宿主需同步更新共享 JSSDK 中的 `service.js` 才能启用挂起逻辑（仅升级原生 SDK 而沿用旧 JSSDK 时，仅原生实例回收策略生效）。

## 宿主留存策略

| 配置 | 默认值 | 含义 |
| --- | --- | --- |
| `maxBackgroundApps` | `3` | 可回收后台缓存实例的数量上限；`0` 表示界面关闭后不留存 |
| `backgroundTimeoutMs` | `300000` | 自最近一次隐藏起的超时，单位毫秒；`0` 关闭超时回收 |

配置必须是非负整数。这些默认值属于 Dimina，不是微信客户端固定数量或时长的承诺。配置更新后会重新检查已有缓存。

超限时按最近使用顺序回收：最早隐藏且此后未重新显示的实例最先释放。重复隐藏不会延长超时；显示后再次隐藏才开始新的留存周期。每个管理器只维护最近一个到期计时器，不轮询、不为每个实例创建回收计时器。宿主进程被系统挂起期间不能保证准点执行；启动入口会在复用前再次检查期限。

当前展示的实例，以及跨小程序导航中尚未解除的来源链，属于受保护的展示关系，不计入可回收缓存上限。宿主整体进入系统后台也不会立即解除该关系。因此总运行实例数可以大于 `maxBackgroundApps`，该配置不是进程总实例数的硬上限。实例脱离展示关系后才允许自动销毁，避免破坏返回页面与来源关系。

Harmony 某个实例关闭失败时保留其留存记录，并继续处理其他实例；下次配置、真实显示变化或内存压力事件可以重试，不针对失败实例反复启动立即到期的计时器。

内存压力会释放所有可回收后台实例，保留受保护的展示关系；之后再次打开被回收实例走冷启动。回收释放运行时、页面和实例资源，不清除 Storage 或用户文件，也不自动打开其他小程序。

### Android

在主线程配置；调用 `Dimina.init` 后即可设置：

```kotlin
import com.didi.dimina.core.RetentionPolicy

dimina.configureRetention(RetentionPolicy(maxBackgroundApps = 3, backgroundTimeoutMs = 300_000))
```

SDK 自动监听应用的 `onLowMemory` 及低内存级别的 `onTrimMemory`，单纯的 `TRIM_MEMORY_UI_HIDDEN` 不当作内存告警。宿主也可主动调用 `dimina.notifyMemoryPressure()`。

### iOS

在主线程配置：

```swift
DMPAppManager.sharedInstance().configureRetention(
    DMPRetentionPolicy(maxBackgroundApps: 3, backgroundTimeoutMs: 300_000)
)
```

SDK 自动监听 `UIApplication.didReceiveMemoryWarningNotification`。宿主可在主线程主动调用 `DMPAppManager.sharedInstance().notifyMemoryPressure()`。

### Harmony

```typescript
import { DMPAppManager, DMPRetentionPolicy } from '@didi-dimina/dimina'

DMPAppManager.sharedInstance().configureRetention(new DMPRetentionPolicy(3, 300000))
```

启动时 SDK 向应用上下文注册一次环境监听，在 `onMemoryLevel` 中发起回收。宿主也可主动调用 `DMPAppManager.sharedInstance().notifyMemoryPressure()`。

### Web

```typescript
const container = createContainer({
  mount,
  retention: { maxBackgroundApps: 3, backgroundTimeoutMs: 300000 },
})
container.configureRetention({ maxBackgroundApps: 1, backgroundTimeoutMs: 60000 })
container.notifyMemoryPressure()
```

配置和实例池按容器隔离。浏览器没有通用且可靠的内存告警事件，因此 Web 内存压力入口由宿主触发，不依据不可靠的堆大小估算主动淘汰。

Harmony 的 `customLaunchPageCallBack` 自定义挂载页面没有框架路由入口，由宿主负责隐藏和恢复，不适用默认路由隐藏方法。

## 验证

1. 打开小程序 A，进入二级页面并修改页面状态。
2. 点击胶囊关闭，打开小程序 B，再关闭 B。
3. 再次打开 A：应恢复原二级页面及状态，不重新执行启动和页面加载生命周期。
4. 在二级页面返回：应回到 A 的上一级；Android、Harmony 的栈底系统返回应隐藏小程序。
5. 对后台 A 调用宿主关闭接口：B 的前台界面不应变化，再次打开 A 应冷启动。
6. TabBar 场景重复上述操作，检查选中项、已加载 Tab、徽标及页面状态。
7. 从不同场景重新打开同一实例，检查进入参数更新、旧来源关系清除，以及系统前后台切换后参数不回退。

8. 把后台上限设为 1，依次关闭 A、B：A 应被回收；重新打开 A 应冷启动。
9. 缩短超时，检查到期回收、显示后取消旧期限，以及回收时其他前台小程序不受影响。
10. 主动发起内存压力，检查后台缓存释放；当前展示实例与返回来源链仍可使用。
11. 隐藏期间检查业务定时器和回调不执行，恢复后顺序正确；隐藏后的退出/重启回调与销毁屏障仍能完成。

回归入口：

- Android 的 `:dimina:testDebugUnitTest` 包含检查容量、期限与内存压力的 `BackgroundRetentionTest`。设备测试 `EntryQueryResumeTest` 覆盖宿主切换任务、恢复子页面和恢复请求抛异常时的回退。用示例应用手动验证时，分别从系统最近任务和胶囊关闭按钮返回宿主，再点同一入口，检查页面内容和滚动位置是否保留。
- iOS：`DMPRetainedMiniProgramTests` 和 `DMPNavigatorCapsuleTests`。
- Web：`retention-policy.spec.ts`、`retained-mini-program.spec.ts` 与容器 SDK 现有生命周期、并发打开测试。
- 共享逻辑层：`background-scheduler.spec.js`、`background-lifecycle.spec.js`，验证挂起、恢复、定时器剩余时间和终止性回调的顺序。
- Harmony：安装前端依赖后执行 `node --test harmony/scripts/retained-pages.test.mjs`；ArkUI 编译通过 `dimina:assembleHar` 验证，实际界面复用仍需设备验证。

### 业务执行回归

自动回归同时验证公开 API 的业务状态和管理器的资源状态：

- `App.globalData` 经 API 成功回调及 Promise 链修改后，完成回调能读取到最终状态。
- 恢复过程中同步回调重入、Promise 再次隐藏、消息积压和旧定时器迟到，保持顺序与恰好一次执行。
- Web 过期重开会冷启动，内存压力不影响其他容器或跨小程序返回链。
- Android/iOS 再次显示取消旧期限，再次隐藏创建新期限；iOS 导航事务期间暂缓回收。
- Harmony 关闭失败不会丢失留存记录、阻断其他实例回收或立即循环重试。

前端工作流会自动运行共享逻辑层、Web 容器及 Harmony 便携回归；Harmony 源码及脚本变更也会触发该工作流。Android 和 iOS 用例沿用各自的测试工作流。便携测试与模拟器测试不能替代真机压力和长时间运行验证。

### 批量销毁检查

- Android：检查登记表、可见性和留存策略，销毁后不能查到旧 Activity。
- iOS：检查前台、后台保活、共享导航栈、重复调用和导航事务冲突，确保来源页面不残留、栈顶回到宿主页面。
- Harmony：检查保活状态和批量关闭顺序，展示栈与实例记录应保持一致。

待启动 Intent、初始化取消、延迟 WebView 回调和路由动画可能同时发生，接入时应覆盖这些并发场景。持久化数据清理不属于此 API 的职责。

### Android 同 appId 的系统任务复用

在多任务模式下，从最近任务切回宿主或点击胶囊隐藏后，再次调用 `startMiniProgram` 都会优先恢复原页面栈。对于仍有存活页面的后台小程序，SDK 核对任务 ID、根组件和小程序身份后，使用 [AppTask.startActivity](https://developer.android.com/reference/android/app/ActivityManager.AppTask#startActivity(android.content.Context,%20android.content.Intent,%20android.os.Bundle)) 和 `FLAG_ACTIVITY_NEW_TASK` 调回原任务。若系统拒绝该请求并抛出异常，SDK 会尝试 `moveToFront()`。

**如何确认回到前台**　`startMiniProgram` 返回或出现 `launch-resumed` 诊断记录时，系统可能仍在切换任务。宿主可在 [Application.ActivityLifecycleCallbacks.onActivityResumed](https://developer.android.com/reference/android/app/Application.ActivityLifecycleCallbacks#onActivityResumed(android.app.Activity)) 中确认当前 Activity 是 `DiminaActivity`，且 `getMiniProgram().appId` 与目标一致。若调用时页面已在前台，系统可能不会再次触发该回调。

`DiminaActivity.isMiniProgramForeground()` 表示该小程序有可见页面，权限弹窗覆盖页面时也可能为 `true`。宿主在 `onResume` 中立即重开小程序时，原页面可能已暂停但尚未执行 `onStop`。此时 SDK 也会请求恢复原任务，等小程序恢复时先向 `App.onShow` 交付新入口，再触发当前页的 `Page.onShow`。已保留的页面不会重新触发 `onLoad`。

若当前页已处于 `RESUMED` 状态，重复打开会直接向 `App.onShow` 交付新入口，不会额外触发 `Page.onShow`。

Android 11 及以下版本切回宿主时，系统可能从 `getAppTasks()` 中移除与宿主具有相同 `taskAffinity` 的任务。多任务模式下，SDK 在这些版本上为新建的小程序根任务添加 `FLAG_ACTIVITY_NEW_DOCUMENT`，使用根 Intent 的 data URI 区分各个小程序。页面跳转和已有任务的恢复不添加此标记。

- **任务查找顺序**：多任务模式下，宿主入口按 `appId` 查找已有任务，业务 `path` / `query` 不参与实例标识。优先选择仍有效的页面 Activity（最后登记的页面正在结束时继续查找同 `appId` 的有效页面）；内存登记丢失时再查询 Android 保留的系统任务，找到后将原任务移到前台并交付本次入口参数，避免直接以 `MULTIPLE_TASK` 创建新任务。
- **身份标识设计**：任务根 Intent 的 data URI 保存 `appId` 及销毁代次标记，不含业务路径与 query。[Android 12 的 `Task.fillTaskInfo`](https://android.googlesource.com/platform/frameworks/base/+/refs/heads/android12-release/services/core/java/com/android/server/wm/Task.java) 剥离 extras 时使用 `cloneFilter()`，不能仅依赖 Parcelable extras 识别任务。只有组件属于 Dimina 且身份匹配的任务才作为查找候选，同一进程主动销毁前的任务标记失效；旧任务缺失标识且 extras 已丢失时不按名称或页面地址猜测匹配。
- **进程终止边界**：该机制保证任务复用不依赖业务 query，但系统杀死进程后 JS 运行时仍需重新初始化，不承诺保留进程内 `globalData`。关闭多任务模式时沿用原有宿主共享栈策略。
