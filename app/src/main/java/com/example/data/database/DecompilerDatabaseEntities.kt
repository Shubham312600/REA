package com.example.data.database

import androidx.room.ColumnInfo
import androidx.room.Entity
import androidx.room.ForeignKey
import androidx.room.Index
import androidx.room.PrimaryKey
import com.example.core.model.ProjectId
import com.example.decompiler.BytecodeLineMapping
import com.example.decompiler.DecodedResourceEntry
import com.example.decompiler.DecodedResourceType
import com.example.decompiler.DecompilationJobRecord
import com.example.decompiler.DecompilationStatus
import com.example.decompiler.DecompiledClassRecord
import com.example.decompiler.DecompiledFieldMetadata
import com.example.decompiler.DecompiledMethodMetadata
import com.example.decompiler.DecompilerDiagnostic
import com.example.decompiler.DecompilerDiagnosticSeverity
import com.example.decompiler.DexUnitSummary
import com.example.decompiler.MappingFileRecord
import org.json.JSONArray
import org.json.JSONObject

@Entity(
    tableName = "decompilation_jobs",
    foreignKeys = [
        ForeignKey(
            entity = ProjectEntity::class,
            parentColumns = ["id"],
            childColumns = ["project_id"],
            onDelete = ForeignKey.CASCADE,
        ),
    ],
    indices = [
        Index(value = ["project_id", "started_at_epoch_ms"]),
        Index(value = ["project_id", "cache_key"]),
    ],
)
data class DecompilationJobEntity(
    @PrimaryKey
    @ColumnInfo(name = "job_id")
    val jobId: String,
    @ColumnInfo(name = "project_id")
    val projectId: String,
    @ColumnInfo(name = "extraction_version")
    val extractionVersion: Int,
    @ColumnInfo(name = "cache_key")
    val cacheKey: String,
    @ColumnInfo(name = "provider_id")
    val providerId: String,
    @ColumnInfo(name = "provider_version")
    val providerVersion: String,
    @ColumnInfo(name = "status")
    val status: String,
    @ColumnInfo(name = "all_classes_succeeded")
    val allClassesSucceeded: Boolean,
    @ColumnInfo(name = "total_dex_count")
    val totalDexCount: Int,
    @ColumnInfo(name = "total_class_count")
    val totalClassCount: Int,
    @ColumnInfo(name = "decompiled_class_count")
    val decompiledClassCount: Int,
    @ColumnInfo(name = "failed_class_count")
    val failedClassCount: Int,
    @ColumnInfo(name = "total_method_count")
    val totalMethodCount: Int,
    @ColumnInfo(name = "decoded_resource_count")
    val decodedResourceCount: Int,
    @ColumnInfo(name = "unsupported_resource_count")
    val unsupportedResourceCount: Int,
    @ColumnInfo(name = "active_mapping_id")
    val activeMappingId: String?,
    @ColumnInfo(name = "active_mapping_name")
    val activeMappingName: String?,
    @ColumnInfo(name = "output_relative_root")
    val outputRelativeRoot: String,
    @ColumnInfo(name = "elapsed_ms")
    val elapsedMs: Long,
    @ColumnInfo(name = "diagnostics_json")
    val diagnosticsJson: String,
    @ColumnInfo(name = "started_at_epoch_ms")
    val startedAtEpochMs: Long,
    @ColumnInfo(name = "completed_at_epoch_ms")
    val completedAtEpochMs: Long?,
) {
    fun toDomain(loadedFromCache: Boolean = false): DecompilationJobRecord = DecompilationJobRecord(
        jobId = jobId,
        projectId = ProjectId(projectId),
        extractionVersion = extractionVersion,
        cacheKey = cacheKey,
        providerId = providerId,
        providerVersion = providerVersion,
        status = runCatching { DecompilationStatus.valueOf(status) }.getOrDefault(DecompilationStatus.FAILED),
        allClassesSucceeded = allClassesSucceeded,
        totalDexCount = totalDexCount,
        totalClassCount = totalClassCount,
        decompiledClassCount = decompiledClassCount,
        failedClassCount = failedClassCount,
        totalMethodCount = totalMethodCount,
        decodedResourceCount = decodedResourceCount,
        unsupportedResourceCount = unsupportedResourceCount,
        activeMappingId = activeMappingId,
        activeMappingName = activeMappingName,
        outputRelativeRoot = outputRelativeRoot,
        elapsedMs = elapsedMs,
        diagnostics = DecompilerJsonCodec.decodeDiagnostics(diagnosticsJson),
        startedAtEpochMs = startedAtEpochMs,
        completedAtEpochMs = completedAtEpochMs,
        loadedFromCache = loadedFromCache,
    )

    companion object {
        fun fromDomain(job: DecompilationJobRecord): DecompilationJobEntity = DecompilationJobEntity(
            jobId = job.jobId,
            projectId = job.projectId.value,
            extractionVersion = job.extractionVersion,
            cacheKey = job.cacheKey,
            providerId = job.providerId,
            providerVersion = job.providerVersion,
            status = job.status.name,
            allClassesSucceeded = job.allClassesSucceeded,
            totalDexCount = job.totalDexCount,
            totalClassCount = job.totalClassCount,
            decompiledClassCount = job.decompiledClassCount,
            failedClassCount = job.failedClassCount,
            totalMethodCount = job.totalMethodCount,
            decodedResourceCount = job.decodedResourceCount,
            unsupportedResourceCount = job.unsupportedResourceCount,
            activeMappingId = job.activeMappingId,
            activeMappingName = job.activeMappingName,
            outputRelativeRoot = job.outputRelativeRoot,
            elapsedMs = job.elapsedMs,
            diagnosticsJson = DecompilerJsonCodec.encodeDiagnostics(job.diagnostics),
            startedAtEpochMs = job.startedAtEpochMs,
            completedAtEpochMs = job.completedAtEpochMs,
        )
    }
}

