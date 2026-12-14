package com.example.apk

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.zip.Deflater
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/**
 * Programmatically generates realistic binary AndroidManifest.xml (AXML), resources.arsc,
 * DEX headers, and .apk/.apks/.xapk test fixtures strictly for offline static validation tests.
 * Fixtures are NEVER installed or executed.
 */
object ApkFixtureBuilder {

    private const val RES_STRING_POOL_TYPE: Short = 0x0001
    private const val RES_TABLE_TYPE: Short = 0x0002
    private const val RES_XML_TYPE: Short = 0x0003
    private const val RES_XML_RESOURCE_MAP_TYPE: Short = 0x0180
    private const val RES_XML_START_ELEMENT_TYPE: Short = 0x0102
    private const val RES_XML_END_ELEMENT_TYPE: Short = 0x0103
    private const val RES_TABLE_PACKAGE_TYPE: Short = 0x0200
    private const val RES_TABLE_TYPE_TYPE: Short = 0x0201

    private const val ATTR_LABEL = 0x01010001
    private const val ATTR_MIN_SDK_VERSION = 0x0101020c
    private const val ATTR_VERSION_CODE = 0x0101021b
    private const val ATTR_VERSION_NAME = 0x0101021c
    private const val ATTR_TARGET_SDK_VERSION = 0x01010270
    private const val ATTR_IS_SPLIT_REQUIRED = 0x01010549

    private const val TYPE_REFERENCE: Byte = 0x01
    private const val TYPE_STRING: Byte = 0x03
    private const val TYPE_INT_DEC: Byte = 0x10
    private const val TYPE_INT_BOOLEAN: Byte = 0x12

    fun validDexBytes(): ByteArray = byteArrayOf(
        0x64, 0x65, 0x78, 0x0A, 0x30, 0x33, 0x35, 0x00,
        0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08,
    )

    fun minimalResourcesArsc(labelString: String = "Demo App"): ByteArray {
        val globalPool = buildUtf8StringPool(listOf(labelString))

        // Build ResTable_type chunk (typeId = 1, entryCount = 1 -> resource 0x7f010000)
        val typeHeaderSize = 20
        val entryTableSize = 4 // 1 entry offset (0)
        val entryDataSize = 16 // ResTable_entry (8) + Res_value (8)
        val typeChunkSize = typeHeaderSize + entryTableSize + entryDataSize
        val typeBuf = ByteBuffer.allocate(typeChunkSize).order(ByteOrder.LITTLE_ENDIAN)
        typeBuf.putShort(RES_TABLE_TYPE_TYPE)
        typeBuf.putShort(typeHeaderSize.toShort())
        typeBuf.putInt(typeChunkSize)
        typeBuf.put(1.toByte()) // typeId = 1
        typeBuf.put(0.toByte())
        typeBuf.putShort(0)
        typeBuf.putInt(1) // entryCount = 1
        typeBuf.putInt(typeHeaderSize + entryTableSize) // entriesStart
        typeBuf.putInt(0) // entry[0] relative offset = 0
        // ResTable_entry
        typeBuf.putShort(8) // size
        typeBuf.putShort(0) // flags (simple entry)
        typeBuf.putInt(0) // key index
        // Res_value
        typeBuf.putShort(8) // size
        typeBuf.put(0) // res0
        typeBuf.put(TYPE_STRING) // dataType = string
        typeBuf.putInt(0) // global string pool index 0

        val typeChunk = typeBuf.array()

        // ResTable_package header (minimal 288 bytes standard, or compact 20 bytes)
        val pkgHeaderSize = 20
        val pkgChunkSize = pkgHeaderSize + typeChunk.size
        val pkgBuf = ByteBuffer.allocate(pkgChunkSize).order(ByteOrder.LITTLE_ENDIAN)
        pkgBuf.putShort(RES_TABLE_PACKAGE_TYPE)
        pkgBuf.putShort(pkgHeaderSize.toShort())
        pkgBuf.putInt(pkgChunkSize)
        pkgBuf.putInt(0x7f) // packageId = 0x7f
        pkgBuf.putInt(0)
        pkgBuf.putInt(0)
        pkgBuf.put(typeChunk)
        val pkgChunk = pkgBuf.array()

        val rootHeaderSize = 12
        val rootSize = rootHeaderSize + globalPool.size + pkgChunk.size
        val rootBuf = ByteBuffer.allocate(rootSize).order(ByteOrder.LITTLE_ENDIAN)
        rootBuf.putShort(RES_TABLE_TYPE)
        rootBuf.putShort(rootHeaderSize.toShort())
        rootBuf.putInt(rootSize)
        rootBuf.putInt(1) // packageCount
        rootBuf.put(globalPool)
        rootBuf.put(pkgChunk)
        return rootBuf.array()
    }

