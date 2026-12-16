package com.example.features.decompiler

import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import com.example.decompiler.DecompilerOutputFormat
import com.example.ui.theme.SyntaxHighlightColors

/**
 * Lightweight line-level syntax highlighter for Reconstructed Java-like and Smali documents.
 * Uses theme-provided SyntaxHighlightColors (no hardcoded hex colors in Composables).
 */
object CodeSyntaxHighlighter {

    private val JAVA_KEYWORDS = setOf(
        "package", "import", "public", "private", "protected", "static", "final", "abstract",
        "class", "interface", "enum", "extends", "implements", "void", "boolean", "byte",
        "short", "char", "int", "long", "float", "double", "var", "return", "if", "else",
        "goto", "new", "throw", "instanceof", "true", "false", "null", "this", "super",
        "synchronized", "volatile", "transient", "native", "synthetic",
    )

    private val WORD_REGEX = Regex("""[A-Za-z_.$][A-Za-z0-9_.$]*""")
    private val STRING_REGEX = Regex(""""(?:\\.|[^"\\])*"""")
    private val NUMBER_REGEX = Regex("""\b0x[0-9a-fA-F]+\b|\b\d+[LlFf]?\b""")
    private val SMALI_DIRECTIVE_REGEX = Regex("""\.[a-zA-Z0-9_-]+""")
    private val SMALI_REGISTER_REGEX = Regex("""\b[vp]\d+\b""")
    private val SMALI_OPCODE_REGEX = Regex("""^\s*([a-z][a-z0-9/-]*)\b""")

    private val XML_TAG_REGEX = Regex("""</?[A-Za-z0-9_.:-]+|/?>""")
    private val XML_ATTR_REGEX = Regex("""\s([A-Za-z0-9_.:-]+)=""")

    fun highlightLine(
        line: String,
        format: DecompilerOutputFormat,
        colors: SyntaxHighlightColors,
        searchQuery: String = "",
        isRegexSearch: Boolean = false,
        caseSensitive: Boolean = false,
    ): AnnotatedString = buildAnnotatedString {
        append(line)

        when (format) {
            DecompilerOutputFormat.SMALI -> highlightSmaliLine(line, colors)
            DecompilerOutputFormat.DECODED_XML -> highlightXmlLine(line, colors)
            DecompilerOutputFormat.JAVA_LIKE_RECONSTRUCTED -> highlightJavaLine(line, colors)
            DecompilerOutputFormat.RESOURCE_TABLE -> highlightResourceLine(line, colors)
        }

        if (searchQuery.isNotBlank()) {
            if (isRegexSearch) {
                val options = if (caseSensitive) emptySet() else setOf(RegexOption.IGNORE_CASE)
                runCatching { Regex(searchQuery, options) }.getOrNull()?.let { rx ->
                    rx.findAll(line).take(32).forEach { m ->
                        if (m.range.first <= m.range.last) {
                            addStyle(
                                style = SpanStyle(
                                    background = colors.searchMatchBackground,
                                    fontWeight = FontWeight.Bold,
                                ),
                                start = m.range.first,
                                end = (m.range.last + 1).coerceAtMost(line.length),
                            )
                        }
                    }
                }
            } else {
                val haystack = if (caseSensitive) line else line.lowercase()
                val needle = if (caseSensitive) searchQuery else searchQuery.lowercase()
                var startIndex = 0
                while (true) {
                    val found = haystack.indexOf(needle, startIndex)
                    if (found < 0) break
                    addStyle(
                        style = SpanStyle(
                            background = colors.searchMatchBackground,
                            fontWeight = FontWeight.Bold,
                        ),
                        start = found,
                        end = (found + needle.length).coerceAtMost(line.length),
                    )
                    startIndex = found + needle.length.coerceAtLeast(1)
                }
            }
        }
    }

    private fun AnnotatedString.Builder.highlightXmlLine(
        line: String,
        colors: SyntaxHighlightColors,
    ) {
        val trimmed = line.trimStart()
        if (trimmed.startsWith("<!--") || trimmed.startsWith("<?")) {
            addStyle(SpanStyle(color = colors.comment), 0, line.length)
            return
        }
        XML_TAG_REGEX.findAll(line).forEach { m ->
            addStyle(
                SpanStyle(color = colors.keyword, fontWeight = FontWeight.SemiBold),
                m.range.first,
                m.range.last + 1,
            )
        }
        XML_ATTR_REGEX.findAll(line).forEach { m ->
            val grp = m.groups[1] ?: return@forEach
            addStyle(SpanStyle(color = colors.type), grp.range.first, grp.range.last + 1)
        }
        STRING_REGEX.findAll(line).forEach { m ->
            addStyle(SpanStyle(color = colors.stringLiteral), m.range.first, m.range.last + 1)
        }
    }

    private fun AnnotatedString.Builder.highlightResourceLine(
        line: String,
        colors: SyntaxHighlightColors,
    ) {
        NUMBER_REGEX.findAll(line).forEach { m ->
            addStyle(SpanStyle(color = colors.number), m.range.first, m.range.last + 1)
        }
        STRING_REGEX.findAll(line).forEach { m ->
            addStyle(SpanStyle(color = colors.stringLiteral), m.range.first, m.range.last + 1)
        }
    }

    private fun AnnotatedString.Builder.highlightJavaLine(
        line: String,
        colors: SyntaxHighlightColors,
    ) {
        val trimmed = line.trimStart()
        if (trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("*") || trimmed.startsWith("*/")) {
            addStyle(SpanStyle(color = colors.comment), 0, line.length)
            return
        }

        val inlineCommentIdx = findInlineCommentIndex(line)
        val codeEnd = if (inlineCommentIdx >= 0) inlineCommentIdx else line.length
        if (inlineCommentIdx >= 0) {
            addStyle(SpanStyle(color = colors.comment), inlineCommentIdx, line.length)
        }

        val codeSlice = line.substring(0, codeEnd)

        WORD_REGEX.findAll(codeSlice).forEach { match ->
            val word = match.value
            when {
                word in JAVA_KEYWORDS -> addStyle(
                    SpanStyle(color = colors.keyword, fontWeight = FontWeight.SemiBold),
                    match.range.first,
                    match.range.last + 1,
                )
                word.firstOrNull()?.isUpperCase() == true -> addStyle(
                    SpanStyle(color = colors.type),
                    match.range.first,
                    match.range.last + 1,
                )
            }
        }

        // Annotations
        val annIdx = codeSlice.indexOf('@')
        if (annIdx >= 0 && trimmed.startsWith("@")) {
            addStyle(SpanStyle(color = colors.annotation), annIdx, codeEnd)
        }

        NUMBER_REGEX.findAll(codeSlice).forEach { m ->
            addStyle(SpanStyle(color = colors.number), m.range.first, m.range.last + 1)
        }

        STRING_REGEX.findAll(codeSlice).forEach { m ->
            addStyle(SpanStyle(color = colors.stringLiteral), m.range.first, m.range.last + 1)
        }
    }

    private fun AnnotatedString.Builder.highlightSmaliLine(
        line: String,
        colors: SyntaxHighlightColors,
    ) {
        val trimmed = line.trimStart()
        if (trimmed.startsWith("#")) {
            addStyle(SpanStyle(color = colors.comment), 0, line.length)
            return
        }

        val commentIdx = line.indexOf('#')
        val codeEnd = if (commentIdx >= 0) commentIdx else line.length
        if (commentIdx >= 0) {
            addStyle(SpanStyle(color = colors.comment), commentIdx, line.length)
        }

        val codeSlice = line.substring(0, codeEnd)

        SMALI_DIRECTIVE_REGEX.findAll(codeSlice).forEach { m ->
            addStyle(
                SpanStyle(color = colors.keyword, fontWeight = FontWeight.SemiBold),
                m.range.first,
                m.range.last + 1,
            )
        }

        SMALI_OPCODE_REGEX.find(codeSlice)?.groups?.get(1)?.let { grp ->
            addStyle(
                SpanStyle(color = colors.opcode, fontWeight = FontWeight.Medium),
                grp.range.first,
                grp.range.last + 1,
            )
        }

        SMALI_REGISTER_REGEX.findAll(codeSlice).forEach { m ->
            addStyle(SpanStyle(color = colors.register), m.range.first, m.range.last + 1)
        }

        NUMBER_REGEX.findAll(codeSlice).forEach { m ->
            addStyle(SpanStyle(color = colors.number), m.range.first, m.range.last + 1)
        }

        STRING_REGEX.findAll(codeSlice).forEach { m ->
            addStyle(SpanStyle(color = colors.stringLiteral), m.range.first, m.range.last + 1)
        }
    }

    private fun findInlineCommentIndex(line: String): Int {
        var inString = false
        var i = 0
        while (i < line.length - 1) {
            val ch = line[i]
            if (ch == '"' && (i == 0 || line[i - 1] != '\\')) {
                inString = !inString
            } else if (!inString && ch == '/' && (line[i + 1] == '/' || line[i + 1] == '*')) {
                return i
            }
            i++
        }
        return -1
    }
}
