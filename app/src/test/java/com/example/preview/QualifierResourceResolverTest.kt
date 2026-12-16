package com.example.preview

import com.example.core.model.ProjectId
import com.example.decompiler.DecodedResourceEntry
import com.example.decompiler.DecodedResourceType
import com.example.extraction.ArtifactExtractionStatus
import com.example.extraction.ExtractedArtifactCategory
import com.example.extraction.ExtractedArtifactRecord
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class QualifierResourceResolverTest {

    private fun resEntry(
        id: String,
        type: String,
        name: String,
        qualifier: String,
        preview: String,
        cat: DecodedResourceType = DecodedResourceType.STRING,
    ) = DecodedResourceEntry(
        entryId = "${type}_${name}_${qualifier}_$id",
        projectId = ProjectId("proj_1"),
        jobId = "job_1",
        resourceIdHex = id,
        packageName = "com.demo",
        typeName = type,
        entryName = name,
        resourceCategory = cat,
        configQualifier = qualifier,
        valuePreview = preview,
        rawValueType = "TYPE_STRING",
        isUnknownOrUnsupported = false,
        decodedXmlRelativePath = null,
        sourceRelativePath = "extracted/v1/resources/resources.arsc",
    )

    private fun resArtifact(
        archivePath: String,
    ) = ExtractedArtifactRecord(
        artifactId = "art_${archivePath.hashCode()}",
        projectId = ProjectId("proj_1"),
        extractionVersion = 1,
        category = ExtractedArtifactCategory.RESOURCE,
        subcategory = "res",
        originalEntryPath = archivePath,
        safeRelativeOutputPath = "extracted/v1/$archivePath",
        byteSize = 256L,
        sha256Hex = "00",
        extractionStatus = ArtifactExtractionStatus.EXTRACTED,
        decoderStatus = "OK",
        createdAtEpochMs = 1L,
    )

    @Test
    fun `selects locale, orientation, density, and API-filtered resources accurately`() {
        val resources = listOf(
            resEntry("0x7f0a0001", "string", "greeting", "default", "Hello"),
            resEntry("0x7f0a0001", "string", "greeting", "fr", "Bonjour"),
            resEntry("0x7f0a0001", "string", "greeting", "fr-land", "Bonjour Paysage"),
            resEntry("0x7f0b0001", "color", "brand", "default", "#FF112233", DecodedResourceType.COLOR),
            resEntry("0x7f0b0001", "color", "brand", "v31", "#FF665544", DecodedResourceType.COLOR),
            resEntry("0x7f0c0001", "dimen", "card_pad", "default", "12dp", DecodedResourceType.DIMENSION),
            resEntry("0x7f0c0001", "dimen", "card_pad", "sw600dp", "24dp", DecodedResourceType.DIMENSION),
        )
        val artifacts = listOf(
            resArtifact("res/drawable-mdpi/ic_logo.png"),
            resArtifact("res/drawable-xxhdpi/ic_logo.png"),
            resArtifact("res/layout/activity_main.xml"),
            resArtifact("res/layout-land/activity_main.xml"),
        )
        val resolver = QualifierResourceResolver(resources, artifacts)

        // Compact portrait phone API 26
        val phoneDefault = DevicePreviewProfile(
            sizeCategory = PreviewSizeCategory.COMPACT,
            orientation = PreviewOrientation.PORTRAIT,
            densityBucket = PreviewDensityBucket.MDPI,
            apiLevelProfile = PreviewApiProfile.API_26,
            localeTag = "default",
        )
        assertEquals("Hello", resolver.resolveAttribute("@string/greeting", phoneDefault).resolvedText)
        assertEquals("#FF112233", resolver.resolveAttribute("@color/brand", phoneDefault).resolvedText)
        assertEquals("12dp", resolver.resolveAttribute("@dimen/card_pad", phoneDefault).resolvedText)
        assertEquals(
            "extracted/v1/res/drawable-mdpi/ic_logo.png",
            resolver.resolveAttribute("@drawable/ic_logo", phoneDefault).resolvedAssetPath,
        )
        assertEquals(
            "extracted/v1/res/layout/activity_main.xml",
            resolver.selectBestLayoutVariant("extracted/v1/res/layout/activity_main.xml", phoneDefault)?.safeRelativePath,
        )

        // Expanded French landscape tablet at API 35 and xxhdpi
        val tabletFrLand = DevicePreviewProfile(
            sizeCategory = PreviewSizeCategory.EXPANDED,
            viewportWidthDp = PreviewSizeCategory.EXPANDED.defaultWidthDp,
            viewportHeightDp = PreviewSizeCategory.EXPANDED.defaultHeightDp,
            orientation = PreviewOrientation.LANDSCAPE,
            densityBucket = PreviewDensityBucket.XXHDPI,
            apiLevelProfile = PreviewApiProfile.API_35,
            localeTag = "fr",
        )
        assertEquals("Bonjour Paysage", resolver.resolveAttribute("@string/greeting", tabletFrLand).resolvedText)
        assertEquals("#FF665544", resolver.resolveAttribute("@color/brand", tabletFrLand).resolvedText)
        assertEquals("24dp", resolver.resolveAttribute("@dimen/card_pad", tabletFrLand).resolvedText)
        assertEquals(
            "extracted/v1/res/drawable-xxhdpi/ic_logo.png",
            resolver.resolveAttribute("@drawable/ic_logo", tabletFrLand).resolvedAssetPath,
        )
        assertEquals(
            "extracted/v1/res/layout-land/activity_main.xml",
            resolver.selectBestLayoutVariant("extracted/v1/res/layout/activity_main.xml", tabletFrLand)?.safeRelativePath,
        )
    }

    @Test
    fun `guards against cyclic references, missing resources, and lists available locales`() {
        val resources = listOf(
            resEntry("0x7f0a0010", "string", "loop_a", "default", "@string/loop_b"),
            resEntry("0x7f0a0011", "string", "loop_b", "default", "@string/loop_a"),
            resEntry("0x7f0a0012", "string", "ok", "es", "Hola"),
        )
        val resolver = QualifierResourceResolver(resources, emptyList())
        val profile = DevicePreviewProfile()

        val cycleResult = resolver.resolveAttribute("@string/loop_a", profile)
        assertEquals(PreviewEvidenceSource.UNSUPPORTED_OR_UNKNOWN, cycleResult.evidenceSource)

        val missingResult = resolver.resolveAttribute("@drawable/nonexistent_icon", profile)
        assertTrue(missingResult.isMissing)
        assertEquals(PreviewEvidenceSource.UNSUPPORTED_OR_UNKNOWN, missingResult.evidenceSource)

        val validResult = resolver.resolveAttribute("@string/ok", profile.copy(localeTag = "es"))
        assertFalse(validResult.isMissing)
        assertEquals("Hola", validResult.resolvedText)

        assertTrue(resolver.availableLocales().containsAll(listOf("default", "es")))
    }

    @Test
    fun `parses hex colors, framework colors, and dimension units cleanly`() {
        val resolver = QualifierResourceResolver(emptyList(), emptyList())
        assertEquals(0xFF112233L, QualifierResourceResolver.parseColorLiteral("#112233"))
        assertEquals(0x80112233L, QualifierResourceResolver.parseColorLiteral("#80112233"))
        assertEquals(
            0xFFFFFFFFL,
            resolver.resolveAttribute("@android:color/white", DevicePreviewProfile()).resolvedColorArgb,
        )
        assertEquals(16f, QualifierResourceResolver.parseDimension("16dp")?.first ?: 0f, 0.01f)
        assertEquals(24f, QualifierResourceResolver.parseDimension("48px")?.first ?: 0f, 0.01f)
        assertEquals(18f, QualifierResourceResolver.parseDimension("18sp")?.second ?: 0f, 0.01f)
    }
}