    fun buildBinaryManifest(
        packageName: String? = "com.example.fixture",
        versionName: String? = "1.2.3",
        versionCode: Int? = 42,
        minSdk: Int? = 24,
        targetSdk: Int? = 36,
        appLabel: String? = "Fixture App",
        appLabelResourceId: Int? = null,
        splitName: String? = null,
        isSplitRequired: Boolean = false,
    ): ByteArray {
        val strings = ArrayList<String>()
        val resIds = ArrayList<Int>()

        fun addAttrName(name: String, resId: Int): Int {
            val idx = strings.size
            strings.add(name)
            resIds.add(resId)
            return idx
        }

        val idxVersionCode = addAttrName("versionCode", ATTR_VERSION_CODE)
        val idxVersionName = addAttrName("versionName", ATTR_VERSION_NAME)
        val idxMinSdk = addAttrName("minSdkVersion", ATTR_MIN_SDK_VERSION)
        val idxTargetSdk = addAttrName("targetSdkVersion", ATTR_TARGET_SDK_VERSION)
        val idxLabel = addAttrName("label", ATTR_LABEL)
        val idxIsSplitRequired = addAttrName("isSplitRequired", ATTR_IS_SPLIT_REQUIRED)

        fun addPlainString(value: String): Int {
            val existing = strings.indexOf(value)
            if (existing >= 0) return existing
            strings.add(value)
            return strings.lastIndex
        }

        val idxManifestTag = addPlainString("manifest")
        val idxUsesSdkTag = addPlainString("uses-sdk")
        val idxAppTag = addPlainString("application")
        val idxPackageAttr = addPlainString("package")
        val idxSplitAttr = addPlainString("split")
        val idxAndroidNs = addPlainString("http://schemas.android.com/apk/res/android")

        val manifestAttrs = ArrayList<AxmlAttr>()
        if (packageName != null) {
            val vIdx = addPlainString(packageName)
            manifestAttrs.add(AxmlAttr(-1, idxPackageAttr, vIdx, TYPE_STRING, vIdx))
        }
        if (versionName != null) {
            val vIdx = addPlainString(versionName)
            manifestAttrs.add(AxmlAttr(idxAndroidNs, idxVersionName, vIdx, TYPE_STRING, vIdx))
        }
        if (versionCode != null) {
            manifestAttrs.add(AxmlAttr(idxAndroidNs, idxVersionCode, -1, TYPE_INT_DEC, versionCode))
        }
        if (splitName != null) {
            val vIdx = addPlainString(splitName)
            manifestAttrs.add(AxmlAttr(-1, idxSplitAttr, vIdx, TYPE_STRING, vIdx))
        }
        if (isSplitRequired) {
            manifestAttrs.add(AxmlAttr(idxAndroidNs, idxIsSplitRequired, -1, TYPE_INT_BOOLEAN, -1))
        }

        val usesSdkAttrs = ArrayList<AxmlAttr>()
        if (minSdk != null) {
            usesSdkAttrs.add(AxmlAttr(idxAndroidNs, idxMinSdk, -1, TYPE_INT_DEC, minSdk))
        }
        if (targetSdk != null) {
            usesSdkAttrs.add(AxmlAttr(idxAndroidNs, idxTargetSdk, -1, TYPE_INT_DEC, targetSdk))
        }

        val appAttrs = ArrayList<AxmlAttr>()
        if (appLabelResourceId != null) {
            appAttrs.add(AxmlAttr(idxAndroidNs, idxLabel, -1, TYPE_REFERENCE, appLabelResourceId))
        } else if (appLabel != null) {
            val vIdx = addPlainString(appLabel)
            appAttrs.add(AxmlAttr(idxAndroidNs, idxLabel, vIdx, TYPE_STRING, vIdx))
        }

        val stringPoolChunk = buildUtf8StringPool(strings)
        val resMapChunk = buildResourceMapChunk(resIds)
        val manifestStart = buildStartElementChunk(idxManifestTag, manifestAttrs)
        val usesSdkStart = buildStartElementChunk(idxUsesSdkTag, usesSdkAttrs)
        val usesSdkEnd = buildEndElementChunk(idxUsesSdkTag)
        val appStart = buildStartElementChunk(idxAppTag, appAttrs)
        val appEnd = buildEndElementChunk(idxAppTag)
        val manifestEnd = buildEndElementChunk(idxManifestTag)

        val bodyBytes = ByteArrayOutputStream().apply {
            write(stringPoolChunk)
            write(resMapChunk)
            write(manifestStart)
            write(usesSdkStart)
            write(usesSdkEnd)
            write(appStart)
            write(appEnd)
            write(manifestEnd)
        }.toByteArray()

        val rootSize = 8 + bodyBytes.size
        val rootBuf = ByteBuffer.allocate(rootSize).order(ByteOrder.LITTLE_ENDIAN)
        rootBuf.putShort(RES_XML_TYPE)
        rootBuf.putShort(8)
        rootBuf.putInt(rootSize)
        rootBuf.put(bodyBytes)
        return rootBuf.array()
    }

