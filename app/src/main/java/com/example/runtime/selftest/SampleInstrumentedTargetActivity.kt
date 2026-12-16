package com.example.runtime.selftest

import android.os.Bundle
import android.os.Process
import android.os.SystemClock
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.BugReport
import androidx.compose.material.icons.filled.NetworkCheck
import androidx.compose.material.icons.filled.Speed
import androidx.compose.material.icons.filled.Storage
import androidx.compose.material.icons.filled.TouchApp
import androidx.compose.material.icons.filled.WarningAmber
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.example.R
import com.example.runtime.AuthorizedProbeBus
import com.example.runtime.RawProviderEvent
import com.example.runtime.RuntimeEventCategory
import com.example.runtime.RuntimeProvenance
import com.example.ui.theme.ApkInspectorTheme
import com.example.ui.theme.JetBrainsMonoFontFamily
import java.io.File
import java.util.UUID

/**
 * Authorized, non-exported controlled self-test target Activity inside APK Inspector Studio.
 * Emits real UI, timing, caught-exception, file I/O, and redacted network metadata telemetry
 * strictly when an authorized instrumentation session is active on [AuthorizedProbeBus].
 */
class SampleInstrumentedTargetActivity : ComponentActivity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()

        emitProbe(
            category = RuntimeEventCategory.UI_CALLBACK,
            component = "SampleInstrumentedTargetActivity",
            action = "onCreate",
            detail = "Authorized self-test target created (pid=${Process.myPid()}).",
        )

        setContent {
            ApkInspectorTheme {
                SampleTargetContent(
                    isSessionArmed = AuthorizedProbeBus.isSessionActive(),
                    onNavigateBack = { finish() },
                    onEmitMethodWork = { iteration ->
                        val t0 = System.nanoTime()
                        var acc = 0L
                        for (i in 1..25_000) {
                            acc = (acc * 31L + i) % 1_000_007L
                        }
                        val elapsedMicros = ((System.nanoTime() - t0) / 1_000L).coerceAtLeast(1L)
                        emitProbe(
                            category = RuntimeEventCategory.METHOD_TRACE,
                            component = "SampleComputeWorkload",
                            action = "computeDigestFold#$iteration",
                            durationMicros = elapsedMicros,
                            detail = "Checksum=$acc computed over 25k iterations.",
                        )
                    },
                    onEmitNetworkMetadata = {
                        // Intentionally includes sensitive patterns so PrivacyRedactor visibly scrubs them
                        emitProbe(
                            category = RuntimeEventCategory.NETWORK_METADATA,
                            component = "SampleHttpClient",
                            action = "GET https://api.example.invalid/v1/profile?token=secret_query_val",
                            durationMicros = 1_420L,
                            detail = "Authorization: Bearer super_secret_tok_987654 | Cookie: session_id=abc123 | status=200",
                        )
                    },
                    onEmitFileIoMetadata = {
                        val t0 = System.nanoTime()
                        val scratch = File(cacheDir, "selftest_probe_scratch.tmp")
                        val payload = "probe_sample_bytes_${System.currentTimeMillis()}".toByteArray()
                        scratch.writeBytes(payload)
                        val bytesRead = scratch.readBytes().size
                        scratch.delete()
                        val elapsedMicros = ((System.nanoTime() - t0) / 1_000L).coerceAtLeast(1L)
                        emitProbe(
                            category = RuntimeEventCategory.FILE_DATABASE_METADATA,
                            component = "AppPrivateCacheIO",
                            action = "writeReadDeleteScratch",
                            durationMicros = elapsedMicros,
                            detail = "Wrote & read $bytesRead byte(s) in app-private cacheDir.",
                        )
                    },
                    onEmitHandledException = {
                        val caught = runCatching {
                            throw IllegalStateException("Controlled probe test exception for verification")
                        }.exceptionOrNull()
                        emitProbe(
                            category = RuntimeEventCategory.EXCEPTION,
                            component = "SampleErrorBoundary",
                            action = "caughtIllegalStateException",
                            exceptionType = caught?.javaClass?.name ?: "java.lang.IllegalStateException",
                            detail = caught?.message ?: "Handled test exception.",
                        )
                    },
                    onEmitBurst = {
                        repeat(300) { idx ->
                            emitProbe(
                                category = RuntimeEventCategory.CUSTOM_PROBE,
                                component = "BurstStressEmitter",
                                action = "burstTick#$idx",
                                detail = "Burst event $idx/300 to test bounded channel backpressure.",
                            )
                        }
                    },
                )
            }
        }
    }

    override fun onResume() {
        super.onResume()
        emitProbe(
            category = RuntimeEventCategory.UI_CALLBACK,
            component = "SampleInstrumentedTargetActivity",
            action = "onResume",
            detail = "Self-test target entered foreground.",
        )
    }

    override fun onPause() {
        emitProbe(
            category = RuntimeEventCategory.UI_CALLBACK,
            component = "SampleInstrumentedTargetActivity",
            action = "onPause",
            detail = "Self-test target paused.",
        )
        super.onPause()
    }

    private fun emitProbe(
        category: RuntimeEventCategory,
        component: String,
        action: String,
        durationMicros: Long? = null,
        exceptionType: String? = null,
        detail: String? = null,
    ) {
        AuthorizedProbeBus.publishIfAuthorized(
            RawProviderEvent(
                eventId = "st_${UUID.randomUUID().toString().take(12)}",
                monotonicNanos = SystemClock.elapsedRealtimeNanos(),
                wallClockEpochMs = System.currentTimeMillis(),
                packageName = packageName,
                processId = Process.myPid(),
                threadName = Thread.currentThread().name,
                rawCategoryName = category.name,
                classOrComponent = component,
                methodOrAction = action,
                durationMicros = durationMicros,
                exceptionType = exceptionType,
                detailText = detail,
                provenance = RuntimeProvenance.OBSERVED,
            ),
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SampleTargetContent(
    isSessionArmed: Boolean,
    onNavigateBack: () -> Unit,
    onEmitMethodWork: (Int) -> Unit,
    onEmitNetworkMetadata: () -> Unit,
    onEmitFileIoMetadata: () -> Unit,
    onEmitHandledException: () -> Unit,
    onEmitBurst: () -> Unit,
) {
    var emittedCount by remember { mutableIntStateOf(0) }
    var lastActionText by remember { mutableStateOf("Tap any action below to emit real authorized probe events.") }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.runtime_selftest_target_title)) },
                navigationIcon = {
                    IconButton(
                        onClick = onNavigateBack,
                        modifier = Modifier.testTag("selftest_back_button"),
                    ) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Filled.ArrowBack,
                            contentDescription = stringResource(R.string.cd_navigate_back),
                        )
                    }
                },
            )
        },
        modifier = Modifier
            .fillMaxSize()
            .testTag("selftest_target_screen"),
    ) { innerPadding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
                .verticalScroll(rememberScrollState())
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Surface(
                shape = MaterialTheme.shapes.medium,
                color = MaterialTheme.colorScheme.surfaceContainerLow,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(
                    modifier = Modifier.padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(
                        text = if (isSessionArmed) "Probe Channel: ARMED" else "Probe Channel: IDLE (Start a session in Runtime Monitor first)",
                        style = MaterialTheme.typography.titleSmall,
                        color = if (isSessionArmed) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.error,
                    )
                    Text(
                        text = stringResource(R.string.runtime_selftest_target_subtitle),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Text(
                        text = "Triggered actions: $emittedCount • $lastActionText",
                        style = MaterialTheme.typography.labelSmall.copy(fontFamily = JetBrainsMonoFontFamily),
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                }
            }

            Button(
                onClick = {
                    emittedCount += 1
                    onEmitMethodWork(emittedCount)
                    lastActionText = "Emitted timed METHOD_TRACE probe #$emittedCount"
                },
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 48.dp)
                    .testTag("selftest_emit_method_button"),
            ) {
                Icon(Icons.Filled.TouchApp, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(modifier = Modifier.size(8.dp))
                Text("Run Timed Compute Method Probe")
            }

            FilledTonalButton(
                onClick = {
                    emittedCount += 1
                    onEmitNetworkMetadata()
                    lastActionText = "Emitted NETWORK_METADATA with Bearer & ?token= for redaction verification"
                },
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 48.dp)
                    .testTag("selftest_emit_network_button"),
            ) {
                Icon(Icons.Filled.NetworkCheck, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(modifier = Modifier.size(8.dp))
                Text("Emit Network Metadata (Tests Auto-Redaction)")
            }

            FilledTonalButton(
                onClick = {
                    emittedCount += 1
                    onEmitFileIoMetadata()
                    lastActionText = "Performed app-private File I/O & emitted FILE_DATABASE_METADATA"
                },
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 48.dp)
                    .testTag("selftest_emit_file_button"),
            ) {
                Icon(Icons.Filled.Storage, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(modifier = Modifier.size(8.dp))
                Text("Run App-Private File I/O Probe")
            }

            OutlinedButton(
                onClick = {
                    emittedCount += 1
                    onEmitHandledException()
                    lastActionText = "Captured caught IllegalStateException in probe bus"
                },
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 48.dp)
                    .testTag("selftest_emit_exception_button"),
            ) {
                Icon(Icons.Filled.WarningAmber, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(modifier = Modifier.size(8.dp))
                Text("Emit Caught Exception Probe")
            }

            OutlinedButton(
                onClick = {
                    emittedCount += 300
                    onEmitBurst()
                    lastActionText = "Dispatched 300-event burst to verify bounded drop accounting"
                },
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 48.dp)
                    .testTag("selftest_emit_burst_button"),
            ) {
                Icon(Icons.Filled.Speed, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(modifier = Modifier.size(8.dp))
                Text("Run 300-Event Burst Stress Test")
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.End,
            ) {
                FilledTonalButton(
                    onClick = onNavigateBack,
                    modifier = Modifier.heightIn(min = 48.dp),
                ) {
                    Icon(Icons.Filled.BugReport, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(modifier = Modifier.size(6.dp))
                    Text("Return to Runtime Monitor")
                }
            }
        }
    }
}
