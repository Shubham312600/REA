package com.example.extraction

import com.example.apk.BinaryManifestParser
import com.example.core.common.AppError
import com.example.core.common.AppResult
import org.json.JSONArray
import org.json.JSONObject
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * Pure-Kotlin structured decoder for Android Binary XML (AXML / ResChunk) AndroidManifest.xml.
 *
 * Extracts:
 * - package, versionName, versionCode (+ versionCodeMajor), SDK declarations
 * - application attributes (label, icon, name, allowBackup, debuggable, usesCleartextTraffic,
 *   extractNativeLibs, networkSecurityConfig) + unknown attributes
 * - permissions (<uses-permission>, <uses-permission-sdk-23>, <permission>)
 * - <uses-feature> declarations
 * - components (<activity>, <activity-alias>, <service>, <receiver>, <provider>) with nested
 *   <intent-filter> (action, category, data) and <meta-data>
 * - top-level <meta-data>
 * - unknown elements and unknown attributes preserved safely without discarding data
 * - explicit parser warnings and decoding limitations
 */
object StructuredManifestDecoder {

    private const val RES_STRING_POOL_TYPE = 0x0001
    private const val RES_XML_TYPE = 0x0003
    private const val RES_XML_START_NAMESPACE_TYPE = 0x0100
    private const val RES_XML_END_NAMESPACE_TYPE = 0x0101
    private const val RES_XML_START_ELEMENT_TYPE = 0x0102
    private const val RES_XML_END_ELEMENT_TYPE = 0x0103
    private const val RES_XML_CDATA_TYPE = 0x0104
    private const val RES_XML_RESOURCE_MAP_TYPE = 0x0180

    private const val FLAG_UTF8 = 1 shl 8

    private const val TYPE_NULL = 0x00
    private const val TYPE_REFERENCE = 0x01
    private const val TYPE_ATTRIBUTE = 0x02
    private const val TYPE_STRING = 0x03
    private const val TYPE_FLOAT = 0x04
    private const val TYPE_DIMENSION = 0x05
    private const val TYPE_FRACTION = 0x06
    private const val TYPE_INT_DEC = 0x10
    private const val TYPE_INT_HEX = 0x11
    private const val TYPE_INT_BOOLEAN = 0x12
    private const val TYPE_FIRST_COLOR_INT = 0x1c
    private const val TYPE_LAST_COLOR_INT = 0x1f

    // Common Android framework attribute resource IDs
    private const val ATTR_LABEL = 0x01010001
    private const val ATTR_ICON = 0x01010002
    private const val ATTR_NAME = 0x01010003
    private const val ATTR_PERMISSION = 0x01010006
    private const val ATTR_DEBUGGABLE = 0x0101000f
    private const val ATTR_EXPORTED = 0x01010010
    private const val ATTR_PROCESS = 0x01010011
    private const val ATTR_ENABLED = 0x0101000e
    private const val ATTR_AUTHORITIES = 0x01010018
    private const val ATTR_VALUE = 0x01010024
    private const val ATTR_RESOURCE = 0x01010025
    private const val ATTR_MIME_TYPE = 0x01010026
    private const val ATTR_SCHEME = 0x01010027
    private const val ATTR_HOST = 0x01010028
    private const val ATTR_SHARED_USER_ID = 0x0101000b
    private const val ATTR_MIN_SDK_VERSION = 0x0101020c
    private const val ATTR_VERSION_CODE = 0x0101021b
    private const val ATTR_VERSION_NAME = 0x0101021c
    private const val ATTR_TARGET_SDK_VERSION = 0x01010270
    private const val ATTR_REQUIRED = 0x0101028e
    private const val ATTR_GL_ES_VERSION = 0x01010281
    private const val ATTR_ALLOW_BACKUP = 0x01010280
    private const val ATTR_USES_CLEARTEXT_TRAFFIC = 0x010104ec
    private const val ATTR_EXTRACT_NATIVE_LIBS = 0x010104ea
    private const val ATTR_NETWORK_SECURITY_CONFIG = 0x01010527
    private const val ATTR_COMPILE_SDK_VERSION = 0x01010572
    private const val ATTR_VERSION_CODE_MAJOR = 0x01010576