    fun writeZipFixture(
        targetFile: File,
        entries: List<Pair<String, ByteArray>>,
        compressionLevel: Int = Deflater.DEFAULT_COMPRESSION,
    ): File {
        targetFile.parentFile?.mkdirs()
        ZipOutputStream(FileOutputStream(targetFile)).use { zos ->
            zos.setLevel(compressionLevel)
            for ((name, bytes) in entries) {
                val entry = ZipEntry(name)
                zos.putNextEntry(entry)
                zos.write(bytes)
                zos.closeEntry()
            }
        }
        return targetFile
    }

    fun buildValidApkBytes(
        packageName: String = "com.example.fixture",
        versionName: String = "1.2.3",
        versionCode: Int = 42,
        minSdk: Int = 24,
        targetSdk: Int = 36,
        appLabel: String? = "Fixture App",
        appLabelResourceId: Int? = null,
        splitName: String? = null,
        dexCount: Int = 1,
        nativeAbis: List<String> = emptyList(),
        includeResourcesArsc: Boolean = true,
        arscLabel: String = "Resource Label",
        extraEntries: List<Pair<String, ByteArray>> = emptyList(),
    ): ByteArray {
        val out = ByteArrayOutputStream()
        ZipOutputStream(out).use { zos ->
            fun add(name: String, bytes: ByteArray) {
                zos.putNextEntry(ZipEntry(name))
                zos.write(bytes)
                zos.closeEntry()
            }
            add(
                "AndroidManifest.xml",
                buildBinaryManifest(
                    packageName = packageName,
                    versionName = versionName,
                    versionCode = versionCode,
                    minSdk = minSdk,
                    targetSdk = targetSdk,
                    appLabel = appLabel,
                    appLabelResourceId = appLabelResourceId,
                    splitName = splitName,
                ),
            )
            if (includeResourcesArsc) {
                add("resources.arsc", minimalResourcesArsc(arscLabel))
            }
            for (i in 1..dexCount) {
                val dexName = if (i == 1) "classes.dex" else "classes$i.dex"
                add(dexName, validDexBytes())
            }
            nativeAbis.forEach { abi ->
                add("lib/$abi/libsample.so", byteArrayOf(0x7F, 0x45, 0x4C, 0x46, 0x02, 0x01))
            }
            extraEntries.forEach { (name, data) -> add(name, data) }
        }
        return out.toByteArray()
    }