@Entity(
    tableName = "decompiled_dex_units",
    foreignKeys = [
        ForeignKey(
            entity = DecompilationJobEntity::class,
            parentColumns = ["job_id"],
            childColumns = ["job_id"],
            onDelete = ForeignKey.CASCADE,
        ),
    ],
    indices = [Index(value = ["job_id"])],
)
data class DecompiledDexUnitEntity(
    @PrimaryKey
    @ColumnInfo(name = "unit_id")
    val unitId: String,
    @ColumnInfo(name = "job_id")
    val jobId: String,
    @ColumnInfo(name = "project_id")
    val projectId: String,
    @ColumnInfo(name = "dex_file_name")
    val dexFileName: String,
    @ColumnInfo(name = "dex_version")
    val dexVersion: String?,
    @ColumnInfo(name = "sha256_hex")
    val sha256Hex: String,
    @ColumnInfo(name = "byte_size")
    val byteSize: Long,
    @ColumnInfo(name = "class_count")
    val classCount: Int,
    @ColumnInfo(name = "method_count")
    val methodCount: Int,
    @ColumnInfo(name = "decompiled_class_count")
    val decompiledClassCount: Int,
    @ColumnInfo(name = "failed_class_count")
    val failedClassCount: Int,
    @ColumnInfo(name = "status")
    val status: String,
    @ColumnInfo(name = "warning_count")
    val warningCount: Int,
) {
    fun toDomain(): DexUnitSummary = DexUnitSummary(
        dexFileName = dexFileName,
        dexVersion = dexVersion,
        sha256Hex = sha256Hex,
        byteSize = byteSize,
        classCount = classCount,
        methodCount = methodCount,
        decompiledClassCount = decompiledClassCount,
        failedClassCount = failedClassCount,
        status = runCatching { DecompilationStatus.valueOf(status) }.getOrDefault(DecompilationStatus.FAILED),
        warningCount = warningCount,
    )

    companion object {
        fun fromDomain(jobId: String, projectId: String, index: Int, unit: DexUnitSummary): DecompiledDexUnitEntity =
            DecompiledDexUnitEntity(
                unitId = "${jobId}_dex_$index",
                jobId = jobId,
                projectId = projectId,
                dexFileName = unit.dexFileName,
                dexVersion = unit.dexVersion,
                sha256Hex = unit.sha256Hex,
                byteSize = unit.byteSize,
                classCount = unit.classCount,
                methodCount = unit.methodCount,
                decompiledClassCount = unit.decompiledClassCount,
                failedClassCount = unit.failedClassCount,
                status = unit.status.name,
                warningCount = unit.warningCount,
            )
    }
}

