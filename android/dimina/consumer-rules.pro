# 保留 DiminaServiceBridge 相关类
-keep class com.didi.dimina.core.Bridge {
    *;
}

# 保留跨版本 Task Intent 恢复的 MiniProgram Parcelable 类名与成员
-keep class com.didi.dimina.bean.MiniProgram {
    *;
}