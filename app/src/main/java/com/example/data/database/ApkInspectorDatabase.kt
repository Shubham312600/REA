package com.example.data.database

import android.content.Context
import androidx.room.Database
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase

@Database(
    entities = [
        ProjectEntity::class,
        ProjectArtifactEntity::class,
        ExtractedArtifactEntity::class,
        ExtractionReportEntity::class,
        AnalysisJobEntity::class,
        ActivityEventEntity::class,
        DecompilationJobEntity::class,
        DecompiledDexUnitEntity::class,
        DecompiledClassEntity::class,
        DecodedResourceEntity::class,
        MappingFileEntity::class,
    ],
    version = 5,
    exportSchema = false,
)
abstract class ApkInspectorDatabase : RoomDatabase() {
    abstract fun projectDao(): ProjectDao
    abstract fun projectArtifactDao(): ProjectArtifactDao
    abstract fun extractedArtifactDao(): ExtractedArtifactDao
    abstract fun extractionReportDao(): ExtractionReportDao
    abstract fun analysisJobDao(): AnalysisJobDao
    abstract fun activityEventDao(): ActivityEventDao
    abstract fun decompilerDao(): DecompilerDao

    companion object {
        private const val DATABASE_NAME = "apk_inspector_studio.db"

        val MIGRATION_1_2: Migration = object : Migration(1, 2) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE projects ADD COLUMN version_name TEXT")
                db.execSQL(
                    "ALTER TABLE projects ADD COLUMN analysis_status TEXT NOT NULL DEFAULT 'NOT_ANALYZED'",
                )
                db.execSQL(
                    "ALTER TABLE analysis_jobs ADD COLUMN session_type TEXT NOT NULL DEFAULT 'STATIC_ANALYSIS'",
                )
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS activity_events (
                        id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
                        action_title TEXT NOT NULL,
                        detail TEXT NOT NULL,
                        timestamp_epoch_ms INTEGER NOT NULL
                    )
                    """.trimIndent(),
                )
            }
        }

        val MIGRATION_2_3: Migration = object : Migration(2, 3) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE projects ADD COLUMN version_code INTEGER")
                db.execSQL("ALTER TABLE projects ADD COLUMN min_sdk_version INTEGER")
                db.execSQL("ALTER TABLE projects ADD COLUMN target_sdk_version INTEGER")
                db.execSQL("ALTER TABLE projects ADD COLUMN app_label TEXT")
                db.execSQL("ALTER TABLE projects ADD COLUMN container_type TEXT NOT NULL DEFAULT 'APK'")
                db.execSQL("ALTER TABLE projects ADD COLUMN internal_source_copy_path TEXT")
                db.execSQL("ALTER TABLE projects ADD COLUMN dex_count INTEGER NOT NULL DEFAULT 0")
                db.execSQL("ALTER TABLE projects ADD COLUMN native_abis_csv TEXT NOT NULL DEFAULT ''")
                db.execSQL("ALTER TABLE projects ADD COLUMN split_count INTEGER NOT NULL DEFAULT 0")
                db.execSQL("ALTER TABLE projects ADD COLUMN validation_status TEXT NOT NULL DEFAULT 'UNVALIDATED'")
                db.execSQL("ALTER TABLE projects ADD COLUMN warnings_summary TEXT")
                db.execSQL("ALTER TABLE projects ADD COLUMN project_state TEXT NOT NULL DEFAULT 'READY'")
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS project_artifacts (
                        artifact_id TEXT NOT NULL PRIMARY KEY,
                        project_id TEXT NOT NULL,
                        artifact_type TEXT NOT NULL,
                        relative_private_path TEXT NOT NULL,
                        sha256_hex TEXT NOT NULL,
                        byte_size INTEGER NOT NULL,
                        split_identifier TEXT,
                        FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
                    )
                    """.trimIndent(),
                )
                db.execSQL(
                    "CREATE INDEX IF NOT EXISTS index_project_artifacts_project_id ON project_artifacts(project_id)",
                )
            }
        }

        val MIGRATION_3_4: Migration = object : Migration(3, 4) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE projects ADD COLUMN extraction_status TEXT")
                db.execSQL("ALTER TABLE projects ADD COLUMN latest_extraction_version INTEGER NOT NULL DEFAULT 0")
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS extracted_artifacts (
                        artifact_id TEXT NOT NULL PRIMARY KEY,
                        project_id TEXT NOT NULL,
                        extraction_version INTEGER NOT NULL,
                        category TEXT NOT NULL,
                        subcategory TEXT,
                        original_entry_path TEXT NOT NULL,
                        safe_relative_output_path TEXT NOT NULL,
                        byte_size INTEGER NOT NULL,
                        sha256_hex TEXT NOT NULL,
                        extraction_status TEXT NOT NULL,
                        decoder_status TEXT,
                        warnings_json TEXT NOT NULL,
                        created_at_epoch_ms INTEGER NOT NULL,
                        FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
                    )
                    """.trimIndent(),
                )
                db.execSQL(
                    "CREATE INDEX IF NOT EXISTS index_extracted_artifacts_project_id_extraction_version ON extracted_artifacts(project_id, extraction_version)",
                )
                db.execSQL(
                    "CREATE INDEX IF NOT EXISTS index_extracted_artifacts_project_id_category ON extracted_artifacts(project_id, category)",
                )
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS extraction_reports (
                        report_id TEXT NOT NULL PRIMARY KEY,
                        project_id TEXT NOT NULL,
                        extraction_version INTEGER NOT NULL,
                        status TEXT NOT NULL,
                        manifest_decode_status TEXT NOT NULL,
                        dex_count INTEGER NOT NULL,
                        dex_total_bytes INTEGER NOT NULL,
                        resource_count INTEGER NOT NULL,
                        resource_total_bytes INTEGER NOT NULL,
                        asset_count INTEGER NOT NULL,
                        asset_total_bytes INTEGER NOT NULL,
                        native_lib_count INTEGER NOT NULL,
                        native_lib_total_bytes INTEGER NOT NULL,
                        native_abis_csv TEXT NOT NULL,
                        unknown_native_abis_csv TEXT NOT NULL,
                        other_entry_count INTEGER NOT NULL,
                        unknown_entry_count INTEGER NOT NULL,
                        total_extracted_artifacts INTEGER NOT NULL,
                        total_extracted_bytes INTEGER NOT NULL,
                        warnings_json TEXT NOT NULL,
                        manifest_summary_json_path TEXT,
                        report_json_path TEXT,
                        error_diagnostic_id TEXT,
                        error_message TEXT,
                        duration_ms INTEGER NOT NULL,
                        started_at_epoch_ms INTEGER NOT NULL,
                        completed_at_epoch_ms INTEGER,
                        FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
                    )
                    """.trimIndent(),
                )
                db.execSQL(
                    "CREATE INDEX IF NOT EXISTS index_extraction_reports_project_id_started_at_epoch_ms ON extraction_reports(project_id, started_at_epoch_ms)",
                )
            }
        }

        val MIGRATION_4_5: Migration = object : Migration(4, 5) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS decompilation_jobs (
                        job_id TEXT NOT NULL PRIMARY KEY,
                        project_id TEXT NOT NULL,
                        extraction_version INTEGER NOT NULL,
                        cache_key TEXT NOT NULL,
                        provider_id TEXT NOT NULL,
                        provider_version TEXT NOT NULL,
                        status TEXT NOT NULL,
                        all_classes_succeeded INTEGER NOT NULL,
                        total_dex_count INTEGER NOT NULL,
                        total_class_count INTEGER NOT NULL,
                        decompiled_class_count INTEGER NOT NULL,
                        failed_class_count INTEGER NOT NULL,
                        total_method_count INTEGER NOT NULL,
                        decoded_resource_count INTEGER NOT NULL,
                        unsupported_resource_count INTEGER NOT NULL,
                        active_mapping_id TEXT,
                        active_mapping_name TEXT,
                        output_relative_root TEXT NOT NULL,
                        elapsed_ms INTEGER NOT NULL,
                        diagnostics_json TEXT NOT NULL,
                        started_at_epoch_ms INTEGER NOT NULL,
                        completed_at_epoch_ms INTEGER,
                        FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
                    )
                    """.trimIndent(),
                )
                db.execSQL(
                    "CREATE INDEX IF NOT EXISTS index_decompilation_jobs_project_id_started_at_epoch_ms ON decompilation_jobs(project_id, started_at_epoch_ms)",
                )
                db.execSQL(
                    "CREATE INDEX IF NOT EXISTS index_decompilation_jobs_project_id_cache_key ON decompilation_jobs(project_id, cache_key)",
                )
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS decompiled_dex_units (
                        unit_id TEXT NOT NULL PRIMARY KEY,
                        job_id TEXT NOT NULL,
                        project_id TEXT NOT NULL,
                        dex_file_name TEXT NOT NULL,
                        dex_version TEXT,
                        sha256_hex TEXT NOT NULL,
                        byte_size INTEGER NOT NULL,
                        class_count INTEGER NOT NULL,
                        method_count INTEGER NOT NULL,
                        decompiled_class_count INTEGER NOT NULL,
                        failed_class_count INTEGER NOT NULL,
                        status TEXT NOT NULL,
                        warning_count INTEGER NOT NULL,
                        FOREIGN KEY(job_id) REFERENCES decompilation_jobs(job_id) ON DELETE CASCADE
                    )
                    """.trimIndent(),
                )
                db.execSQL(
                    "CREATE INDEX IF NOT EXISTS index_decompiled_dex_units_job_id ON decompiled_dex_units(job_id)",
                )
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS decompiled_classes (
                        stable_id TEXT NOT NULL PRIMARY KEY,
                        project_id TEXT NOT NULL,
                        job_id TEXT NOT NULL,
                        dex_file_name TEXT NOT NULL,
                        descriptor TEXT NOT NULL,
                        display_name TEXT NOT NULL,
                        mapped_display_name TEXT,
                        package_name TEXT NOT NULL,
                        access_flags INTEGER NOT NULL,
                        access_summary TEXT NOT NULL,
                        super_class_descriptor TEXT,
                        interfaces_json TEXT NOT NULL,
                        source_file_name TEXT,
                        is_obfuscated_heuristic INTEGER NOT NULL,
                        has_line_numbers INTEGER NOT NULL,
                        is_partial_or_approximate INTEGER NOT NULL,
                        method_count INTEGER NOT NULL,
                        field_count INTEGER NOT NULL,
                        java_relative_path TEXT,
                        smali_relative_path TEXT,
                        fields_json TEXT NOT NULL,
                        methods_json TEXT NOT NULL,
                        diagnostics_json TEXT NOT NULL,
                        FOREIGN KEY(job_id) REFERENCES decompilation_jobs(job_id) ON DELETE CASCADE
                    )
                    """.trimIndent(),
                )
                db.execSQL(
                    "CREATE INDEX IF NOT EXISTS index_decompiled_classes_job_id_dex_file_name ON decompiled_classes(job_id, dex_file_name)",
                )
                db.execSQL(
                    "CREATE INDEX IF NOT EXISTS index_decompiled_classes_project_id_job_id ON decompiled_classes(project_id, job_id)",
                )
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS decoded_resources (
                        entry_id TEXT NOT NULL PRIMARY KEY,
                        project_id TEXT NOT NULL,
                        job_id TEXT NOT NULL,
                        resource_id_hex TEXT NOT NULL,
                        package_name TEXT NOT NULL,
                        type_name TEXT NOT NULL,
                        entry_name TEXT NOT NULL,
                        resource_category TEXT NOT NULL,
                        config_qualifier TEXT NOT NULL,
                        value_preview TEXT NOT NULL,
                        raw_value_type TEXT NOT NULL,
                        is_unknown_or_unsupported INTEGER NOT NULL,
                        decoded_xml_relative_path TEXT,
                        source_relative_path TEXT,
                        warnings_json TEXT NOT NULL,
                        FOREIGN KEY(job_id) REFERENCES decompilation_jobs(job_id) ON DELETE CASCADE
                    )
                    """.trimIndent(),
                )
                db.execSQL(
                    "CREATE INDEX IF NOT EXISTS index_decoded_resources_job_id_resource_category ON decoded_resources(job_id, resource_category)",
                )
                db.execSQL(
                    "CREATE INDEX IF NOT EXISTS index_decoded_resources_project_id_job_id ON decoded_resources(project_id, job_id)",
                )
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS mapping_files (
                        mapping_id TEXT NOT NULL PRIMARY KEY,
                        project_id TEXT NOT NULL,
                        display_name TEXT NOT NULL,
                        sha256_hex TEXT NOT NULL,
                        byte_size INTEGER NOT NULL,
                        relative_private_path TEXT NOT NULL,
                        class_mapping_count INTEGER NOT NULL,
                        member_mapping_count INTEGER NOT NULL,
                        is_active INTEGER NOT NULL,
                        imported_at_epoch_ms INTEGER NOT NULL,
                        FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
                    )
                    """.trimIndent(),
                )
                db.execSQL(
                    "CREATE INDEX IF NOT EXISTS index_mapping_files_project_id ON mapping_files(project_id)",
                )
            }
        }

        fun create(context: Context): ApkInspectorDatabase =
            Room.databaseBuilder(
                context.applicationContext,
                ApkInspectorDatabase::class.java,
                DATABASE_NAME,
            )
                .addMigrations(MIGRATION_1_2, MIGRATION_2_3, MIGRATION_3_4, MIGRATION_4_5)
                .build()
    }
}