@Entity(
    tableName = "decompiled_classes",
    foreignKeys = [
        ForeignKey(
            entity = DecompilationJobEntity::class,
            parentColumns = ["job_id"],
            childColumns = ["job_id"],
            onDelete = ForeignKey.CASCADE,
        ),
    ],
    indices = [
        Index(value = ["job_id", "dex_file_name"]),
        Index(value = ["project_id", "job_id"]),
    ],
)
data class DecompiledClassEntity(
    @PrimaryKey
    @ColumnInfo(name = "stable_id")
    val stableId: String,
    @ColumnInfo(name = "project_id")
    val projectId: String,
    @ColumnInfo(name = "job_id")
    val jobId: String,
    @ColumnInfo(name = "dex_file_name")
    val dexFileName: String,
    @ColumnInfo(name = "descriptor")
    val descriptor: String,
    @ColumnInfo(name = "display_name")
    val displayName: String,
    @ColumnInfo(name = "mapped_display_name")
    val mappedDisplayName: String?,
    @ColumnInfo(name = "package_name")
    val packageName: String,
    @ColumnInfo(name = "access_flags")
    val accessFlags: Int,
    @ColumnInfo(name = "access_summary")
    val accessSummary: String,
    @ColumnInfo(name = "super_class_descriptor")
    val superClassDescriptor: String?,
    @ColumnInfo(name = "interfaces_json")
    val interfacesJson: String,
    @ColumnInfo(name = "source_file_name")
    val sourceFileName: String?,
    @ColumnInfo(name = "is_obfuscated_heuristic")
    val isObfuscatedHeuristic: Boolean,
    @ColumnInfo(name = "has_line_numbers")
    val hasLineNumbers: Boolean,
    @ColumnInfo(name = "is_partial_or_approximate")
    val isPartialOrApproximate: Boolean,
    @ColumnInfo(name = "method_count")
    val methodCount: Int,
    @ColumnInfo(name = "field_count")
    val fieldCount: Int,
    @ColumnInfo(name = "java_relative_path")
    val javaRelativePath: String?,
    @ColumnInfo(name = "smali_relative_path")
    val smaliRelativePath: String?,
    @ColumnInfo(name = "fields_json")
    val fieldsJson: String,
    @ColumnInfo(name = "methods_json")
    val methodsJson: String,
    @ColumnInfo(name = "diagnostics_json")
    val diagnosticsJson: String,
) {
    fun toDomain(): DecompiledClassRecord = DecompiledClassRecord(
        stableId = stableId,
        projectId = ProjectId(projectId),
        jobId = jobId,
        dexFileName = dexFileName,
        descriptor = descriptor,
        displayName = displayName,
        mappedDisplayName = mappedDisplayName,
        packageName = packageName,
        accessFlags = accessFlags,
        accessSummary = accessSummary,
        superClassDescriptor = superClassDescriptor,
        interfaceDescriptors = DecompilerJsonCodec.decodeStringList(interfacesJson),
        sourceFileName = sourceFileName,
        isObfuscatedHeuristic = isObfuscatedHeuristic,
        hasLineNumbers = hasLineNumbers,
        isPartialOrApproximate = isPartialOrApproximate,
        methodCount = methodCount,
        fieldCount = fieldCount,
        javaRelativePath = javaRelativePath,
        smaliRelativePath = smaliRelativePath,
        fields = DecompilerJsonCodec.decodeFields(fieldsJson),
        methods = DecompilerJsonCodec.decodeMethods(methodsJson),
        diagnostics = DecompilerJsonCodec.decodeDiagnostics(diagnosticsJson),
    )

    companion object {
        fun fromDomain(record: DecompiledClassRecord): DecompiledClassEntity = DecompiledClassEntity(
            stableId = record.stableId,
            projectId = record.projectId.value,
            jobId = record.jobId,
            dexFileName = record.dexFileName,
            descriptor = record.descriptor,
            displayName = record.displayName,
            mappedDisplayName = record.mappedDisplayName,
            packageName = record.packageName,
            accessFlags = record.accessFlags,
            accessSummary = record.accessSummary,
            superClassDescriptor = record.superClassDescriptor,
            interfacesJson = JSONArray(record.interfaceDescriptors).toString(),
            sourceFileName = record.sourceFileName,
            isObfuscatedHeuristic = record.isObfuscatedHeuristic,
            hasLineNumbers = record.hasLineNumbers,
            isPartialOrApproximate = record.isPartialOrApproximate,
            methodCount = record.methodCount,
            fieldCount = record.fieldCount,
            javaRelativePath = record.javaRelativePath,
            smaliRelativePath = record.smaliRelativePath,
            fieldsJson = DecompilerJsonCodec.encodeFields(record.fields),
            methodsJson = DecompilerJsonCodec.encodeMethods(record.methods),
            diagnosticsJson = DecompilerJsonCodec.encodeDiagnostics(record.diagnostics),
        )
    }
}

