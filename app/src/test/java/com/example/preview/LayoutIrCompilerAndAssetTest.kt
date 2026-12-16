package com.example.preview

import android.content.Context
import android.graphics.Bitmap
import androidx.test.core.app.ApplicationProvider
import com.example.core.common.AppResult
import com.example.core.common.DispatcherProvider
import com.example.core.model.ProjectId
import com.example.core.storage.WorkspaceStorageManager
import com.example.decompiler.DecodedResourceEntry
import com.example.decompiler.DecodedResourceType
import com.example.decompiler.DecompiledClassRecord
import com.example.extraction.ArtifactExtractionStatus
import com.example.extraction.DecodedApplicationInfo
import com.example.extraction.DecodedComponentInfo
import com.example.extraction.DecodedIntentFilter
import com.example.extraction.DecodedManifestDocument
import com.example.extraction.ExtractedArtifactCategory
import com.example.extraction.ExtractedArtifactRecord
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File
import java.io.FileOutputStream

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class LayoutIrCompilerAndAssetTest {

    private lateinit var storageManager: WorkspaceStorageManager
    private val projectId = "preview_unit_proj"

    private val dispatchers = object : DispatcherProvider {
        override val main: CoroutineDispatcher = Dispatchers.Main
        override val io: CoroutineDispatcher = Dispatchers.IO
        override val default: CoroutineDispatcher = Dispatchers.Default
    }

    @Before
    fun setUp() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        storageManager = WorkspaceStorageManager(context)
        storageManager.clearAllWorkspaces()
    }

    @After
    fun tearDown() {
        storageManager.clearAllWorkspaces()
    }

    private fun writeProjectFile(relPath: String, content: String): File {
        val dir = (storageManager.resolveProjectWorkingDirectory(projectId) as AppResult.Success).value
        val target = File(dir, relPath)
        target.parentFile?.mkdirs()
        target.writeText(content, Charsets.UTF_8)
        return target
    }

    private fun writePngFile(relPath: String, width: Int, height: Int): File {
        val dir = (storageManager.resolveProjectWorkingDirectory(projectId) as AppResult.Success).value
        val target = File(dir, relPath)
        target.parentFile?.mkdirs()
        val bmp = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        FileOutputStream(target).use { out ->
            bmp.compress(Bitmap.CompressFormat.PNG, 90, out)
        }
        bmp.recycle()
        return target
    }

    private fun artifact(archivePath: String, relOut: String, cat: ExtractedArtifactCategory = ExtractedArtifactCategory.RESOURCE) =
        ExtractedArtifactRecord(
            artifactId = "art_${archivePath.hashCode()}",
            projectId = ProjectId(projectId),
            extractionVersion = 1,
            category = cat,
            subcategory = "test",
            originalEntryPath = archivePath,
            safeRelativeOutputPath = relOut,
            byteSize = 512L,
            sha256Hex = "aa",
            extractionStatus = ArtifactExtractionStatus.EXTRACTED,
            decoderStatus = "DECODED",
            createdAtEpochMs = 1L,
        )

    @Test
    fun `discovers manifest screens via static code ref and naming inference plus unlinked layouts`() = runBlocking {
        writeProjectFile(
            "extracted/v1/res/layout/activity_main.xml",
            """<LinearLayout xmlns:android="http://schemas.android.com/apk/res/android"><TextView android:text="Home"/></LinearLayout>""",
        )
        writeProjectFile(
            "extracted/v1/res/layout/activity_settings.xml",
            """<LinearLayout xmlns:android="http://schemas.android.com/apk/res/android"><TextView android:text="Settings"/></LinearLayout>""",
        )
        writeProjectFile(
            "extracted/v1/res/layout/item_row.xml",
            """<TextView xmlns:android="http://schemas.android.com/apk/res/android" android:text="Row"/>""",
        )
        writeProjectFile(
            "decompiled/c1/MainActivity.java",
            """
            public class MainActivity {
                protected void onCreate() {
                    setContentView(0x7f0e0001);
                    startActivity(SettingsActivity.class);
                }
            }
            """.trimIndent(),
        )

        val manifest = DecodedManifestDocument(
            packageName = "com.demo",
            versionName = "1.0",
            versionCode = 1L,
            minSdkVersion = 24,
            targetSdkVersion = 36,
            compileSdkVersion = 36,
            sharedUserId = null,
            splitName = null,
            application = DecodedApplicationInfo(label = "Demo"),
            permissions = emptyList(),
            customPermissions = emptyList(),
            usesFeatures = emptyList(),
            activities = listOf(
                DecodedComponentInfo(
                    type = "activity",
                    name = ".MainActivity",
                    intentFilters = listOf(
                        DecodedIntentFilter(
                            actions = listOf("android.intent.action.MAIN"),
                            categories = listOf("android.intent.category.LAUNCHER"),
                            dataSchemes = emptyList(),
                            dataHosts = emptyList(),
                            dataMimeTypes = emptyList(),
                        ),
                    ),
                ),
                DecodedComponentInfo(
                    type = "activity",
                    name = "com.demo.SettingsActivity",
                ),
            ),
            services = emptyList(),
            receivers = emptyList(),
            providers = emptyList(),
            metaData = emptyList(),
            unknownElements = emptyList(),
            unknownManifestAttributes = emptyMap(),
            warnings = emptyList(),
            limitations = emptyList(),
        )

        val classes = listOf(
            DecompiledClassRecord(
                stableId = "cls_main",
                projectId = ProjectId(projectId),
                jobId = "job_1",
                dexFileName = "classes.dex",
                descriptor = "Lcom/demo/MainActivity;",
                displayName = "com.demo.MainActivity",
                mappedDisplayName = null,
                packageName = "com.demo",
                accessFlags = 1,
                accessSummary = "public",
                superClassDescriptor = "Landroid/app/Activity;",
                interfaceDescriptors = emptyList(),
                sourceFileName = "MainActivity.java",
                isObfuscatedHeuristic = false,
                hasLineNumbers = true,
                isPartialOrApproximate = false,
                methodCount = 1,
                fieldCount = 0,
                javaRelativePath = "decompiled/c1/MainActivity.java",
                smaliRelativePath = "decompiled/c1/MainActivity.smali",
            ),
        )

        val resources = listOf(
            DecodedResourceEntry(
                entryId = "res_layout_main",
                projectId = ProjectId(projectId),
                jobId = "job_1",
                resourceIdHex = "0x7f0e0001",
                packageName = "com.demo",
                typeName = "layout",
                entryName = "activity_main",
                resourceCategory = DecodedResourceType.XML_FILE,
                configQualifier = "default",
                valuePreview = "res/layout/activity_main.xml",
                rawValueType = "TYPE_STRING",
                isUnknownOrUnsupported = false,
                decodedXmlRelativePath = "extracted/v1/res/layout/activity_main.xml",
                sourceRelativePath = "extracted/v1/resources/resources.arsc",
            ),
        )

        val artifacts = listOf(
            artifact("res/layout/activity_main.xml", "extracted/v1/res/layout/activity_main.xml"),
            artifact("res/layout/activity_settings.xml", "extracted/v1/res/layout/activity_settings.xml"),
            artifact("res/layout/item_row.xml", "extracted/v1/res/layout/item_row.xml"),
        )

        val engine = ScreenDiscoveryEngine(storageManager, dispatchers)
        val screens = engine.discoverScreens(
            projectId = ProjectId(projectId),
            decodedManifest = manifest,
            extractedArtifacts = artifacts,
            classes = classes,
            resources = resources,
            catalog = null,
        )

        val mainScreen = screens.first { it.screenId == "screen_act_com_demo_MainActivity" }
        assertTrue(mainScreen.isLauncherActivity)
        assertEquals(ScreenLinkConfidence.HIGH, mainScreen.confidence)
        assertTrue(mainScreen.evidenceSources.contains(PreviewEvidenceSource.STATIC_CODE_REFERENCE))
        assertTrue(mainScreen.linkedTargetScreenIds.contains("screen_act_com_demo_SettingsActivity"))

        val settingsScreen = screens.first { it.screenId == "screen_act_com_demo_SettingsActivity" }
        assertEquals(ScreenLinkConfidence.INFERRED, settingsScreen.confidence)
        assertTrue(settingsScreen.evidenceSources.contains(PreviewEvidenceSource.INFERRED_RELATIONSHIP))

        assertTrue(screens.any { it.sourceType == PreviewScreenSourceType.LAYOUT_XML_ONLY && it.layoutName == "item_row" })
    }

    @Test
    fun `compiles widgets, drawables, bounded raster bitmaps, includes, and isolates unsupported views`() {
        writePngFile("extracted/v1/res/drawable-xxhdpi/hero_banner.png", 1200, 900)
        writeProjectFile(
            "extracted/v1/res/drawable/bg_card.xml",
            """
            <shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle">
                <solid android:color="#FF1E293B" />
                <corners android:radius="12dp" />
                <stroke android:width="2dp" android:color="#FF38BDF8" />
            </shape>
            """.trimIndent(),
        )
        writeProjectFile(
            "extracted/v1/res/drawable/ic_star.xml",
            """
            <vector xmlns:android="http://schemas.android.com/apk/res/android"
                android:width="24dp" android:height="24dp"
                android:viewportWidth="24" android:viewportHeight="24">
                <path android:fillColor="#FFFACC15" android:pathData="M12,2 L15,9 L22,9 L17,14 L19,21 L12,17 L5,21 L7,14 L2,9 L9,9 Z" />
            </vector>
            """.trimIndent(),
        )
        writeProjectFile(
            "extracted/v1/res/layout/include_footer.xml",
            """
            <TextView xmlns:android="http://schemas.android.com/apk/res/android"
                android:id="@+id/footer_label"
                android:text="Included Footer" />
            """.trimIndent(),
        )
        writeProjectFile(
            "extracted/v1/res/layout/activity_main.xml",
            """
            <LinearLayout xmlns:android="http://schemas.android.com/apk/res/android"
                xmlns:app="http://schemas.android.com/apk/res-auto"
                android:id="@+id/root_col"
                android:orientation="vertical"
                android:background="@drawable/bg_card"
                android:padding="12dp">
                <TextView
                    android:id="@+id/title_view"
                    android:text="@string/title"
                    android:textStyle="bold" />
                <ImageView
                    android:id="@+id/banner_img"
                    android:src="@drawable/hero_banner" />
                <ImageView
                    android:id="@+id/star_img"
                    android:src="@drawable/ic_star" />
                <WebView
                    android:id="@+id/web_preview" />
                <com.custom.ChartView
                    android:id="@+id/custom_chart" />
                <Button
                    android:id="@+id/next_btn"
                    android:text="Continue" />
                <include layout="@layout/include_footer" />
            </LinearLayout>
            """.trimIndent(),
        )

        val resources = listOf(
            DecodedResourceEntry(
                entryId = "r1",
                projectId = ProjectId(projectId),
                jobId = "j1",
                resourceIdHex = "0x7f0a0001",
                packageName = "com.demo",
                typeName = "string",
                entryName = "title",
                resourceCategory = DecodedResourceType.STRING,
                configQualifier = "default",
                valuePreview = "Inspector Title",
                rawValueType = "TYPE_STRING",
                isUnknownOrUnsupported = false,
                decodedXmlRelativePath = null,
                sourceRelativePath = "extracted/v1/resources/resources.arsc",
            ),
        )
        val artifacts = listOf(
            artifact("res/layout/activity_main.xml", "extracted/v1/res/layout/activity_main.xml"),
            artifact("res/layout/include_footer.xml", "extracted/v1/res/layout/include_footer.xml"),
            artifact("res/drawable/bg_card.xml", "extracted/v1/res/drawable/bg_card.xml"),
            artifact("res/drawable/ic_star.xml", "extracted/v1/res/drawable/ic_star.xml"),
            artifact("res/drawable-xxhdpi/hero_banner.png", "extracted/v1/res/drawable-xxhdpi/hero_banner.png"),
        )
        val resolver = QualifierResourceResolver(resources, artifacts)
        val compiler = LayoutIrCompiler(storageManager, SafePreviewAssetLoader(storageManager))

        val screen = DiscoveredPreviewScreen(
            screenId = "screen_main",
            displayTitle = "MainActivity",
            subtitle = "com.demo.MainActivity -> res/layout/activity_main.xml",
            sourceType = PreviewScreenSourceType.MANIFEST_LINKED,
            activityClassName = "com.demo.MainActivity",
            layoutName = "activity_main",
            layoutArtifactPath = "extracted/v1/res/layout/activity_main.xml",
            confidence = ScreenLinkConfidence.HIGH,
            evidenceSources = listOf(PreviewEvidenceSource.DECODED_XML_LAYOUT),
            evidenceDetail = "Static match",
            linkedTargetScreenIds = listOf("screen_settings"),
        )
        val targetScreen = screen.copy(screenId = "screen_settings", displayTitle = "SettingsActivity")

        val bundle = compiler.compileLayout(
            projectIdValue = projectId,
            screen = screen,
            profile = DevicePreviewProfile(densityBucket = PreviewDensityBucket.XXHDPI),
            resolver = resolver,
            allScreens = listOf(screen, targetScreen),
        )

        assertNull(bundle.parseErrorMessage)
        val root = bundle.rootNode!!
        assertEquals(PreviewWidgetKind.LINEAR_LAYOUT, root.widgetKind)

        // Check resolved string, raster bitmap downsampling (<= 512px), shape & vector parsing
        val titleNode = bundle.nodeIndex.values.first { it.idAttribute == "@+id/title_view" }
        assertEquals("Inspector Title", titleNode.text)

        val bannerAsset = bundle.assets.values.filterIsInstance<PreviewAsset.Raster>().first()
        assertTrue(bannerAsset.bitmap.width <= 512 && bannerAsset.bitmap.height <= 512)

        val shapeAsset = bundle.assets.values.filterIsInstance<PreviewAsset.Shape>().first()
        assertEquals(0xFF1E293BL, shapeAsset.fillColorArgb)

        val vectorAsset = bundle.assets.values.filterIsInstance<PreviewAsset.Vector>().first()
        assertEquals(1, vectorAsset.paths.size)

        // Check unsupported views isolated while siblings survive
        val unsupported = bundle.nodeIndex.values.filter { it.widgetKind == PreviewWidgetKind.UNSUPPORTED }
        assertEquals(2, unsupported.size)
        assertTrue(bundle.diagnostics.any { it.code == "UNSUPPORTED_WIDGET" })

        val btn = bundle.nodeIndex.values.first { it.idAttribute == "@+id/next_btn" }
        assertNotNull(btn.inferredNavigation)
        assertEquals("screen_settings", btn.inferredNavigation?.targetScreenId)

        // Check included child layout inlined cleanly
        assertTrue(bundle.nodeIndex.values.any { it.idAttribute == "@+id/footer_label" && it.text == "Included Footer" })
    }

    @Test
    fun `handles malformed layout XML safely while preserving raw XML and partial tree`() {
        val brokenXml = """
            <LinearLayout xmlns:android="http://schemas.android.com/apk/res/android">
                <TextView android:id="@+id/partial_text" android:text="Visible Before Error" />
                <Button android:text="Unclosed
        """.trimIndent()
        writeProjectFile("extracted/v1/res/layout/broken.xml", brokenXml)

        val compiler = LayoutIrCompiler(storageManager, SafePreviewAssetLoader(storageManager))
        val screen = DiscoveredPreviewScreen(
            screenId = "screen_broken",
            displayTitle = "broken.xml",
            subtitle = "res/layout/broken.xml",
            sourceType = PreviewScreenSourceType.LAYOUT_XML_ONLY,
            layoutName = "broken",
            layoutArtifactPath = "extracted/v1/res/layout/broken.xml",
            confidence = ScreenLinkConfidence.HIGH,
            evidenceSources = listOf(PreviewEvidenceSource.DECODED_XML_LAYOUT),
            evidenceDetail = "Direct",
        )
        val resolver = QualifierResourceResolver(
            resources = emptyList(),
            extractedArtifacts = listOf(artifact("res/layout/broken.xml", "extracted/v1/res/layout/broken.xml")),
        )

        val bundle = compiler.compileLayout(
            projectIdValue = projectId,
            screen = screen,
            profile = DevicePreviewProfile(),
            resolver = resolver,
            allScreens = listOf(screen),
        )

        assertEquals(brokenXml, bundle.rawXmlText)
        assertTrue(bundle.diagnostics.any { it.code == "PARTIAL_MALFORMED_XML" || it.code == "MALFORMED_LAYOUT_XML" })
        // Partial child before syntax error was still recovered cleanly
        assertTrue(bundle.nodeIndex.values.any { it.idAttribute == "@+id/partial_text" })
    }
}
