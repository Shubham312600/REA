package com.example.core.logging

/**
 * Redacts credentials, tokens, emails, content URI query secrets, and external user file paths
 * before diagnostic messages are stored or exported.
 */
object LogRedactor {

    data class RedactionResult(
        val sanitizedText: String,
        val redactionCount: Int,
    )

    private data class RedactionRule(
        val pattern: Regex,
        val replacement: String,
    )

    private val rules: List<RedactionRule> = listOf(
        // Bearer / authorization tokens
        RedactionRule(
            pattern = Regex("""(?i)(bearer|authorization)\s*[:=]\s*[A-Za-z0-9._\-+/=]{8,}"""),
            replacement = "$1=<REDACTED_TOKEN>",
        ),
        // Key-value secrets (api_key, token, secret, password, keystore, signing_key)
        RedactionRule(
            pattern = Regex("""(?i)\b(api[_-]?key|access[_-]?token|refresh[_-]?token|secret|password|passwd|keystore|private[_-]?key)\s*[:=]\s*[^\s,;]+"""),
            replacement = "$1=<REDACTED>",
        ),
        // JWT-like 3-part base64url strings
        RedactionRule(
            pattern = Regex("""\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b"""),
            replacement = "<REDACTED_JWT>",
        ),
        // Email addresses
        RedactionRule(
            pattern = Regex("""\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b"""),
            replacement = "<REDACTED_EMAIL>",
        ),
        // Content URIs with sensitive document segments
        RedactionRule(
            pattern = Regex("""content://[^\s,;]+"""),
            replacement = "content://<REDACTED_URI>",
        ),
        // External / user-scoped filesystem paths
        RedactionRule(
            pattern = Regex("""/(?:storage/emulated/\d+|sdcard|Users|home)/[^\s,;]+"""),
            replacement = "<REDACTED_PATH>",
        ),
        // Long hex or high-entropy secrets (32+ hex chars)
        RedactionRule(
            pattern = Regex("""\b[0-9a-fA-F]{32,}\b"""),
            replacement = "<REDACTED_HEX>",
        ),
    )

    fun redact(input: String): RedactionResult {
        if (input.isEmpty()) return RedactionResult(input, 0)
        var current = input
        var totalRedactions = 0

        for (rule in rules) {
            val matches = rule.pattern.findAll(current).count()
            if (matches > 0) {
                totalRedactions += matches
                current = rule.pattern.replace(current, rule.replacement)
            }
        }
        return RedactionResult(sanitizedText = current, redactionCount = totalRedactions)
    }
}