    /**
     * Generates a rich binary AXML manifest including permissions, features, application security
     * flags, activities + intent filters, services, receivers, providers, meta-data, and unknown
     * elements/attributes for verifying Part 04 structured manifest decoding.
     */
    fun buildRichBinaryManifest(
        packageName: String = "com.example.richext",
        versionName: String = "2.5.0",
        versionCode: Int = 250,
        minSdk: Int = 24,
        targetSdk: Int = 36,
        appLabel: String = "Rich Extract Demo",
        debuggable: Boolean = false,
        allowBackup: Boolean = true,
        permissions: List<String> = listOf(
            "android.permission.CAMERA",
            "android.permission.ACCESS_NETWORK_STATE",
        ),
        activities: List<String> = listOf("com.example.richext.MainActivity"),
        services: List<String> = listOf("com.example.richext.SyncService"),
        receivers: List<String> = listOf("com.example.richext.BootReceiver"),
        providers: List<String> = listOf("com.example.richext.FileProvider"),
    ): ByteArray {
        val strings = ArrayList<String>()
        val resIds = ArrayList<Int>()

        fun addAttrName(name: String, resId: Int): Int {
            val idx = strings.size
            strings.add(name)
            resIds.add(resId)
            return idx
        }

        val idxVersionCode = addAttrName("versionCode", ATTR_VERSION_CODE)
        val idxVersionName = addAttrName("versionName", ATTR_VERSION_NAME)
        val idxMinSdk = addAttrName("minSdkVersion", ATTR_MIN_SDK_VERSION)
        val idxTargetSdk = addAttrName("targetSdkVersion", ATTR_TARGET_SDK_VERSION)
        val idxLabel = addAttrName("label", ATTR_LABEL)
        val idxName = addAttrName("name", 0x01010003)
        val idxDebuggable = addAttrName("debuggable", 0x0101000f)
        val idxExported = addAttrName("exported", 0x01010010)
        val idxAllowBackup = addAttrName("allowBackup", 0x01010280)
        val idxValue = addAttrName("value", 0x01010024)
        val idxScheme = addAttrName("scheme", 0x01010027)
        val idxAuthorities = addAttrName("authorities", 0x01010018)

        fun str(value: String): Int {
            val existing = strings.indexOf(value)
            if (existing >= 0) return existing
            strings.add(value)
            return strings.lastIndex
        }

        val idxAndroidNs = str("http://schemas.android.com/apk/res/android")
        val idxManifest = str("manifest")
        val idxUsesSdk = str("uses-sdk")
        val idxUsesPerm = str("uses-permission")
        val idxUsesFeature = str("uses-feature")
        val idxApp = str("application")
        val idxActivity = str("activity")
        val idxService = str("service")
        val idxReceiver = str("receiver")
        val idxProvider = str("provider")
        val idxIntentFilter = str("intent-filter")
        val idxAction = str("action")
        val idxCategory = str("category")
        val idxData = str("data")
        val idxMetaData = str("meta-data")
        val idxCustomElement = str("custom-vendor-tag")
        val idxPackageAttr = str("package")
        val idxCustomAttr = str("customVendorFlag")

        val chunks = ByteArrayOutputStream()
        fun emitStart(tagIdx: Int, attrs: List<AxmlAttr>) {
            chunks.write(buildStartElementChunk(tagIdx, attrs))
        }
        fun emitEnd(tagIdx: Int) {
            chunks.write(buildEndElementChunk(tagIdx))
        }

        val pkgIdx = str(packageName)
        val verIdx = str(versionName)
        val vendorValIdx = str("oem-preserved")
        emitStart(
            idxManifest,
            listOf(
                AxmlAttr(-1, idxPackageAttr, pkgIdx, TYPE_STRING, pkgIdx),
                AxmlAttr(idxAndroidNs, idxVersionName, verIdx, TYPE_STRING, verIdx),
                AxmlAttr(idxAndroidNs, idxVersionCode, -1, TYPE_INT_DEC, versionCode),
                AxmlAttr(-1, idxCustomAttr, vendorValIdx, TYPE_STRING, vendorValIdx),
            ),
        )

        emitStart(
            idxUsesSdk,
            listOf(
                AxmlAttr(idxAndroidNs, idxMinSdk, -1, TYPE_INT_DEC, minSdk),
                AxmlAttr(idxAndroidNs, idxTargetSdk, -1, TYPE_INT_DEC, targetSdk),
            ),
        )
        emitEnd(idxUsesSdk)

        permissions.forEach { perm ->
            val pIdx = str(perm)
            emitStart(idxUsesPerm, listOf(AxmlAttr(idxAndroidNs, idxName, pIdx, TYPE_STRING, pIdx)))
            emitEnd(idxUsesPerm)
        }

        val camFeatIdx = str("android.hardware.camera")
        emitStart(idxUsesFeature, listOf(AxmlAttr(idxAndroidNs, idxName, camFeatIdx, TYPE_STRING, camFeatIdx)))
        emitEnd(idxUsesFeature)

        val lblIdx = str(appLabel)
        emitStart(
            idxApp,
            listOf(
                AxmlAttr(idxAndroidNs, idxLabel, lblIdx, TYPE_STRING, lblIdx),
                AxmlAttr(idxAndroidNs, idxDebuggable, -1, TYPE_INT_BOOLEAN, if (debuggable) -1 else 0),
                AxmlAttr(idxAndroidNs, idxAllowBackup, -1, TYPE_INT_BOOLEAN, if (allowBackup) -1 else 0),
                AxmlAttr(-1, idxCustomAttr, vendorValIdx, TYPE_STRING, vendorValIdx),
            ),
        )

        val metaKeyIdx = str("com.example.build.channel")
        val metaValIdx = str("offline-release")
        emitStart(
            idxMetaData,
            listOf(
                AxmlAttr(idxAndroidNs, idxName, metaKeyIdx, TYPE_STRING, metaKeyIdx),
                AxmlAttr(idxAndroidNs, idxValue, metaValIdx, TYPE_STRING, metaValIdx),
            ),
        )
        emitEnd(idxMetaData)

        activities.forEach { act ->
            val aIdx = str(act)
            emitStart(
                idxActivity,
                listOf(
                    AxmlAttr(idxAndroidNs, idxName, aIdx, TYPE_STRING, aIdx),
                    AxmlAttr(idxAndroidNs, idxExported, -1, TYPE_INT_BOOLEAN, -1),
                ),
            )
            emitStart(idxIntentFilter, emptyList())
            val mainAct = str("android.intent.action.MAIN")
            emitStart(idxAction, listOf(AxmlAttr(idxAndroidNs, idxName, mainAct, TYPE_STRING, mainAct)))
            emitEnd(idxAction)
            val launcherCat = str("android.intent.category.LAUNCHER")
            emitStart(idxCategory, listOf(AxmlAttr(idxAndroidNs, idxName, launcherCat, TYPE_STRING, launcherCat)))
            emitEnd(idxCategory)
            val schemeIdx = str("https")
            emitStart(idxData, listOf(AxmlAttr(idxAndroidNs, idxScheme, schemeIdx, TYPE_STRING, schemeIdx)))
            emitEnd(idxData)
            emitEnd(idxIntentFilter)
            emitEnd(idxActivity)
        }

        services.forEach { svc ->
            val sIdx = str(svc)
            emitStart(
                idxService,
                listOf(
                    AxmlAttr(idxAndroidNs, idxName, sIdx, TYPE_STRING, sIdx),
                    AxmlAttr(idxAndroidNs, idxExported, -1, TYPE_INT_BOOLEAN, 0),
                ),
            )
            emitEnd(idxService)
        }

        receivers.forEach { rcv ->
            val rIdx = str(rcv)
            emitStart(idxReceiver, listOf(AxmlAttr(idxAndroidNs, idxName, rIdx, TYPE_STRING, rIdx)))
            emitEnd(idxReceiver)
        }

        providers.forEach { prv ->
            val pIdx = str(prv)
            val authIdx = str("$packageName.provider")
            emitStart(
                idxProvider,
                listOf(
                    AxmlAttr(idxAndroidNs, idxName, pIdx, TYPE_STRING, pIdx),
                    AxmlAttr(idxAndroidNs, idxAuthorities, authIdx, TYPE_STRING, authIdx),
                ),
            )
            emitEnd(idxProvider)
        }

        emitStart(idxCustomElement, emptyList())
        emitEnd(idxCustomElement)

        emitEnd(idxApp)
        emitEnd(idxManifest)

        val stringPoolChunk = buildUtf8StringPool(strings)
        val resMapChunk = buildResourceMapChunk(resIds)
        val bodyBytes = ByteArrayOutputStream().apply {
            write(stringPoolChunk)
            write(resMapChunk)
            write(chunks.toByteArray())
        }.toByteArray()

        val rootSize = 8 + bodyBytes.size
        val rootBuf = ByteBuffer.allocate(rootSize).order(ByteOrder.LITTLE_ENDIAN)
        rootBuf.putShort(RES_XML_TYPE)
        rootBuf.putShort(8)
        rootBuf.putInt(rootSize)
        rootBuf.put(bodyBytes)
        return rootBuf.array()
    }