    private val KNOWN_ELEMENTS = setOf(
        "manifest",
        "uses-sdk",
        "uses-permission",
        "uses-permission-sdk-23",
        "permission",
        "uses-feature",
        "application",
        "activity",
        "activity-alias",
        "service",
        "receiver",
        "provider",
        "intent-filter",
        "action",
        "category",
        "data",
        "meta-data",
        "queries",
        "intent",
        "package",
        "uses-library",
        "uses-native-library",
        "supports-screens",
        "compatible-screens",
        "instrumentation",
    )

    fun decode(
        manifestBytes: ByteArray,
        resourcesArscBytes: ByteArray? = null,
    ): AppResult<DecodedManifestDocument> {
        if (manifestBytes.size < 8) {
            return AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "AndroidManifest.xml is too small or truncated to decode.",
                    technicalDetail = "manifest_size=${manifestBytes.size}",
                ),
            )
        }

        val buffer = ByteBuffer.wrap(manifestBytes).order(ByteOrder.LITTLE_ENDIAN)
        val rootType = buffer.getShort(0).toInt() and 0xFFFF
        val rootHeaderSize = buffer.getShort(2).toInt() and 0xFFFF
        val rootChunkSize = buffer.getInt(4)

        if (rootType != RES_XML_TYPE || rootHeaderSize < 8 || rootChunkSize < rootHeaderSize || rootChunkSize > manifestBytes.size) {
            return AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "AndroidManifest.xml does not have a valid Android binary XML header.",
                    technicalDetail = "rootType=0x${rootType.toString(16)}, rootHeaderSize=$rootHeaderSize, rootChunkSize=$rootChunkSize",
                ),
            )
        }

        var strings: List<String> = emptyList()
        var resourceIds = IntArray(0)

        val warnings = LinkedHashSet<String>()
        val limitations = LinkedHashSet<String>()
        val unknownElements = LinkedHashSet<String>()
        val unknownManifestAttrs = LinkedHashMap<String, String>()

        var packageName: String? = null
        var versionName: String? = null
        var versionCodeLow: Int? = null
        var versionCodeMajor: Int? = null
        var minSdkVersion: Int? = null
        var targetSdkVersion: Int? = null
        var compileSdkVersion: Int? = null
        var sharedUserId: String? = null
        var splitName: String? = null
        var foundManifestRoot = false

        var appName: String? = null
        var appLabel: String? = null
        var appLabelResId: Int? = null
        var appIcon: String? = null
        var appAllowBackup: Boolean? = null
        var appDebuggable: Boolean? = null
        var appCleartext: Boolean? = null
        var appExtractNativeLibs: Boolean? = null
        var appNetworkSecConfig: String? = null
        val appUnknownAttrs = LinkedHashMap<String, String>()

        val permissions = LinkedHashSet<String>()
        val customPermissions = LinkedHashSet<String>()
        val features = ArrayList<DecodedFeatureDeclaration>()
        val activities = ArrayList<DecodedComponentInfo>()
        val services = ArrayList<DecodedComponentInfo>()
        val receivers = ArrayList<DecodedComponentInfo>()
        val providers = ArrayList<DecodedComponentInfo>()
        val appMetaData = ArrayList<DecodedMetaDataEntry>()

        // Element stack tracking for nested components and intent filters
        val tagStack = ArrayDeque<String>()
        var activeComponent: MutableComponentBuilder? = null
        var activeIntentFilter: MutableIntentFilterBuilder? = null

        var offset = rootHeaderSize
        while (offset + 8 <= rootChunkSize) {
            val chunkType = buffer.getShort(offset).toInt() and 0xFFFF
            val headerSize = buffer.getShort(offset + 2).toInt() and 0xFFFF
            val chunkSize = buffer.getInt(offset + 4)

            if (headerSize < 8 || chunkSize < headerSize || offset + chunkSize > rootChunkSize) {
                warnings.add("Stopped decoding at offset $offset due to truncated binary XML chunk (type 0x${chunkType.toString(16)}).")
                break
            }

            when (chunkType) {
                RES_STRING_POOL_TYPE -> {
                    val pool = parseStringPool(manifestBytes, offset, headerSize, chunkSize)
                    if (pool is AppResult.Failure) return pool
                    strings = (pool as AppResult.Success).value
                }

                RES_XML_RESOURCE_MAP_TYPE -> {
                    val count = (chunkSize - headerSize) / 4
                    resourceIds = IntArray(count) { i ->
                        buffer.getInt(offset + headerSize + (i * 4))
                    }
                }

                RES_XML_START_NAMESPACE_TYPE, RES_XML_END_NAMESPACE_TYPE, RES_XML_CDATA_TYPE -> {
                    // Valid XML metadata chunks; no component extraction required
                }

                RES_XML_START_ELEMENT_TYPE -> {
                    if (offset + headerSize + 20 > offset + chunkSize) {
                        warnings.add("Skipped truncated START_ELEMENT chunk at offset $offset.")
                        offset += chunkSize
                        continue
                    }

                    val extOffset = offset + headerSize
                    val nameIdx = buffer.getInt(extOffset + 4)
                    val attrStart = buffer.getShort(extOffset + 8).toInt() and 0xFFFF
                    val attrSize = buffer.getShort(extOffset + 10).toInt() and 0xFFFF
                    val attrCount = buffer.getShort(extOffset + 12).toInt() and 0xFFFF

                    val tagName = strings.getOrNull(nameIdx)?.trim().orEmpty()
                    tagStack.addLast(tagName)

                    if (tagName.isNotEmpty() && tagName !in KNOWN_ELEMENTS) {
                        unknownElements.add(tagName)
                    }

                    val effectiveAttrSize = if (attrSize >= 20) attrSize else 20
                    val attrsBase = extOffset + attrStart
                    val parsedAttrs = ArrayList<ParsedAttr>(attrCount)

                    for (i in 0 until attrCount) {
                        val attrOffset = attrsBase + (i * effectiveAttrSize)
                        if (attrOffset + 20 > offset + chunkSize) {
                            warnings.add("Truncated attribute table inside <$tagName> at index $i.")
                            break
                        }
                        val attrNameIdx = buffer.getInt(attrOffset + 4)
                        val rawValueIdx = buffer.getInt(attrOffset + 8)
                        val valueType = buffer.get(attrOffset + 15).toInt() and 0xFF
                        val valueData = buffer.getInt(attrOffset + 16)

                        val attrName = strings.getOrNull(attrNameIdx)
                        val attrResId = if (attrNameIdx in resourceIds.indices) resourceIds[attrNameIdx] else 0
                        val rawText = if (rawValueIdx >= 0) strings.getOrNull(rawValueIdx) else null
                        parsedAttrs.add(
                            ParsedAttr(
                                name = attrName,
                                resId = attrResId,
                                valueType = valueType,
                                valueData = valueData,
                                rawText = rawText,
                                formattedValue = formatTypedValue(valueType, valueData, rawText, strings),
                            ),
                        )
                    }

                    when (tagName) {
                        "manifest" -> {
                            foundManifestRoot = true
                            for (attr in parsedAttrs) {
                                when {
                                    attr.name == "package" -> packageName = attr.asString(strings)
                                    attr.name == "split" -> splitName = attr.asString(strings)
                                    attr.resId == ATTR_VERSION_NAME || attr.name == "versionName" -> {
                                        versionName = attr.asString(strings) ?: attr.asInt(strings)?.toString()
                                    }
                                    attr.resId == ATTR_VERSION_CODE || attr.name == "versionCode" -> {
                                        versionCodeLow = attr.asInt(strings)
                                    }
                                    attr.resId == ATTR_VERSION_CODE_MAJOR || attr.name == "versionCodeMajor" -> {
                                        versionCodeMajor = attr.asInt(strings)
                                    }
                                    attr.resId == ATTR_COMPILE_SDK_VERSION || attr.name == "compileSdkVersion" -> {
                                        compileSdkVersion = attr.asInt(strings)
                                    }
                                    attr.resId == ATTR_SHARED_USER_ID || attr.name == "sharedUserId" -> {
                                        sharedUserId = attr.asString(strings)
                                    }
                                    else -> {
                                        unknownManifestAttrs[attr.displayKey()] = attr.formattedValue
                                    }
                                }
                            }
                        }

                        "uses-sdk" -> {
                            for (attr in parsedAttrs) {
                                when {
                                    attr.resId == ATTR_MIN_SDK_VERSION || attr.name == "minSdkVersion" -> {
                                        minSdkVersion = attr.asInt(strings)
                                    }
                                    attr.resId == ATTR_TARGET_SDK_VERSION || attr.name == "targetSdkVersion" -> {
                                        targetSdkVersion = attr.asInt(strings)
                                    }
                                }
                            }
                        }

                        "uses-permission", "uses-permission-sdk-23" -> {
                            val perm = parsedAttrs.firstOrNull { it.resId == ATTR_NAME || it.name == "name" }
                                ?.asString(strings)
                            if (!perm.isNullOrBlank()) permissions.add(perm)
                        }

                        "permission" -> {
                            val perm = parsedAttrs.firstOrNull { it.resId == ATTR_NAME || it.name == "name" }
                                ?.asString(strings)
                            if (!perm.isNullOrBlank()) customPermissions.add(perm)
                        }

                        "uses-feature" -> {
                            val name = parsedAttrs.firstOrNull { it.resId == ATTR_NAME || it.name == "name" }
                                ?.asString(strings)
                            val required = parsedAttrs.firstOrNull { it.resId == ATTR_REQUIRED || it.name == "required" }
                                ?.asBoolean(strings)
                            val glEs = parsedAttrs.firstOrNull { it.resId == ATTR_GL_ES_VERSION || it.name == "glEsVersion" }
                                ?.formattedValue
                            if (!name.isNullOrBlank() || !glEs.isNullOrBlank()) {
                                features.add(
                                    DecodedFeatureDeclaration(
                                        name = name ?: "glEsVersion",
                                        required = required,
                                        glEsVersion = glEs,
                                    ),
                                )
                            }
                        }

                        "application" -> {
                            for (attr in parsedAttrs) {
                                when {
                                    attr.resId == ATTR_NAME || attr.name == "name" -> appName = attr.asString(strings)
                                    attr.resId == ATTR_LABEL || attr.name == "label" -> {
                                        if (attr.valueType == TYPE_REFERENCE) {
                                            appLabelResId = attr.valueData
                                        } else {
                                            appLabel = attr.asString(strings)
                                        }
                                    }
                                    attr.resId == ATTR_ICON || attr.name == "icon" -> appIcon = attr.formattedValue
                                    attr.resId == ATTR_ALLOW_BACKUP || attr.name == "allowBackup" -> {
                                        appAllowBackup = attr.asBoolean(strings)
                                    }
                                    attr.resId == ATTR_DEBUGGABLE || attr.name == "debuggable" -> {
                                        appDebuggable = attr.asBoolean(strings)
                                    }
                                    attr.resId == ATTR_USES_CLEARTEXT_TRAFFIC || attr.name == "usesCleartextTraffic" -> {
                                        appCleartext = attr.asBoolean(strings)
                                    }
                                    attr.resId == ATTR_EXTRACT_NATIVE_LIBS || attr.name == "extractNativeLibs" -> {
                                        appExtractNativeLibs = attr.asBoolean(strings)
                                    }
                                    attr.resId == ATTR_NETWORK_SECURITY_CONFIG || attr.name == "networkSecurityConfig" -> {
                                        appNetworkSecConfig = attr.formattedValue
                                    }
                                    else -> {
                                        appUnknownAttrs[attr.displayKey()] = attr.formattedValue
                                    }
                                }
                            }
                        }

                        "activity", "activity-alias", "service", "receiver", "provider" -> {
                            val builder = MutableComponentBuilder(type = tagName)
                            for (attr in parsedAttrs) {
                                when {
                                    attr.resId == ATTR_NAME || attr.name == "name" -> builder.name = attr.asString(strings) ?: attr.formattedValue
                                    attr.resId == ATTR_EXPORTED || attr.name == "exported" -> builder.exported = attr.asBoolean(strings)
                                    attr.resId == ATTR_ENABLED || attr.name == "enabled" -> builder.enabled = attr.asBoolean(strings)
                                    attr.resId == ATTR_PERMISSION || attr.name == "permission" -> builder.permission = attr.asString(strings)
                                    attr.resId == ATTR_PROCESS || attr.name == "process" -> builder.process = attr.asString(strings)
                                    attr.resId == ATTR_AUTHORITIES || attr.name == "authorities" -> builder.authorities = attr.asString(strings)
                                    else -> builder.unknownAttrs[attr.displayKey()] = attr.formattedValue
                                }
                            }
                            activeComponent = builder
                        }

                        "intent-filter" -> {
                            if (activeComponent != null) {
                                activeIntentFilter = MutableIntentFilterBuilder()
                            }
                        }

                        "action" -> {
                            val actionName = parsedAttrs.firstOrNull { it.resId == ATTR_NAME || it.name == "name" }
                                ?.asString(strings)
                            if (!actionName.isNullOrBlank()) {
                                activeIntentFilter?.actions?.add(actionName)
                            }
                        }

                        "category" -> {
                            val categoryName = parsedAttrs.firstOrNull { it.resId == ATTR_NAME || it.name == "name" }
                                ?.asString(strings)
                            if (!categoryName.isNullOrBlank()) {
                                activeIntentFilter?.categories?.add(categoryName)
                            }
                        }

                        "data" -> {
                            val filter = activeIntentFilter
                            if (filter != null) {
                                for (attr in parsedAttrs) {
                                    when {
                                        attr.resId == ATTR_SCHEME || attr.name == "scheme" -> {
                                            attr.asString(strings)?.let { filter.schemes.add(it) }
                                        }
                                        attr.resId == ATTR_HOST || attr.name == "host" -> {
                                            attr.asString(strings)?.let { filter.hosts.add(it) }
                                        }
                                        attr.resId == ATTR_MIME_TYPE || attr.name == "mimeType" -> {
                                            attr.asString(strings)?.let { filter.mimeTypes.add(it) }
                                        }
                                    }
                                }
                            }
                        }

                        "meta-data" -> {
                            val metaName = parsedAttrs.firstOrNull { it.resId == ATTR_NAME || it.name == "name" }
                                ?.asString(strings)
                            val metaValAttr = parsedAttrs.firstOrNull { it.resId == ATTR_VALUE || it.name == "value" }
                            val metaResAttr = parsedAttrs.firstOrNull { it.resId == ATTR_RESOURCE || it.name == "resource" }
                            if (!metaName.isNullOrBlank()) {
                                val entry = DecodedMetaDataEntry(
                                    name = metaName,
                                    value = metaValAttr?.formattedValue,
                                    resource = metaResAttr?.formattedValue,
                                )
                                val comp = activeComponent
                                if (comp != null) {
                                    comp.metaData.add(entry)
                                } else {
                                    appMetaData.add(entry)
                                }
                            }
                        }
                    }
                }

                RES_XML_END_ELEMENT_TYPE -> {
                    val closedTag = if (tagStack.isNotEmpty()) tagStack.removeLast() else ""
                    when (closedTag) {
                        "intent-filter" -> {
                            val filter = activeIntentFilter
                            if (filter != null && activeComponent != null) {
                                activeComponent.intentFilters.add(filter.build())
                            }
                            activeIntentFilter = null
                        }

                        "activity", "activity-alias" -> {
                            activeComponent?.let { activities.add(it.build()) }
                            activeComponent = null
                            activeIntentFilter = null
                        }

                        "service" -> {
                            activeComponent?.let { services.add(it.build()) }
                            activeComponent = null
                            activeIntentFilter = null
                        }

                        "receiver" -> {
                            activeComponent?.let { receivers.add(it.build()) }
                            activeComponent = null
                            activeIntentFilter = null
                        }

                        "provider" -> {
                            activeComponent?.let { providers.add(it.build()) }
                            activeComponent = null
                            activeIntentFilter = null
                        }
                    }
                }

                else -> {
                    warnings.add("Encountered unrecognized AXML chunk type 0x${chunkType.toString(16)} at offset $offset; preserved raw manifest bytes.")
                }
            }

            offset += chunkSize
        }

        if (!foundManifestRoot) {
            return AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "AndroidManifest.xml did not contain a <manifest> root element.",
                    technicalDetail = "missing_manifest_root",
                ),
            )
        }

        val combinedVersionCode = versionCodeLow?.let { low ->
            val major = (versionCodeMajor ?: 0).toLong()
            (major shl 32) or (low.toLong() and 0xFFFFFFFFL)
        }

        val resolvedLabel = appLabel ?: appLabelResId?.let { resId ->
            resourcesArscBytes?.let { arsc -> BinaryManifestParser.resolveStringResource(arsc, resId) }
        }
        val labelResHex = appLabelResId?.let { "0x${it.toUInt().toString(16)}" }
        if (appLabel == null && appLabelResId != null && resolvedLabel == null) {
            limitations.add("Application label references resource $labelResHex which could not be resolved from resources.arsc.")
        }
        if (resourcesArscBytes == null) {
            limitations.add("Resource references (@string/@drawable/@xml) are displayed as hex IDs because resources.arsc was not available for lookup.")
        } else {
            limitations.add("Non-label resource references (icons, themes, xml configs) are preserved as raw resource IDs; full resource table decoding is deferred to later phases.")
        }

        return AppResult.Success(
            DecodedManifestDocument(
                packageName = packageName,
                versionName = versionName,
                versionCode = combinedVersionCode,
                minSdkVersion = minSdkVersion,
                targetSdkVersion = targetSdkVersion,
                compileSdkVersion = compileSdkVersion,
                sharedUserId = sharedUserId,
                splitName = splitName,
                application = DecodedApplicationInfo(
                    name = appName,
                    label = resolvedLabel,
                    labelResourceId = labelResHex,
                    icon = appIcon,
                    allowBackup = appAllowBackup,
                    debuggable = appDebuggable,
                    usesCleartextTraffic = appCleartext,
                    extractNativeLibs = appExtractNativeLibs,
                    networkSecurityConfig = appNetworkSecConfig,
                    unknownAttributes = appUnknownAttrs,
                ),
                permissions = permissions.toList().sorted(),
                customPermissions = customPermissions.toList().sorted(),
                usesFeatures = features,
                activities = activities,
                services = services,
                receivers = receivers,
                providers = providers,
                metaData = appMetaData,
                unknownElements = unknownElements.toList().sorted(),
                unknownManifestAttributes = unknownManifestAttrs,
                warnings = warnings.toList(),
                limitations = limitations.toList(),
            ),
        )
    }

    fun toJsonString(doc: DecodedManifestDocument): String {
        val root = JSONObject()
        root.put("packageName", doc.packageName ?: JSONObject.NULL)
        root.put("versionName", doc.versionName ?: JSONObject.NULL)
        root.put("versionCode", doc.versionCode ?: JSONObject.NULL)
        root.put("minSdkVersion", doc.minSdkVersion ?: JSONObject.NULL)
        root.put("targetSdkVersion", doc.targetSdkVersion ?: JSONObject.NULL)
        root.put("compileSdkVersion", doc.compileSdkVersion ?: JSONObject.NULL)
        root.put("sharedUserId", doc.sharedUserId ?: JSONObject.NULL)
        root.put("splitName", doc.splitName ?: JSONObject.NULL)

        val appJson = JSONObject().apply {
            put("name", doc.application.name ?: JSONObject.NULL)
            put("label", doc.application.label ?: JSONObject.NULL)
            put("labelResourceId", doc.application.labelResourceId ?: JSONObject.NULL)
            put("icon", doc.application.icon ?: JSONObject.NULL)
            put("allowBackup", doc.application.allowBackup ?: JSONObject.NULL)
            put("debuggable", doc.application.debuggable ?: JSONObject.NULL)
            put("usesCleartextTraffic", doc.application.usesCleartextTraffic ?: JSONObject.NULL)
            put("extractNativeLibs", doc.application.extractNativeLibs ?: JSONObject.NULL)
            put("networkSecurityConfig", doc.application.networkSecurityConfig ?: JSONObject.NULL)
            put("unknownAttributes", mapToJsonObject(doc.application.unknownAttributes))
        }
        root.put("application", appJson)
        root.put("permissions", JSONArray(doc.permissions))
        root.put("customPermissions", JSONArray(doc.customPermissions))
        root.put(
            "usesFeatures",
            JSONArray().apply {
                doc.usesFeatures.forEach { feat ->
                    put(
                        JSONObject().apply {
                            put("name", feat.name)
                            put("required", feat.required ?: JSONObject.NULL)
                            put("glEsVersion", feat.glEsVersion ?: JSONObject.NULL)
                        },
                    )
                }
            },
        )
        root.put("activities", componentsToJsonArray(doc.activities))
        root.put("services", componentsToJsonArray(doc.services))
        root.put("receivers", componentsToJsonArray(doc.receivers))
        root.put("providers", componentsToJsonArray(doc.providers))
        root.put("metaData", metaDataToJsonArray(doc.metaData))
        root.put("unknownElements", JSONArray(doc.unknownElements))
        root.put("unknownManifestAttributes", mapToJsonObject(doc.unknownManifestAttributes))
        root.put("warnings", JSONArray(doc.warnings))
        root.put("limitations", JSONArray(doc.limitations))
        return root.toString(2)
    }

    private fun componentsToJsonArray(components: List<DecodedComponentInfo>): JSONArray = JSONArray().apply {
        components.forEach { comp ->
            put(
                JSONObject().apply {
                    put("type", comp.type)
                    put("name", comp.name)
                    put("exported", comp.exported ?: JSONObject.NULL)
                    put("enabled", comp.enabled ?: JSONObject.NULL)
                    put("permission", comp.permission ?: JSONObject.NULL)
                    put("process", comp.process ?: JSONObject.NULL)
                    put("authorities", comp.authorities ?: JSONObject.NULL)
                    put(
                        "intentFilters",
                        JSONArray().apply {
                            comp.intentFilters.forEach { filter ->
                                put(
                                    JSONObject().apply {
                                        put("actions", JSONArray(filter.actions))
                                        put("categories", JSONArray(filter.categories))
                                        put("dataSchemes", JSONArray(filter.dataSchemes))
                                        put("dataHosts", JSONArray(filter.dataHosts))
                                        put("dataMimeTypes", JSONArray(filter.dataMimeTypes))
                                    },
                                )
                            }
                        },
                    )
                    put("metaData", metaDataToJsonArray(comp.metaData))
                    put("unknownAttributes", mapToJsonObject(comp.unknownAttributes))
                },
            )
        }
    }

    private fun metaDataToJsonArray(entries: List<DecodedMetaDataEntry>): JSONArray = JSONArray().apply {
        entries.forEach { entry ->
            put(
                JSONObject().apply {
                    put("name", entry.name)
                    put("value", entry.value ?: JSONObject.NULL)
                    put("resource", entry.resource ?: JSONObject.NULL)
                },
            )
        }
    }

    private fun mapToJsonObject(map: Map<String, String>): JSONObject = JSONObject().apply {
        map.forEach { (k, v) -> put(k, v) }
    }

    private fun formatTypedValue(
        valueType: Int,
        valueData: Int,
        rawText: String?,
        strings: List<String>,
    ): String = when (valueType) {
        TYPE_NULL -> "null"
        TYPE_STRING -> strings.getOrNull(valueData) ?: rawText.orEmpty()
        TYPE_REFERENCE -> "@0x${valueData.toUInt().toString(16)}"
        TYPE_ATTRIBUTE -> "?0x${valueData.toUInt().toString(16)}"
        TYPE_INT_DEC -> valueData.toString()
        TYPE_INT_HEX -> "0x${valueData.toUInt().toString(16)}"
        TYPE_INT_BOOLEAN -> (valueData != 0).toString()
        TYPE_FLOAT -> java.lang.Float.intBitsToFloat(valueData).toString()
        TYPE_DIMENSION -> "dim(0x${valueData.toUInt().toString(16)})"
        TYPE_FRACTION -> "frac(0x${valueData.toUInt().toString(16)})"
        in TYPE_FIRST_COLOR_INT..TYPE_LAST_COLOR_INT -> "#${valueData.toUInt().toString(16).padStart(8, '0')}"
        else -> rawText ?: "type0x${valueType.toString(16)}:0x${valueData.toUInt().toString(16)}"
    }

    private fun parseStringPool(
        data: ByteArray,
        chunkStart: Int,
        headerSize: Int,
        chunkSize: Int,
    ): AppResult<List<String>> {
        if (headerSize < 28 || chunkStart + 28 > data.size) {
            return AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "Binary XML string pool header is truncated.",
                    technicalDetail = "string_pool_header=$headerSize",
                ),
            )
        }
        val buf = ByteBuffer.wrap(data).order(ByteOrder.LITTLE_ENDIAN)
        val stringCount = buf.getInt(chunkStart + 8)
        val flags = buf.getInt(chunkStart + 16)
        val stringsStart = buf.getInt(chunkStart + 20)
        if (stringCount < 0 || stringCount > 500_000) {
            return AppResult.Failure(
                AppError.ResourceLimitExceeded(
                    userMessage = "Binary XML string pool declares an excessive string count.",
                    technicalDetail = "stringCount=$stringCount",
                ),
            )
        }
        val isUtf8 = (flags and FLAG_UTF8) != 0
        val offsetsStart = chunkStart + headerSize
        val stringsAbsoluteStart = chunkStart + stringsStart
        val chunkEnd = chunkStart + chunkSize
        if (offsetsStart + (stringCount.toLong() * 4L) > chunkEnd || stringsAbsoluteStart > chunkEnd) {
            return AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "Binary XML string pool offsets exceed chunk bounds.",
                    technicalDetail = "stringCount=$stringCount, stringsStart=$stringsStart",
                ),
            )
        }
        val result = ArrayList<String>(stringCount)
        for (i in 0 until stringCount) {
            val relOffset = buf.getInt(offsetsStart + (i * 4))
            val strPos = stringsAbsoluteStart + relOffset
            if (relOffset < 0 || strPos >= chunkEnd) {
                result.add("")
                continue
            }
            result.add(
                if (isUtf8) {
                    decodeUtf8PoolEntry(data, strPos, chunkEnd)
                } else {
                    decodeUtf16PoolEntry(data, strPos, chunkEnd)
                },
            )
        }
        return AppResult.Success(result)
    }

    private fun decodeUtf8PoolEntry(data: ByteArray, start: Int, limit: Int): String {
        var pos = start
        if (pos >= limit) return ""
        val charLenFirst = data[pos].toInt() and 0xFF
        pos += if ((charLenFirst and 0x80) != 0) 2 else 1
        if (pos >= limit) return ""
        val byteLenFirst = data[pos].toInt() and 0xFF
        val byteLen = if ((byteLenFirst and 0x80) != 0) {
            if (pos + 1 >= limit) return ""
            val second = data[pos + 1].toInt() and 0xFF
            pos += 2
            ((byteLenFirst and 0x7F) shl 8) or second
        } else {
            pos += 1
            byteLenFirst
        }
        val safeLen = byteLen.coerceAtMost((limit - pos).coerceAtLeast(0))
        return String(data, pos, safeLen, Charsets.UTF_8)
    }

    private fun decodeUtf16PoolEntry(data: ByteArray, start: Int, limit: Int): String {
        var pos = start
        if (pos + 2 > limit) return ""
        val first = (data[pos].toInt() and 0xFF) or ((data[pos + 1].toInt() and 0xFF) shl 8)
        val charLen = if ((first and 0x8000) != 0) {
            if (pos + 4 > limit) return ""
            val second = (data[pos + 2].toInt() and 0xFF) or ((data[pos + 3].toInt() and 0xFF) shl 8)
            pos += 4
            ((first and 0x7FFF) shl 16) or second
        } else {
            pos += 2
            first
        }
        val byteLen = (charLen * 2).coerceAtMost((limit - pos).coerceAtLeast(0))
        return String(data, pos, byteLen, Charsets.UTF_16LE)
    }

    private data class ParsedAttr(
        val name: String?,
        val resId: Int,
        val valueType: Int,
        val valueData: Int,
        val rawText: String?,
        val formattedValue: String,
    ) {
        fun asString(strings: List<String>): String? = when {
            valueType == TYPE_STRING -> strings.getOrNull(valueData)?.trim()?.takeIf { it.isNotEmpty() }
            !rawText.isNullOrBlank() -> rawText.trim()
            else -> null
        }

        fun asInt(strings: List<String>): Int? = when (valueType) {
            TYPE_INT_DEC, TYPE_INT_HEX -> valueData
            TYPE_STRING -> strings.getOrNull(valueData)?.toIntOrNull()
            else -> null
        }

        fun asBoolean(strings: List<String>): Boolean? = when (valueType) {
            TYPE_INT_BOOLEAN, TYPE_INT_DEC, TYPE_INT_HEX -> valueData != 0
            TYPE_STRING -> strings.getOrNull(valueData)?.toBooleanStrictOrNull()
            else -> null
        }

        fun displayKey(): String = when {
            !name.isNullOrBlank() -> name
            resId != 0 -> "attr_0x${resId.toUInt().toString(16)}"
            else -> "attr_unknown"
        }
    }

    private class MutableIntentFilterBuilder {
        val actions = LinkedHashSet<String>()
        val categories = LinkedHashSet<String>()
        val schemes = LinkedHashSet<String>()
        val hosts = LinkedHashSet<String>()
        val mimeTypes = LinkedHashSet<String>()

        fun build() = DecodedIntentFilter(
            actions = actions.toList(),
            categories = categories.toList(),
            dataSchemes = schemes.toList(),
            dataHosts = hosts.toList(),
            dataMimeTypes = mimeTypes.toList(),
        )
    }

    private class MutableComponentBuilder(val type: String) {
        var name: String = "<unnamed>"
        var exported: Boolean? = null
        var enabled: Boolean? = null
        var permission: String? = null
        var process: String? = null
        var authorities: String? = null
        val intentFilters = ArrayList<DecodedIntentFilter>()
        val metaData = ArrayList<DecodedMetaDataEntry>()
        val unknownAttrs = LinkedHashMap<String, String>()

        fun build() = DecodedComponentInfo(
            type = type,
            name = name,
            exported = exported,
            enabled = enabled,
            permission = permission,
            process = process,
            authorities = authorities,
            intentFilters = intentFilters.toList(),
            metaData = metaData.toList(),
            unknownAttributes = unknownAttrs.toMap(),
        )
    }
}