@Entity(
    tableName = "decoded_resources",
    foreignKeys = [
        ForeignKey(
            entity = DecompilationJobEntity::class,
            parentColumns = ["job_id"],
            childColumns = ["job_id"],
            onDelete = ForeignKey.CASCADE,
        ),
    ],
    indices = [
        Index(value = ["job_id", "resource_category"]),
        Index(value = ["project_id", "job_id"]),
    ],
)
data class DecodedResourceEntity(
    @PrimaryKey
    @ColumnInfo(name = "entry_id")
    val entryId: String,
    @ColumnInfo(name = "project_id")
    val projectId: String,
    @ColumnInfo(name = "job_id")
    val jobId: String,
    @ColumnInfo(name = "resource_id_hex")
    val resourceIdHex: String,
    @ColumnInfo(name = "package_name")
    val packageName: String,
    @ColumnInfo(name = "type_name")
    val typeName: String,
    @ColumnInfo(name = "entry_name")
    val entryName: String,
    @ColumnInfo(name = "resource_category")
    val resourceCategory: String,
    @ColumnInfo(name = "config_qualifier")
    val configQualifier: String,
    @ColumnInfo(name = "value_preview")
    val valuePreview: String,
    @ColumnInfo(name = "raw_value_type")
    val rawValueType: String,
    @ColumnInfo(name = "is_unknown_or_unsupported")
    val isUnknownOrUnsupported: Boolean,
    @ColumnInfo(name = "decoded_xml_relative_path")
    val decodedXmlRelativePath: String?,
    @ColumnInfo(name = "source_relative_path")
    val sourceRelativePath: String?,
    @ColumnInfo(name = "warnings_json")
    val warningsJson: String,
) {
    fun toDomain(): DecodedResourceEntry = DecodedResourceEntry(
        entryId = entryId,
        projectId = ProjectId(projectId),
        jobId = jobId,
        resourceIdHex = resourceIdHex,
        packageName = packageName,
        typeName = typeName,
        entryName = entryName,
        resourceCategory = runCatching { DecodedResourceType.valueOf(resourceCategory) }
            .getOrDefault(DecodedResourceType.UNKNOWN),
        configQualifier = configQualifier,
        valuePreview = valuePreview,
        rawValueType = rawValueType,
        isUnknownOrUnsupported = isUnknownOrUnsupported,
        decodedXmlRelativePath = decodedXmlRelativePath,
        sourceRelativePath = sourceRelativePath,
        warnings = DecompilerJsonCodec.decodeStringList(warningsJson),
    )

    companion object {
        fun fromDomain(entry: DecodedResourceEntry): DecodedResourceEntity = DecodedResourceEntity(
            entryId = entry.entryId,
            projectId = entry.projectId.value,
            jobId = entry.jobId,
            resourceIdHex = entry.resourceIdHex,
            packageName = entry.packageName,
            typeName = entry.typeName,
            entryName = entry.entryName,
            resourceCategory = entry.resourceCategory.name,
            configQualifier = entry.configQualifier,
            valuePreview = entry.valuePreview,
            rawValueType = entry.rawValueType,
            isUnknownOrUnsupported = entry.isUnknownOrUnsupported,
            decodedXmlRelativePath = entry.decodedXmlRelativePath,
            sourceRelativePath = entry.sourceRelativePath,
            warningsJson = JSONArray(entry.warnings).toString(),
        )
    }
}

