package com.example.core.security

import com.example.core.common.AppError
import com.example.core.model.SecurityLimitPreset
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class SafePathValidatorTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    @Test
    fun `resolves valid nested relative path inside root`() {
        val root = tempFolder.newFolder("workspace")
        val result = SafePathValidator.resolveSafeChild(root, "res/layout/activity_main.xml")

        assertTrue(result.isSuccess)
        val resolved = result.getOrNull()!!
        assertTrue(resolved.canonicalPath.startsWith(root.canonicalPath + File.separator))
        assertEquals("activity_main.xml", resolved.name)
    }

    @Test
    fun `rejects zip-slip parent traversal segments`() {
        val root = tempFolder.newFolder("workspace_traversal")
        val result = SafePathValidator.resolveSafeChild(root, "../../etc/passwd")

        assertTrue(result.isFailure)
        assertEquals(AppError.Category.INVALID_INPUT, result.errorOrNull()?.category)
    }

    @Test
    fun `rejects nested dot-dot traversal after valid prefix`() {
        val root = tempFolder.newFolder("workspace_nested_traversal")
        val result = SafePathValidator.resolveSafeChild(root, "assets/../../escape.txt")

        assertTrue(result.isFailure)
        assertEquals(AppError.Category.INVALID_INPUT, result.errorOrNull()?.category)
    }

    @Test
    fun `rejects absolute paths and backslashes`() {
        val root = tempFolder.newFolder("workspace_abs")

        val unixAbs = SafePathValidator.resolveSafeChild(root, "/data/local/tmp/evil")
        val winAbs = SafePathValidator.resolveSafeChild(root, "C:\\Windows\\system32")
        val backslash = SafePathValidator.resolveSafeChild(root, "classes\\..\\evil.dex")

        assertTrue(unixAbs.isFailure)
        assertTrue(winAbs.isFailure)
        assertTrue(backslash.isFailure)
    }

    @Test
    fun `rejects null bytes and control characters`() {
        val root = tempFolder.newFolder("workspace_ctrl")
        val nullByte = SafePathValidator.resolveSafeChild(root, "AndroidManifest.xml\u0000.txt")
        val newline = SafePathValidator.resolveSafeChild(root, "res/\nmalicious.xml")

        assertTrue(nullByte.isFailure)
        assertTrue(newline.isFailure)
    }

    @Test
    fun `rejects excessive path length and directory depth`() {
        val root = tempFolder.newFolder("workspace_limits")
        val tightLimits = SecurityLimits(maxEntryPathLength = 24, maxDirectoryDepth = 3)

        val tooLong = SafePathValidator.resolveSafeChild(root, "a/very/long/path/that/exceeds/limit.txt", tightLimits)
        val tooDeep = SafePathValidator.resolveSafeChild(root, "a/b/c/d/file.txt", tightLimits)

        assertEquals(AppError.Category.RESOURCE_LIMIT_EXCEEDED, tooLong.errorOrNull()?.category)
        assertEquals(AppError.Category.RESOURCE_LIMIT_EXCEEDED, tooDeep.errorOrNull()?.category)
    }

    @Test
    fun `sanitizeProjectSegment accepts safe alphanumeric ids and rejects traversal`() {
        assertTrue(SafePathValidator.sanitizeProjectSegment("proj_2026-01").isSuccess)
        assertTrue(SafePathValidator.sanitizeProjectSegment("../escape").isFailure)
        assertTrue(SafePathValidator.sanitizeProjectSegment("a/b").isFailure)
        assertTrue(SafePathValidator.sanitizeProjectSegment("   ").isFailure)
    }

    @Test
    fun `security limits enforce apk size and extraction caps across presets`() {
        val conservative = SecurityLimits.fromPreset(SecurityLimitPreset.CONSERVATIVE)
        assertTrue(conservative.validateApkSize(50L * 1024L * 1024L).isSuccess)
        assertEquals(
            AppError.Category.RESOURCE_LIMIT_EXCEEDED,
            conservative.validateApkSize(150L * 1024L * 1024L).errorOrNull()?.category,
        )
        assertEquals(
            AppError.Category.INVALID_INPUT,
            conservative.validateApkSize(0L).errorOrNull()?.category,
        )
        assertEquals(
            AppError.Category.RESOURCE_LIMIT_EXCEEDED,
            conservative.validateExtractionBudget(entryCount = 20_000, totalExtractedBytes = 1024L).errorOrNull()?.category,
        )
    }
}
