package com.example

import android.app.Application
import com.example.core.logging.LocalCrashHandler
import com.example.core.logging.LogLevel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

class ApkInspectorApplication : Application() {
    lateinit var container: AppContainer
        private set

    private val appScope = CoroutineScope(SupervisorJob())

    override fun onCreate() {
        super.onCreate()
        container = DefaultAppContainer(applicationContext)
        LocalCrashHandler.install(container.logger)
        container.logger.log(
            level = LogLevel.INFO,
            tag = "AppLifecycle",
            message = "APK Inspector Studio initialized (v${BuildConfig.VERSION_NAME}, offline-first).",
        )
        appScope.launch(container.dispatchers.io) {
            container.projectRepository.recordActivity(
                actionTitle = "Workstation Started",
                detail = "Initialized offline workspace shell (v${BuildConfig.VERSION_NAME}).",
            )
        }
    }
}
