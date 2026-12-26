package com.aistudio.apkinspector.vkmqtr.services

import android.content.ComponentName
import android.content.ServiceConnection
import android.os.IBinder
import rikka.shizuku.Shizuku
import java.util.ArrayDeque
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Bounded, in-memory ring-buffer implementation of `ReaShizukuLogReader` plus
 * clean Shizuku UserService binder lifecycle management (bind, death recipient, unbind).
 *
 * Security invariants:
 * - Zero shell execution, zero process spawning, zero READ_LOGS permission.
 * - Filters strictly by package tag/UID match in memory after bounded intake.
 * - Always clears reader registration on binder death, disconnect, or explicit unbind.
 */
class ReaBoundedMemoryLogReader(
    private val maxCapacity: Int = ReaShizukuOperationRegistry.MAX_LOGCAT_LINES,
) : ReaShizukuLogReader {
    private val lock = Any()
    private val entries = ArrayDeque<ScopedLogEntry>()

    private data class ScopedLogEntry(
        val packageName: String,
        val targetUid: Int?,
        val line: RawLogcatLine,
    )

    fun record(packageName: String, targetUid: Int?, line: RawLogcatLine) {
        if (!ReaShizukuOperationRegistry.isValidPackageName(packageName)) return
        val safeCap = maxCapacity.coerceIn(1, ReaShizukuOperationRegistry.MAX_LOGCAT_LINES)
        synchronized(lock) {
            if (entries.size >= safeCap) {
                entries.removeFirst()
            }
            entries.addLast(ScopedLogEntry(packageName.trim(), targetUid, line))
        }
    }

    fun clearAll() {
        synchronized(lock) {
            entries.clear()
        }
    }

    override fun readPackageLogs(
        packageName: String,
        targetUid: Int?,
        maxLines: Int,
        minLevel: String?,
    ): List<RawLogcatLine> {
        val cleanPkg = packageName.trim()
        val limit = maxLines.coerceIn(1, ReaShizukuOperationRegistry.MAX_LOGCAT_LINES)
        synchronized(lock) {
            return entries
                .asSequence()
                .filter { entry ->
                    entry.packageName == cleanPkg &&
                        (targetUid == null || entry.targetUid == null || entry.targetUid == targetUid)
                }
                .map { it.line }
                .toList()
                .takeLast(limit)
        }
    }
}

/**
 * Lifecycle controller for binding a future companion Shizuku UserService without
 * blocking the main thread or leaving stale binder references after process death.
 */
object ReaShizukuUserServiceHost {
    private val bound = AtomicBoolean(false)
    private var activeBinder: IBinder? = null
    private var activeConnection: ServiceConnection? = null
    private var activeArgs: Shizuku.UserServiceArgs? = null

    private val deathRecipient = IBinder.DeathRecipient {
        detachAndReset()
    }

    fun isBound(): Boolean = bound.get() && activeBinder?.isBinderAlive == true

    fun bind(
        component: ComponentName,
        debuggable: Boolean,
        versionCode: Int,
        onReady: (IBinder) -> Unit,
        onDisconnected: () -> Unit,
    ): Boolean {
        if (bound.get()) return true
        if (!Shizuku.pingBinder()) return false

        val args = Shizuku.UserServiceArgs(component)
            .daemon(false)
            .processNameSuffix("rea_log_reader")
            .debuggable(debuggable)
            .version(versionCode)

        val connection = object : ServiceConnection {
            override fun onServiceConnected(name: ComponentName?, service: IBinder?) {
                if (service == null) {
                    detachAndReset()
                    onDisconnected()
                    return
                }
                activeBinder = service
                bound.set(true)
                try {
                    service.linkToDeath(deathRecipient, 0)
                } catch (_: Throwable) {
                    // Binder died immediately during attach; clean up honestly.
                    detachAndReset()
                    onDisconnected()
                    return
                }
                onReady(service)
            }

            override fun onServiceDisconnected(name: ComponentName?) {
                detachAndReset()
                onDisconnected()
            }
        }

        return try {
            activeArgs = args
            activeConnection = connection
            Shizuku.bindUserService(args, connection)
            true
        } catch (_: Throwable) {
            detachAndReset()
            false
        }
    }

    fun unbind() {
        val args = activeArgs
        val conn = activeConnection
        detachAndReset()
        if (args != null && conn != null) {
            try {
                Shizuku.unbindUserService(args, conn, true)
            } catch (_: Throwable) {
                // Ignore remote dead-object errors on teardown.
            }
        }
    }

    private fun detachAndReset() {
        ReaShizukuLogReaderHolder.clear()
        val oldBinder = activeBinder
        activeBinder = null
        activeArgs = null
        activeConnection = null
        bound.set(false)
        if (oldBinder != null) {
            try {
                oldBinder.unlinkToDeath(deathRecipient, 0)
            } catch (_: Throwable) {
                // Already dead.
            }
        }
    }
}