    /**
     * Writes a valid STORED ZIP archive that permits duplicate entry names (which Java's
     * ZipOutputStream rejects), specifically for testing duplicate-name handling.
     */
    fun writeRawStoredZipAllowingDuplicates(
        targetFile: File,
        entries: List<Pair<String, ByteArray>>,
    ): File {
        targetFile.parentFile?.mkdirs()
        val out = ByteArrayOutputStream()
        val centralDir = ByteArrayOutputStream()

        fun writeShortLE(stream: ByteArrayOutputStream, v: Int) {
            stream.write(v and 0xFF)
            stream.write((v shr 8) and 0xFF)
        }

        fun writeIntLE(stream: ByteArrayOutputStream, v: Int) {
            stream.write(v and 0xFF)
            stream.write((v shr 8) and 0xFF)
            stream.write((v shr 16) and 0xFF)
            stream.write((v shr 24) and 0xFF)
        }

        for ((name, data) in entries) {
            val nameBytes = name.toByteArray(Charsets.UTF_8)
            val crc = java.util.zip.CRC32().apply { update(data) }.value.toInt()
            val localOffset = out.size()

            // Local file header (STORED method = 0)
            writeIntLE(out, 0x04034b50)
            writeShortLE(out, 20) // version needed
            writeShortLE(out, 0) // flags
            writeShortLE(out, 0) // method = STORED
            writeShortLE(out, 0) // mod time
            writeShortLE(out, 0) // mod date
            writeIntLE(out, crc)
            writeIntLE(out, data.size)
            writeIntLE(out, data.size)
            writeShortLE(out, nameBytes.size)
            writeShortLE(out, 0) // extra len
            out.write(nameBytes)
            out.write(data)

            // Central directory header
            writeIntLE(centralDir, 0x02014b50)
            writeShortLE(centralDir, 20)
            writeShortLE(centralDir, 20)
            writeShortLE(centralDir, 0)
            writeShortLE(centralDir, 0)
            writeShortLE(centralDir, 0)
            writeShortLE(centralDir, 0)
            writeIntLE(centralDir, crc)
            writeIntLE(centralDir, data.size)
            writeIntLE(centralDir, data.size)
            writeShortLE(centralDir, nameBytes.size)
            writeShortLE(centralDir, 0)
            writeShortLE(centralDir, 0)
            writeShortLE(centralDir, 0)
            writeShortLE(centralDir, 0)
            writeIntLE(centralDir, 0)
            writeIntLE(centralDir, localOffset)
            centralDir.write(nameBytes)
        }

        val cdOffset = out.size()
        val cdBytes = centralDir.toByteArray()
        out.write(cdBytes)

        // End of central directory (EOCD)
        writeIntLE(out, 0x06054b50)
        writeShortLE(out, 0)
        writeShortLE(out, 0)
        writeShortLE(out, entries.size)
        writeShortLE(out, entries.size)
        writeIntLE(out, cdBytes.size)
        writeIntLE(out, cdOffset)
        writeShortLE(out, 0)

        targetFile.writeBytes(out.toByteArray())
        return targetFile
    }

