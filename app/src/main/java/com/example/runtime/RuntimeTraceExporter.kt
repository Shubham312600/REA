package com.example.runtime

import android.content.Context
import android.net.Uri
import com.example.core.common.AppError
import com.example.core.common.AppResult
import com.example.core.common.DispatcherProvider
import com.example.core.common.runCatchingAppResult
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedWriter
import java.io.OutputStreamWriter

class RuntimeTraceExporter(
    private val context: Context,
    private val dispatchers: DispatcherProvider,
) {
    suspend fun exportSanitizedJsonlToUri(
        destinationUri: Uri,
        projectName: String,
        sessions: List<InstrumentationSessionRecord>,
        events: List<RuntimeEvent>,
    ): AppResult<Int> = withContext(dispatchers.io) {
        runCatchingAppResult(
            errorMapper = { throwable ->
                AppError.StorageUnavailable(
                    userMessage = "Could not export sanitized trace file.",
                    technicalDetail = throwable.javaClass.simpleName,
                    cause = throwable,
                )
            },
        ) {
            val stream = context.contentResolver.openOutputStream(destinationUri, "w")
                ?: error("Unable to open SAF output stream for trace export.")
            stream.use { out ->
                BufferedWriter(OutputStreamWriter(out, Charsets.UTF_8)).use { writer ->
                    val header = JSONObject().apply {
                        put("recordType", "TRACE_HEADER")
                        put("schemaVersion", RuntimeEvent.CURRENT_SCHEMA_VERSION)
                        put("projectName", PrivacyRedactor.sanitize(projectName).sanitizedText ?: "project")
                        put("exportedAtEpochMs", System.currentTimeMillis())
                        put("sessionCount", sessions.size)
                        put("eventCount", events.size)
                        put("privacyMode", "METADATA_ONLY_AUTO_REDACTED")
                    }
                    writer.write(header.toString())
                    writer.newLine()

                    sessions.forEach { session ->
                        val sJson = JSONObject().apply {
                            put("recordType", "SESSION_SUMMARY")
                            put("sessionId", session.sessionId)
                            put("providerId", session.providerId)
                            put("providerVersion", session.providerVersion)
                            put("mode", session.mode.name)
                            put("targetPackageName", session.targetPackageName)
                            put("state", session.state.name)
                            put("totalObservedEvents", session.totalObservedEvents)
                            put("totalDroppedEvents", session.totalDroppedEvents)
                            put("startedAtEpochMs", session.startedAtEpochMs)
                            put("endedAtEpochMs", session.endedAtEpochMs ?: JSONObject.NULL)
                        }
                        writer.write(sJson.toString())
                        writer.newLine()
                    }

                    events.forEach { ev ->
                        val cleanDetail = PrivacyRedactor.sanitize(ev.sanitizedDetail).sanitizedText
                        val eJson = JSONObject().apply {
                            put("recordType", "RUNTIME_EVENT")
                            put("schemaVersion", ev.schemaVersion)
                            put("eventId", ev.eventId)
                            put("sessionId", ev.sessionId)
                            put("sequenceNumber", ev.sequenceNumber)
                            put("monotonicNanos", ev.monotonicNanos)
                            put("wallClockEpochMs", ev.wallClockEpochMs)
                            put("packageName", ev.packageName)
                            put("targetPackageVersionCode", ev.targetPackageVersionCode ?: JSONObject.NULL)
                            put("processId", ev.processId ?: JSONObject.NULL)
                            put("threadName", ev.threadName ?: JSONObject.NULL)
                            put("category", ev.category.name)
                            put("classOrComponent", ev.classOrComponent ?: JSONObject.NULL)
                            put("methodOrAction", ev.methodOrAction)
                            put("dexFileName", ev.dexFileName ?: JSONObject.NULL)
                            put("dexMethodIndex", ev.dexMethodIndex ?: JSONObject.NULL)
                            put("methodDescriptor", ev.methodDescriptor ?: JSONObject.NULL)
                            put("instructionOffset", ev.instructionOffset ?: JSONObject.NULL)
                            put("sourceLineHint", ev.sourceLineHint ?: JSONObject.NULL)
                            put("durationMicros", ev.durationMicros ?: JSONObject.NULL)
                            put("exceptionType", ev.exceptionType ?: JSONObject.NULL)
                            put("sanitizedDetail", cleanDetail ?: JSONObject.NULL)
                            put("providerId", ev.providerId)
                            put("providerVersion", ev.providerVersion)
                            put("provenance", ev.provenance.name)
                            put("droppedSincePrevious", ev.droppedSincePrevious)
                            put("diagnosticFlags", JSONArray(ev.diagnosticFlags.map { it.name }))
                        }
                        writer.write(eJson.toString())
                        writer.newLine()
                    }
                    writer.flush()
                }
            }
            events.size
        }
    }
}