@Entity(
    tableName = "mapping_files",
    foreignKeys = [
        ForeignKey(
            entity = ProjectEntity::class,
            parentColumns = ["id"],
            childColumns = ["project_id"],
            onDelete = ForeignKey.CASCADE,
        ),
    ],
    indices = [Index(value = ["project_id"])],
)
data class MappingFileEntity(
    @PrimaryKey
    @ColumnInfo(name = "mapping_id")
    val mappingId: String,
    @ColumnInfo(name = "project_id")
    val projectId: String,
    @ColumnInfo(name = "display_name")
    val displayName: String,
    @ColumnInfo(name = "sha256_hex")
    val sha256Hex: String,
    @ColumnInfo(name = "byte_size")
    val byteSize: Long,
    @ColumnInfo(name = "relative_private_path")
    val relativePrivatePath: String,
    @ColumnInfo(name = "class_mapping_count")
    val classMappingCount: Int,
    @ColumnInfo(name = "member_mapping_count")
    val memberMappingCount: Int,
    @ColumnInfo(name = "is_active")
    val isActive: Boolean,
    @ColumnInfo(name = "imported_at_epoch_ms")
    val importedAtEpochMs: Long,
) {
    fun toDomain(): MappingFileRecord = MappingFileRecord(
        mappingId = mappingId,
        projectId = ProjectId(projectId),
        displayName = displayName,
        sha256Hex = sha256Hex,
        byteSize = byteSize,
        relativePrivatePath = relativePrivatePath,
        classMappingCount = classMappingCount,
        memberMappingCount = memberMappingCount,
        isActive = isActive,
        importedAtEpochMs = importedAtEpochMs,
    )

    companion object {
        fun fromDomain(record: MappingFileRecord): MappingFileEntity = MappingFileEntity(
            mappingId = record.mappingId,
            projectId = record.projectId.value,
            displayName = record.displayName,
            sha256Hex = record.sha256Hex,
            byteSize = record.byteSize,
            relativePrivatePath = record.relativePrivatePath,
            classMappingCount = record.classMappingCount,
            memberMappingCount = record.memberMappingCount,
            isActive = record.isActive,
            importedAtEpochMs = record.importedAtEpochMs,
        )
    }
}

internal object DecompilerJsonCodec {

    fun encodeDiagnostics(list: List<DecompilerDiagnostic>): String = JSONArray().apply {
        list.forEach { d ->
            put(
                JSONObject().apply {
                    put("code", d.code)
                    put("severity", d.severity.name)
                    put("stage", d.stage)
                    put("message", d.message)
                    put("dexFileName", d.dexFileName ?: JSONObject.NULL)
                    put("classDescriptor", d.classDescriptor ?: JSONObject.NULL)
                    put("resourcePath", d.resourcePath ?: JSONObject.NULL)
                    put("technicalDetail", d.technicalDetail ?: JSONObject.NULL)
                },
            )
        }
    }.toString()

    fun decodeDiagnostics(raw: String): List<DecompilerDiagnostic> = runCatching {
        val arr = JSONArray(raw)
        List(arr.length()) { i ->
            val o = arr.getJSONObject(i)
            DecompilerDiagnostic(
                code = o.optString("code", "DIAG"),
                severity = runCatching { DecompilerDiagnosticSeverity.valueOf(o.optString("severity", "WARNING")) }
                    .getOrDefault(DecompilerDiagnosticSeverity.WARNING),
                stage = o.optString("stage", "decompile"),
                message = o.optString("message", ""),
                dexFileName = if (o.isNull("dexFileName")) null else o.optString("dexFileName"),
                classDescriptor = if (o.isNull("classDescriptor")) null else o.optString("classDescriptor"),
                resourcePath = if (o.isNull("resourcePath")) null else o.optString("resourcePath"),
                technicalDetail = if (o.isNull("technicalDetail")) null else o.optString("technicalDetail"),
            )
        }
    }.getOrDefault(emptyList())

    fun encodeFields(list: List<DecompiledFieldMetadata>): String = JSONArray().apply {
        list.forEach { f ->
            put(
                JSONObject().apply {
                    put("name", f.name)
                    put("mappedName", f.mappedName ?: JSONObject.NULL)
                    put("descriptor", f.descriptor)
                    put("typeName", f.typeName)
                    put("accessFlags", f.accessFlags)
                    put("accessSummary", f.accessSummary)
                    put("isStatic", f.isStatic)
                    put("initialValue", f.initialValue ?: JSONObject.NULL)
                    put("annotations", JSONArray(f.annotations))
                },
            )
        }
    }.toString()

    fun decodeFields(raw: String): List<DecompiledFieldMetadata> = runCatching {
        val arr = JSONArray(raw)
        List(arr.length()) { i ->
            val o = arr.getJSONObject(i)
            DecompiledFieldMetadata(
                name = o.optString("name", ""),
                mappedName = if (o.isNull("mappedName")) null else o.optString("mappedName"),
                descriptor = o.optString("descriptor", ""),
                typeName = o.optString("typeName", ""),
                accessFlags = o.optInt("accessFlags", 0),
                accessSummary = o.optString("accessSummary", ""),
                isStatic = o.optBoolean("isStatic", false),
                initialValue = if (o.isNull("initialValue")) null else o.optString("initialValue"),
                annotations = decodeStringArray(o.optJSONArray("annotations")),
            )
        }
    }.getOrDefault(emptyList())