    private fun buildUtf8StringPool(strings: List<String>): ByteArray {
        val encoded = ByteArrayOutputStream()
        val offsets = IntArray(strings.size)
        for ((index, str) in strings.withIndex()) {
            offsets[index] = encoded.size()
            val utf8 = str.toByteArray(Charsets.UTF_8)
            writeVarLen(encoded, str.length)
            writeVarLen(encoded, utf8.size)
            encoded.write(utf8)
            encoded.write(0)
        }
        while (encoded.size() % 4 != 0) {
            encoded.write(0)
        }
        val stringData = encoded.toByteArray()
        val headerSize = 28
        val offsetsSize = strings.size * 4
        val stringsStart = headerSize + offsetsSize
        val chunkSize = stringsStart + stringData.size

        val buf = ByteBuffer.allocate(chunkSize).order(ByteOrder.LITTLE_ENDIAN)
        buf.putShort(RES_STRING_POOL_TYPE)
        buf.putShort(headerSize.toShort())
        buf.putInt(chunkSize)
        buf.putInt(strings.size)
        buf.putInt(0) // styleCount
        buf.putInt(1 shl 8) // FLAG_UTF8
        buf.putInt(stringsStart)
        buf.putInt(0) // stylesStart
        offsets.forEach { buf.putInt(it) }
        buf.put(stringData)
        return buf.array()
    }

