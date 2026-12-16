package com.example.runtime

data class SanitizationResult(
    val sanitizedText: String?,
    val wasRedacted: Boolean,
)

/**
 * Synchronous pre-persistence metadata sanitizer enforcing strict data minimization:
 * strips authorization headers, bearer/JWT tokens, cookies, query string values,
 * email addresses, and sensitive key/value pairs before any trace touches storage or export.
 */
object PrivacyRedactor {

    private const val MAX_DETAIL_LENGTH = 512

    private val bearerRegex = Regex("(?i)\\bBearer\\s+[A-Za-z0-9._~+/=-]{6,}")
    private val basicAuthRegex = Regex("(?i)\\bBasic\\s+[A-Za-z0-9+/=]{6,}")
    private val jwtRegex = Regex("\\beyJ[A-Za-z0-9_-]{6,}\\.[A-Za-z0-9_-]{6,}(?:\\.[A-Za-z0-9_-]{4,})?\\b")
    private val authHeaderRegex = Regex("(?i)\\b(authorization|x-api-key|x-auth-token|cookie|set-cookie)\\s*[:=]\\s*[^\\s,;\"']+")
    private val sensitiveParamRegex = Regex("(?i)\\b(password|passwd|pwd|secret|token|access_token|refresh_token|id_token|api_key|apikey|session_id|sessionid|client_secret)\\s*[:=]\\s*[^\\s&;,\"']+")
    private val urlQueryRegex = Regex("(\\?[^\\s#]+)")
    private val emailRegex = Regex("[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}")
    private val controlCharsRegex = Regex("[\\p{Cntrl}&&[^\n\t ]]")

    fun sanitize(raw: String?): SanitizationResult {
        if (raw == null) return SanitizationResult(null, wasRedacted = false)
        var text = raw.replace(controlCharsRegex, " ").trim()
        if (text.isEmpty()) return SanitizationResult(null, wasRedacted = false)

        var redacted = false

        fun applyLiteral(regex: Regex, replacement: String) {
            if (regex.containsMatchIn(text)) {
                text = regex.replace(text, replacement)
                redacted = true
            }
        }

        fun applyTransform(regex: Regex, transform: (MatchResult) -> String) {
            if (regex.containsMatchIn(text)) {
                text = regex.replace(text, transform)
                redacted = true
            }
        }

        applyLiteral(bearerRegex, "Bearer [REDACTED_TOKEN]")
        applyLiteral(basicAuthRegex, "Basic [REDACTED_CREDENTIALS]")
        applyLiteral(jwtRegex, "[REDACTED_JWT]")
        applyTransform(authHeaderRegex) { match ->
            "${match.groupValues[1]}=[REDACTED]"
        }
        applyTransform(sensitiveParamRegex) { match ->
            "${match.groupValues[1]}=[REDACTED]"
        }
        applyLiteral(urlQueryRegex, "?[REDACTED_QUERY]")
        applyLiteral(emailRegex, "[REDACTED_EMAIL]")

        if (text.length > MAX_DETAIL_LENGTH) {
            text = text.take(MAX_DETAIL_LENGTH - 3) + "..."
        }
        return SanitizationResult(sanitizedText = text, wasRedacted = redacted)
    }

    fun sanitizeNetworkMetadata(
        httpMethod: String,
        rawUrlOrHost: String?,
        statusCode: Int? = null,
        extraNote: String? = null,
    ): SanitizationResult {
        val cleanUrl = sanitize(rawUrlOrHost)
        val cleanNote = sanitize(extraNote)
        val combined = buildString {
            append(httpMethod.uppercase().ifBlank { "REQ" })
            append(" ")
            append(cleanUrl.sanitizedText ?: "[unknown-host]")
            if (statusCode != null) {
                append(" -> HTTP ").append(statusCode)
            }
            if (!cleanNote.sanitizedText.isNullOrBlank()) {
                append(" (").append(cleanNote.sanitizedText).append(")")
            }
        }
        return SanitizationResult(
            sanitizedText = combined,
            wasRedacted = cleanUrl.wasRedacted || cleanNote.wasRedacted,
        )
    }
}