    fun encodeMethods(list: List<DecompiledMethodMetadata>): String = JSONArray().apply {
        list.forEach { m ->
            put(
                JSONObject().apply {
                    put("stableId", m.stableId)
                    put("name", m.name)
                    put("mappedName", m.mappedName ?: JSONObject.NULL)
                    put("descriptor", m.descriptor)
                    put("returnType", m.returnType)
                    put("parameterTypes", JSONArray(m.parameterTypes))
                    put("accessFlags", m.accessFlags)
                    put("accessSummary", m.accessSummary)
                    put("isStatic", m.isStatic)
                    put("isConstructor", m.isConstructor)
                    put("isSynthetic", m.isSynthetic)
                    put("registerCount", m.registerCount)
                    put("instructionCount", m.instructionCount)
                    put("codeOffset", m.codeOffset)
                    put("dexMethodIndex", m.dexMethodIndex ?: JSONObject.NULL)
                    put("javaLineStart", m.javaLineStart)
                    put("smaliLineStart", m.smaliLineStart)
                    put(
                        "lineMappings",
                        JSONArray().apply {
                            m.lineMappings.forEach { lm ->
                                put(JSONObject().put("pc", lm.bytecodeOffset).put("ln", lm.sourceLine))
                            }
                        },
                    )
                    put("hasLineNumbers", m.hasLineNumbers)
                    put("isApproximate", m.isApproximate)
                    put("annotations", JSONArray(m.annotations))
                    put("warnings", JSONArray(m.warnings))
                },
            )
        }
    }.toString()

    fun decodeMethods(raw: String): List<DecompiledMethodMetadata> = runCatching {
        val arr = JSONArray(raw)
        List(arr.length()) { i ->
            val o = arr.getJSONObject(i)
            val lmArr = o.optJSONArray("lineMappings")
            val mappings = if (lmArr != null) {
                List(lmArr.length()) { idx ->
                    val lo = lmArr.getJSONObject(idx)
                    BytecodeLineMapping(lo.optInt("pc", 0), lo.optInt("ln", 0))
                }
            } else {
                emptyList()
            }
            DecompiledMethodMetadata(
                stableId = o.optString("stableId", ""),
                name = o.optString("name", ""),
                mappedName = if (o.isNull("mappedName")) null else o.optString("mappedName"),
                descriptor = o.optString("descriptor", ""),
                returnType = o.optString("returnType", "void"),
                parameterTypes = decodeStringArray(o.optJSONArray("parameterTypes")),
                accessFlags = o.optInt("accessFlags", 0),
                accessSummary = o.optString("accessSummary", ""),
                isStatic = o.optBoolean("isStatic", false),
                isConstructor = o.optBoolean("isConstructor", false),
                isSynthetic = o.optBoolean("isSynthetic", false),
                registerCount = o.optInt("registerCount", 0),
                instructionCount = o.optInt("instructionCount", 0),
                codeOffset = o.optInt("codeOffset", 0),
                dexMethodIndex = if (o.has("dexMethodIndex") && !o.isNull("dexMethodIndex")) o.optInt("dexMethodIndex") else null,
                javaLineStart = o.optInt("javaLineStart", 1),
                smaliLineStart = o.optInt("smaliLineStart", 1),
                lineMappings = mappings,
                hasLineNumbers = o.optBoolean("hasLineNumbers", false),
                isApproximate = o.optBoolean("isApproximate", false),
                annotations = decodeStringArray(o.optJSONArray("annotations")),
                warnings = decodeStringArray(o.optJSONArray("warnings")),
            )
        }
    }.getOrDefault(emptyList())

    fun decodeStringList(raw: String): List<String> = runCatching {
        decodeStringArray(JSONArray(raw))
    }.getOrDefault(emptyList())

    private fun decodeStringArray(arr: JSONArray?): List<String> {
        if (arr == null) return emptyList()
        return List(arr.length()) { idx -> arr.optString(idx) }.filter { it.isNotEmpty() }
    }
}