    private fun writeVarLen(out: ByteArrayOutputStream, len: Int) {
        if (len <= 0x7F) {
            out.write(len)
        } else {
            out.write(0x80 or ((len shr 8) and 0x7F))
            out.write(len and 0xFF)
        }
    }

    private fun buildResourceMapChunk(resIds: List<Int>): ByteArray {
        val chunkSize = 8 + (resIds.size * 4)
        val buf = ByteBuffer.allocate(chunkSize).order(ByteOrder.LITTLE_ENDIAN)
        buf.putShort(RES_XML_RESOURCE_MAP_TYPE)
        buf.putShort(8)
        buf.putInt(chunkSize)
        resIds.forEach { buf.putInt(it) }
        return buf.array()
    }

    private fun buildStartElementChunk(nameIdx: Int, attrs: List<AxmlAttr>): ByteArray {
        val headerSize = 16
        val extSize = 20
        val attrSize = 20
        val chunkSize = headerSize + extSize + (attrs.size * attrSize)
        val buf = ByteBuffer.allocate(chunkSize).order(ByteOrder.LITTLE_ENDIAN)
        buf.putShort(RES_XML_START_ELEMENT_TYPE)
        buf.putShort(headerSize.toShort())
        buf.putInt(chunkSize)
        buf.putInt(1) // lineNumber
        buf.putInt(-1) // comment
        buf.putInt(-1) // ns
        buf.putInt(nameIdx)
        buf.putShort(extSize.toShort()) // attributeStart
        buf.putShort(attrSize.toShort()) // attributeSize
        buf.putShort(attrs.size.toShort()) // attributeCount
        buf.putShort(0) // idIndex
        buf.putShort(0) // classIndex
        buf.putShort(0) // styleIndex
        for (attr in attrs) {
            buf.putInt(attr.nsIdx)
            buf.putInt(attr.nameIdx)
            buf.putInt(attr.rawValueIdx)
            buf.putShort(8) // Res_value.size
            buf.put(0) // res0
            buf.put(attr.valueType)
            buf.putInt(attr.valueData)
        }
        return buf.array()
    }

    private fun buildEndElementChunk(nameIdx: Int): ByteArray {
        val chunkSize = 24
        val buf = ByteBuffer.allocate(chunkSize).order(ByteOrder.LITTLE_ENDIAN)
        buf.putShort(RES_XML_END_ELEMENT_TYPE)
        buf.putShort(16)
        buf.putInt(chunkSize)
        buf.putInt(1)
        buf.putInt(-1)
        buf.putInt(-1)
        buf.putInt(nameIdx)
        return buf.array()
    }

    private data class AxmlAttr(
        val nsIdx: Int,
        val nameIdx: Int,
        val rawValueIdx: Int,
        val valueType: Byte,
        val valueData: Int,
    )
}
