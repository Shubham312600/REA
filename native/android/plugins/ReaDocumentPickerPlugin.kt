package com.aistudio.apkinspector.vkmqtr.plugins

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import androidx.activity.result.ActivityResult
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin

/**
 * Storage Access Framework (SAF) document & directory picker with persisted URI
 * grant tracking. Never requests READ_EXTERNAL_STORAGE or MANAGE_EXTERNAL_STORAGE.
 */
@CapacitorPlugin(name = "ReaDocumentPicker")
class ReaDocumentPickerPlugin : Plugin() {

    @PluginMethod
    fun pickDocument(call: PluginCall) {
        val allowPersist = call.getBoolean("persistGrant", false) ?: false
        val mimeTypes = call.getArray("mimeTypes")
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            if (allowPersist) {
                addFlags(Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
            }
            if (mimeTypes != null && mimeTypes.length() > 0) {
                val list = mutableListOf<String>()
                for (i in 0 until mimeTypes.length()) {
                    val item = mimeTypes.optString(i, "").trim()
                    if (item.isNotEmpty() && item.length <= 128) list.add(item)
                }
                if (list.isNotEmpty()) {
                    putExtra(Intent.EXTRA_MIME_TYPES, list.toTypedArray())
                }
            }
        }
        startActivityForResult(call, intent, "handlePickResult")
    }

    @ActivityCallback
    private fun handlePickResult(call: PluginCall?, result: ActivityResult) {
        if (call == null) return
        if (result.resultCode != Activity.RESULT_OK) {
            call.reject("User cancelled document selection.", "CANCELLED")
            return
        }
        val data = result.data ?: run {
            call.reject("Document picker returned no data intent.", "INVALID_INPUT")
            return
        }
        val uri: Uri = data.data ?: run {
            call.reject("Document picker returned no URI.", "INVALID_INPUT")
            return
        }

        val wantsPersist = call.getBoolean("persistGrant", false) ?: false
        var persisted = false
        if (wantsPersist && (data.flags and Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION) != 0) {
            try {
                context.contentResolver.takePersistableUriPermission(
                    uri,
                    Intent.FLAG_GRANT_READ_URI_PERMISSION
                )
                persisted = true
            } catch (_: SecurityException) {
                persisted = false
            }
        }

        var displayName = "selected_file"
        var byteSize = -1L
        context.contentResolver.query(
            uri,
            arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE),
            null,
            null,
            null
        )?.use { cursor ->
            if (cursor.moveToFirst()) {
                val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                if (nameIdx >= 0 && !cursor.isNull(nameIdx)) {
                    displayName = cursor.getString(nameIdx).take(255)
                }
                if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) {
                    byteSize = cursor.getLong(sizeIdx)
                }
            }
        }

        val mime = context.contentResolver.getType(uri) ?: "application/octet-stream"
        call.resolve(
            JSObject().apply {
                put("uri", uri.toString())
                put("displayName", displayName)
                put("mimeType", mime)
                put("byteSize", byteSize)
                put("persisted", persisted)
                put("readOnly", true)
            }
        )
    }

    @PluginMethod
    fun listPersistedGrants(call: PluginCall) {
        val out = JSArray()
        for (perm in context.contentResolver.persistedUriPermissions) {
            out.put(
                JSObject().apply {
                    put("uri", perm.uri.toString())
                    put("isReadPermission", perm.isReadPermission)
                    put("isWritePermission", perm.isWritePermission)
                    put("persistedTimeMs", perm.persistedTime)
                }
            )
        }
        call.resolve(JSObject().apply { put("grants", out) })
    }

    @PluginMethod
    fun releasePersistedGrant(call: PluginCall) {
        val rawUri = call.getString("uri") ?: ""
        if (rawUri.isBlank() || !rawUri.startsWith("content://")) {
            call.reject("Only content:// URIs are accepted.", "INVALID_INPUT")
            return
        }
        try {
            context.contentResolver.releasePersistableUriPermission(
                Uri.parse(rawUri),
                Intent.FLAG_GRANT_READ_URI_PERMISSION
            )
            call.resolve(JSObject().apply { put("released", true) })
        } catch (_: SecurityException) {
            call.reject("URI grant is already revoked or unavailable.", "URI_GRANT_REVOKED")
        }
    }

    @PluginMethod
    fun checkHealth(call: PluginCall) {
        try {
            val resolverAvailable = context.contentResolver != null
            val supported = JSArray().apply {
                put("pickDocument")
                put("listPersistedGrants")
                put("releasePersistedGrant")
                put("checkHealth")
            }
            call.resolve(
                JSObject().apply {
                    put("pluginId", "ReaDocumentPicker")
                    put("pluginVersion", "1.1.0")
                    put("contractVersion", 1)
                    put("state", if (resolverAvailable) "READY" else "ERROR")
                    put(
                        "safeMessage",
                        if (resolverAvailable) {
                            "SAF document picker plugin registered (no picker launched)."
                        } else {
                            "Android ContentResolver is unavailable."
                        }
                    )
                    put("supportedOperations", supported)
                    put("evidenceType", "OBSERVED_DEVICE")
                }
            )
        } catch (err: Exception) {
            call.reject("ReaDocumentPicker health check failed: ${err.javaClass.simpleName}", "HEALTH_CHECK_FAILED")
        }
    }
}
