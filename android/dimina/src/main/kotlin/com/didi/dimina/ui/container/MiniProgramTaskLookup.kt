package com.didi.dimina.ui.container

import android.app.ActivityManager
import android.os.Build

/** Unlike id, persistentId also identifies tasks with no running Activity on Android 8 and 9. */
@Suppress("DEPRECATION")
internal val ActivityManager.RecentTaskInfo.taskIdCompat: Int
    get() = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) taskId else persistentId

/** The OS task survives Activity reclamation; entry path/query never identify an app. */
internal object MiniProgramTaskLookup {
    fun <T> find(
        tasks: List<T>, activityTaskId: Int?, appId: String,
        taskId: (T) -> Int, rootAppId: (T) -> String?,
    ): T? = tasks.firstOrNull { activityTaskId != null && taskId(it) == activityTaskId }
        ?: tasks.firstOrNull { rootAppId(it) == appId }
}
