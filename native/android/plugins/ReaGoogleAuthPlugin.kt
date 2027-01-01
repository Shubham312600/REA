package com.aistudio.apkinspector.vkmqtr.plugins

import android.app.Activity
import androidx.core.content.ContextCompat
import androidx.credentials.ClearCredentialStateRequest
import androidx.credentials.CredentialManager
import androidx.credentials.CredentialManagerCallback
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetCredentialResponse
import androidx.credentials.exceptions.ClearCredentialException
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.exceptions.GetCredentialProviderConfigurationException
import androidx.credentials.exceptions.GetCredentialUnsupportedException
import androidx.credentials.exceptions.NoCredentialException
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.google.android.libraries.identity.googleid.GetGoogleIdOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import com.google.android.libraries.identity.googleid.GoogleIdTokenParsingException
import java.security.MessageDigest
import java.security.SecureRandom

/**
 * Native Android Google Sign-In bridge backed by AndroidX Credential Manager.
 * Exchanges a verified Google ID token with Firebase Auth in the WebView without
 * storing secrets, OAuth client IDs, or tokens on disk or in logs.
 */
@CapacitorPlugin(name = "ReaGoogleAuth")
class ReaGoogleAuthPlugin : Plugin() {

    private val clientIdPattern = Regex("^[0-9]+-[a-zA-Z0-9._-]+\\.apps\\.googleusercontent\\.com$")

    private fun generateHashedNonce(): String {
        val rawBytes = ByteArray(32)
        SecureRandom().nextBytes(rawBytes)
        val digest = MessageDigest.getInstance("SHA-256").digest(rawBytes)
        val hex = StringBuilder(digest.size * 2)
        for (b in digest) {
            hex.append(String.format("%02x", b))
        }
        return hex.toString()
    }

    @PluginMethod
    fun signIn(call: PluginCall) {
        val serverClientId = call.getString("serverClientId")?.trim().orEmpty()
        if (!clientIdPattern.matches(serverClientId)) {
            call.reject(
                "Invalid or missing Google OAuth serverClientId. Verify firebase-applet-config.json.",
                "AUTH_INVALID_CLIENT_ID",
            )
            return
        }

        val currentActivity: Activity? = activity
        if (currentActivity == null || currentActivity.isFinishing || currentActivity.isDestroyed) {
            call.reject(
                "Android activity is not ready to display Google Sign-In.",
                "AUTH_ACTIVITY_UNAVAILABLE",
            )
            return
        }

        val filterByAuthorizedAccounts = call.getBoolean("filterByAuthorizedAccounts", false) ?: false
        val nonce = generateHashedNonce()

        val googleIdOption = GetGoogleIdOption.Builder()
            .setServerClientId(serverClientId)
            .setFilterByAuthorizedAccounts(filterByAuthorizedAccounts)
            .setAutoSelectEnabled(false)
            .setNonce(nonce)
            .build()

        val request = GetCredentialRequest.Builder()
            .addCredentialOption(googleIdOption)
            .build()

        val credentialManager = CredentialManager.create(currentActivity)
        val executor = ContextCompat.getMainExecutor(currentActivity)

        try {
            credentialManager.getCredentialAsync(
                context = currentActivity,
                request = request,
                cancellationSignal = null,
                executor = executor,
                callback = object : CredentialManagerCallback<GetCredentialResponse, GetCredentialException> {
                    override fun onResult(result: GetCredentialResponse) {
                        val credential = result.credential
                        if (credential !is CustomCredential ||
                            credential.type != GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL
                        ) {
                            call.reject(
                                "Unexpected credential type returned by Android Credential Manager.",
                                "AUTH_CREDENTIAL_INVALID",
                            )
                            return
                        }
                        try {
                            val googleCredential = GoogleIdTokenCredential.createFrom(credential.data)
                            val idToken = googleCredential.idToken
                            if (idToken.isBlank()) {
                                call.reject(
                                    "Google Sign-In returned an empty ID token.",
                                    "AUTH_CREDENTIAL_INVALID",
                                )
                                return
                            }
                            call.resolve(
                                JSObject().apply {
                                    put("idToken", idToken)
                                    put("email", googleCredential.id)
                                    put("displayName", googleCredential.displayName ?: "")
                                    put("photoUrl", googleCredential.profilePictureUri?.toString() ?: "")
                                    put("provider", "google.com")
                                },
                            )
                        } catch (_: GoogleIdTokenParsingException) {
                            call.reject(
                                "Failed to parse Google ID token returned by Credential Manager.",
                                "AUTH_CREDENTIAL_INVALID",
                            )
                        }
                    }

                    override fun onError(e: GetCredentialException) {
                        when (e) {
                            is GetCredentialCancellationException -> {
                                call.reject(
                                    "Google Sign-In was cancelled before completing.",
                                    "AUTH_CANCELLED",
                                )
                            }
                            is NoCredentialException -> {
                                call.reject(
                                    "No Google account credential is available for this app build. Register the Android SHA-1 and SHA-256 fingerprints in Firebase Console and try again.",
                                    "AUTH_NO_CREDENTIAL",
                                )
                            }
                            is GetCredentialProviderConfigurationException,
                            is GetCredentialUnsupportedException,
                            -> {
                                call.reject(
                                    "Android Credential Manager / Google Play services is unavailable on this device.",
                                    "AUTH_PROVIDER_UNAVAILABLE",
                                )
                            }
                            else -> {
                                call.reject(
                                    "Native Google Sign-In failed (${e.javaClass.simpleName}).",
                                    "AUTH_SIGN_IN_FAILED",
                                )
                            }
                        }
                    }
                },
            )
        } catch (err: Exception) {
            call.reject(
                "Unable to launch native Google Sign-In (${err.javaClass.simpleName}).",
                "AUTH_PROVIDER_UNAVAILABLE",
            )
        }
    }

    @PluginMethod
    fun signOut(call: PluginCall) {
        val ctx = context
        val credentialManager = CredentialManager.create(ctx)
        val executor = ContextCompat.getMainExecutor(ctx)
        try {
            credentialManager.clearCredentialStateAsync(
                request = ClearCredentialStateRequest(),
                cancellationSignal = null,
                executor = executor,
                callback = object : CredentialManagerCallback<Void?, ClearCredentialException> {
                    override fun onResult(result: Void?) {
                        call.resolve(JSObject().apply { put("ok", true) })
                    }

                    override fun onError(e: ClearCredentialException) {
                        call.reject(
                            "Failed to clear native Google credential state (${e.javaClass.simpleName}).",
                            "AUTH_SIGN_OUT_FAILED",
                        )
                    }
                },
            )
        } catch (err: Exception) {
            call.reject(
                "Unable to clear native Google credential state (${err.javaClass.simpleName}).",
                "AUTH_SIGN_OUT_FAILED",
            )
        }
    }

    @PluginMethod
    fun checkHealth(call: PluginCall) {
        val supported = JSArray().apply {
            put("signIn")
            put("signOut")
            put("checkHealth")
        }
        call.resolve(
            JSObject().apply {
                put("pluginId", "ReaGoogleAuth")
                put("pluginVersion", "1.0.0")
                put("contractVersion", 1)
                put("state", "READY")
                put("safeMessage", "Native Android Credential Manager Google Sign-In bridge is callable.")
                put("supportedOperations", supported)
                put("evidenceType", "OBSERVED_DEVICE")
            },
        )
    }
}
