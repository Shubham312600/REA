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
        SearchIndexMetaEntity::class,
        SearchIndexEntryEntity::class,
        ExplorerBookmarkEntity::class,
        ExplorerRecentItemEntity::class,
        RecentSearchEntity::class,
        ExplorerProjectStateEntity::class,
        PreviewSessionEntity::class,
        ActualPreviewSessionEntity::class,
        ActualPreviewScreenshotEntity::class,
        RuntimeSessionEntity::class,
        RuntimeEventEntity::class,
    ],
    version = 10,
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
    abstract fun explorerDao(): ExplorerDao
    abstract fun previewDao(): PreviewDao
    abstract fun actualPreviewDao(): ActualPreviewDao
    abstract fun runtimeInstrumentationDao(): RuntimeInstrumentationDao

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

        val MIGRATION_5_6: Migration = object : Migration(5, 6) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS search_index_meta (
                        project_id TEXT NOT NULL PRIMARY KEY,
                        index_fingerprint TEXT NOT NULL,
                        schema_version INTEGER NOT NULL,
                        extraction_version INTEGER NOT NULL,
                        decompilation_job_id TEXT,
                        decompilation_cache_key TEXT,
                        provider_id TEXT,
                        provider_version TEXT,
                        total_entries INTEGER NOT NULL,
                        build_duration_ms INTEGER NOT NULL,
                        built_at_epoch_ms INTEGER NOT NULL,
                        FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
                    )
                    """.trimIndent(),
                )
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS search_index_entries (
                        id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
                        project_id TEXT NOT NULL,
                        scope TEXT NOT NULL,
                        document_id TEXT NOT NULL,
                        document_kind TEXT NOT NULL,
                        target_format TEXT NOT NULL,
                        class_or_file_label TEXT NOT NULL,
                        package_name TEXT,
                        context_label TEXT,
                        dex_origin TEXT,
                        visibility TEXT NOT NULL,
                        symbol_id TEXT,
                        line_number INTEGER,
                        location_label TEXT NOT NULL,
                        location_resolvable INTEGER NOT NULL,
                        searchable_text TEXT NOT NULL,
                        searchable_lower TEXT NOT NULL,
                        snippet TEXT NOT NULL,
                        FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
                    )
                    """.trimIndent(),
                )
                db.execSQL(
                    "CREATE INDEX IF NOT EXISTS index_search_index_entries_project_id_scope ON search_index_entries(project_id, scope)",
                )
                db.execSQL(
                    "CREATE INDEX IF NOT EXISTS index_search_index_entries_project_id_searchable_lower ON search_index_entries(project_id, searchable_lower)",
                )
                db.execSQL(
                    "CREATE INDEX IF NOT EXISTS index_search_index_entries_project_id_dex_origin ON search_index_entries(project_id, dex_origin)",
                )
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS explorer_bookmarks (
                        bookmark_id TEXT NOT NULL PRIMARY KEY,
                        project_id TEXT NOT NULL,
                        target_type TEXT NOT NULL,
                        document_id TEXT NOT NULL,
                        symbol_id TEXT,
                        title TEXT NOT NULL,
                        subtitle TEXT NOT NULL,
                        dex_origin TEXT,
                        format TEXT,
                        line_number INTEGER,
                        created_at_epoch_ms INTEGER NOT NULL,
                        FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
                    )
                    """.trimIndent(),
                )
                db.execSQL(
                    "CREATE INDEX IF NOT EXISTS index_explorer_bookmarks_project_id_created_at_epoch_ms ON explorer_bookmarks(project_id, created_at_epoch_ms)",
                )
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS explorer_recent_items (
                        entry_id TEXT NOT NULL PRIMARY KEY,
                        project_id TEXT NOT NULL,
                        entry_type TEXT NOT NULL,
                        document_id TEXT NOT NULL,
                        symbol_id TEXT,
                        title TEXT NOT NULL,
                        subtitle TEXT NOT NULL,
                        dex_origin TEXT,
                        format TEXT,
                        line_number INTEGER,
                        visited_at_epoch_ms INTEGER NOT NULL,
                        FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
                    )
                    """.trimIndent(),
                )
                db.execSQL(
                    "CREATE INDEX IF NOT EXISTS index_explorer_recent_items_project_id_visited_at_epoch_ms ON explorer_recent_items(project_id, visited_at_epoch_ms)",
                )
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS recent_searches (
                        search_id TEXT NOT NULL PRIMARY KEY,
                        project_id TEXT NOT NULL,
                        query_text TEXT NOT NULL,
                        scopes_csv TEXT NOT NULL,
                        match_mode TEXT NOT NULL,
                        case_sensitive INTEGER NOT NULL,
                        result_count INTEGER NOT NULL,
                        executed_at_epoch_ms INTEGER NOT NULL,
                        FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
                    )
                    """.trimIndent(),
                )
                db.execSQL(
                    "CREATE INDEX IF NOT EXISTS index_recent_searches_project_id_executed_at_epoch_ms ON recent_searches(project_id, executed_at_epoch_ms)",
                )
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS explorer_project_state (
                        project_id TEXT NOT NULL PRIMARY KEY,
                        last_document_id TEXT,
                        last_format TEXT NOT NULL,
                        last_symbol_id TEXT,
                        expanded_packages_json TEXT NOT NULL,
                        font_size_sp INTEGER NOT NULL,
                        word_wrap INTEGER NOT NULL,
                        show_line_numbers INTEGER NOT NULL,
                        show_details_panel INTEGER NOT NULL,
                        updated_at_epoch_ms INTEGER NOT NULL,
                        FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
                    )
                    """.trimIndent(),
                )
            }
        }

        val MIGRATION_6_7: Migration = object : Migration(6, 7) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS preview_sessions (
                        project_id TEXT NOT NULL PRIMARY KEY,
                        size_category TEXT NOT NULL,
                        viewport_width_dp INTEGER NOT NULL,
                        viewport_height_dp INTEGER NOT NULL,
                        density_bucket TEXT NOT NULL,
                        orientation TEXT NOT NULL,
                        api_level_profile INTEGER NOT NULL,
                        locale_tag TEXT NOT NULL,
                        last_screen_id TEXT,
                        last_layout_path TEXT,
                        zoom_scale REAL NOT NULL,
                        show_hierarchy_bounds INTEGER NOT NULL,
                        diagnostics_summary_json TEXT NOT NULL,
                        updated_at_epoch_ms INTEGER NOT NULL,
                        FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
                    )
                    """.trimIndent(),
                )
            }
        }

        val MIGRATION_7_8: Migration = object : Migration(7, 8) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS actual_preview_sessions (
                        project_id TEXT NOT NULL PRIMARY KEY,
                        strategy_type TEXT NOT NULL,
                        lifecycle_state TEXT NOT NULL,
                        target_package_name TEXT,
                        is_target_installed INTEGER NOT NULL,
                        installed_version_code INTEGER,
                        signing_sha256 TEXT,
                        last_failure_reason TEXT,
                        last_install_requested_at_epoch_ms INTEGER,
                        last_launch_requested_at_epoch_ms INTEGER,
                        last_observed_at_epoch_ms INTEGER,
                        updated_at_epoch_ms INTEGER NOT NULL,
                        FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
                    )
                    """.trimIndent(),
                )
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS actual_preview_screenshots (
                        screenshot_id TEXT NOT NULL PRIMARY KEY,
                        project_id TEXT NOT NULL,
                        session_state_at_capture TEXT NOT NULL,
                        capture_source TEXT NOT NULL,
                        relative_private_path TEXT NOT NULL,
                        width_px INTEGER NOT NULL,
                        height_px INTEGER NOT NULL,
                        byte_size INTEGER NOT NULL,
                        captured_at_epoch_ms INTEGER NOT NULL,
                        FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
                    )
                    """.trimIndent(),
                )
                db.execSQL(
                    "CREATE INDEX IF NOT EXISTS index_actual_preview_screenshots_project_id_captured_at_epoch_ms ON actual_preview_screenshots(project_id, captured_at_epoch_ms)",
                )
            }
        }

        val MIGRATION_8_9: Migration = object : Migration(8, 9) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS runtime_sessions (
                        session_id TEXT NOT NULL PRIMARY KEY,
                        project_id TEXT NOT NULL,
                        provider_id TEXT NOT NULL,
                        provider_name TEXT NOT NULL,
                        provider_version TEXT NOT NULL,
                        mode TEXT NOT NULL,
                        target_package_name TEXT NOT NULL,
                        state TEXT NOT NULL,
                        supports_pause_resume INTEGER NOT NULL,
                        enabled_categories_csv TEXT NOT NULL,
                        total_observed_events INTEGER NOT NULL,
                        total_dropped_events INTEGER NOT NULL,
                        started_at_epoch_ms INTEGER NOT NULL,
                        updated_at_epoch_ms INTEGER NOT NULL,
                        ended_at_epoch_ms INTEGER,
                        last_failure_reason TEXT,
                        diagnostics_summary_json TEXT NOT NULL,
                        FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
                    )
                    """.trimIndent(),
                )
                db.execSQL(
                    "CREATE INDEX IF NOT EXISTS index_runtime_sessions_project_id_started_at_epoch_ms ON runtime_sessions(project_id, started_at_epoch_ms)",
                )
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS runtime_events (
                        event_id TEXT NOT NULL PRIMARY KEY,
                        schema_version INTEGER NOT NULL,
                        session_id TEXT NOT NULL,
                        project_id TEXT NOT NULL,
                        sequence_number INTEGER NOT NULL,
                        monotonic_nanos INTEGER NOT NULL,
                        wall_clock_epoch_ms INTEGER NOT NULL,
                        package_name TEXT NOT NULL,
                        process_id INTEGER,
                        thread_name TEXT,
                        category TEXT NOT NULL,
                        class_or_component TEXT,
                        method_or_action TEXT NOT NULL,
                        duration_micros INTEGER,
                        exception_type TEXT,
                        sanitized_detail TEXT,
                        provider_id TEXT NOT NULL,
                        provider_version TEXT NOT NULL,
                        provenance TEXT NOT NULL,
                        dropped_since_previous INTEGER NOT NULL,
                        diagnostic_flags_json TEXT NOT NULL,
                        provider_diagnostics_note TEXT,
                        FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
                    )
                    """.trimIndent(),
                )
                db.execSQL(
                    "CREATE INDEX IF NOT EXISTS index_runtime_events_project_id_wall_clock_epoch_ms ON runtime_events(project_id, wall_clock_epoch_ms)",
                )
                db.execSQL(
                    "CREATE INDEX IF NOT EXISTS index_runtime_events_session_id_sequence_number ON runtime_events(session_id, sequence_number)",
                )
            }
        }

        val MIGRATION_9_10: Migration = object : Migration(9, 10) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE runtime_events ADD COLUMN target_package_version_code INTEGER")
                db.execSQL("ALTER TABLE runtime_events ADD COLUMN dex_file_name TEXT")
                db.execSQL("ALTER TABLE runtime_events ADD COLUMN dex_method_index INTEGER")
                db.execSQL("ALTER TABLE runtime_events ADD COLUMN method_descriptor TEXT")
                db.execSQL("ALTER TABLE runtime_events ADD COLUMN instruction_offset INTEGER")
                db.execSQL("ALTER TABLE runtime_events ADD COLUMN source_line_hint INTEGER")
            }
        }

        fun create(context: Context): ApkInspectorDatabase =
            Room.databaseBuilder(
                context.applicationContext,
                ApkInspectorDatabase::class.java,
                DATABASE_NAME,
            )
                .addMigrations(
                    MIGRATION_1_2,
                    MIGRATION_2_3,
                    MIGRATION_3_4,
                    MIGRATION_4_5,
                    MIGRATION_5_6,
                    MIGRATION_6_7,
                    MIGRATION_7_8,
                    MIGRATION_8_9,
                    MIGRATION_9_10,
                )
                .build()
    }
}
