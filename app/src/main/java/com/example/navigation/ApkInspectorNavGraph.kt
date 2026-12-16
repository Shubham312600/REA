package com.example.navigation

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Dashboard
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Terminal
import androidx.compose.material.icons.outlined.Dashboard
import androidx.compose.material.icons.outlined.Folder
import androidx.compose.material.icons.outlined.History
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.outlined.Terminal
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavDestination.Companion.hierarchy
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.NavHostController
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import com.example.AppContainer
import com.example.R
import com.example.core.model.ProjectId
import com.example.features.actualpreview.ActualPreviewScreen
import com.example.features.actualpreview.ActualPreviewViewModel
import com.example.features.decompiler.DecompilerScreen
import com.example.features.decompiler.DecompilerViewModel
import com.example.features.diagnostics.DiagnosticsScreen
import com.example.features.diagnostics.DiagnosticsViewModel
import com.example.features.explorer.CodeExplorerScreen
import com.example.features.explorer.ExplorerViewModel
import com.example.features.history.HistoryScreen
import com.example.features.history.HistoryViewModel
import com.example.features.home.HomeScreen
import com.example.features.home.HomeViewModel
import com.example.features.importapk.ImportScreen
import com.example.features.importapk.ImportViewModel
import com.example.features.preview.PreviewViewModel
import com.example.features.preview.ReconstructedPreviewScreen
import com.example.features.projectdetail.ProjectDetailScreen
import com.example.features.projectdetail.ProjectDetailViewModel
import com.example.features.projects.ProjectsScreen
import com.example.features.projects.ProjectsViewModel
import com.example.features.runtime.RuntimeMonitorScreen
import com.example.features.runtime.RuntimeMonitorViewModel
import com.example.features.settings.SettingsScreen
import com.example.features.settings.SettingsViewModel
import com.example.features.workspace.WorkspaceScreen
import com.example.features.workspace.WorkspaceViewModel
import com.example.ui.components.ResponsiveNavItem
import com.example.ui.components.ResponsiveScaffold

object ApkInspectorRoutes {
    const val ROUTE_HOME = "home"
    const val ROUTE_PROJECTS = "projects"
    const val ROUTE_WORKSPACE = "workspace"
    const val ROUTE_HISTORY = "history"
    const val ROUTE_SETTINGS = "settings"
    const val ROUTE_DIAGNOSTICS = "diagnostics"
    const val ROUTE_IMPORT = "import"
    const val ROUTE_PROJECT_DETAIL_PATTERN = "project_detail/{projectId}"
    const val ROUTE_DECOMPILER_PATTERN = "decompiler/{projectId}"
    const val ROUTE_EXPLORER_PATTERN = "explorer/{projectId}?documentId={documentId}"
    const val ROUTE_PREVIEW_PATTERN = "preview/{projectId}?documentId={documentId}"
    const val ROUTE_ACTUAL_PREVIEW_PATTERN = "actual_preview/{projectId}"
    const val ROUTE_RUNTIME_MONITOR_PATTERN = "runtime_monitor/{projectId}"
    const val ARG_PROJECT_ID = "projectId"
    const val ARG_DOCUMENT_ID = "documentId"

    fun projectDetailRoute(projectId: ProjectId): String = "project_detail/${projectId.value}"
    fun decompilerRoute(projectId: ProjectId): String = "decompiler/${projectId.value}"
    fun explorerRoute(projectId: ProjectId, documentId: String? = null): String =
        if (documentId.isNullOrBlank()) {
            "explorer/${projectId.value}"
        } else {
            "explorer/${projectId.value}?documentId=${android.net.Uri.encode(documentId)}"
        }

    fun previewRoute(projectId: ProjectId, documentId: String? = null): String =
        if (documentId.isNullOrBlank()) {
            "preview/${projectId.value}"
        } else {
            "preview/${projectId.value}?documentId=${android.net.Uri.encode(documentId)}"
        }

    fun actualPreviewRoute(projectId: ProjectId): String = "actual_preview/${projectId.value}"
    fun runtimeMonitorRoute(projectId: ProjectId): String = "runtime_monitor/${projectId.value}"
}

@Composable
fun ApkInspectorApp(
    container: AppContainer,
    navController: NavHostController = rememberNavController(),
) {
    val navBackStackEntry by navController.currentBackStackEntryAsState()
    val currentDestination = navBackStackEntry?.destination

    val topLevelItems = listOf(
        ResponsiveNavItem(
            route = ApkInspectorRoutes.ROUTE_HOME,
            label = stringResource(R.string.nav_home),
            selectedIcon = Icons.Filled.Dashboard,
            unselectedIcon = Icons.Outlined.Dashboard,
            testTag = "nav_item_home",
        ),
        ResponsiveNavItem(
            route = ApkInspectorRoutes.ROUTE_PROJECTS,
            label = stringResource(R.string.nav_projects),
            selectedIcon = Icons.Filled.Folder,
            unselectedIcon = Icons.Outlined.Folder,
            testTag = "nav_item_projects",
        ),
        ResponsiveNavItem(
            route = ApkInspectorRoutes.ROUTE_WORKSPACE,
            label = stringResource(R.string.nav_workspace),
            selectedIcon = Icons.Filled.Terminal,
            unselectedIcon = Icons.Outlined.Terminal,
            testTag = "nav_item_workspace",
        ),
        ResponsiveNavItem(
            route = ApkInspectorRoutes.ROUTE_HISTORY,
            label = stringResource(R.string.nav_history),
            selectedIcon = Icons.Filled.History,
            unselectedIcon = Icons.Outlined.History,
            testTag = "nav_item_history",
        ),
        ResponsiveNavItem(
            route = ApkInspectorRoutes.ROUTE_SETTINGS,
            label = stringResource(R.string.nav_settings),
            selectedIcon = Icons.Filled.Settings,
            unselectedIcon = Icons.Outlined.Settings,
            testTag = "nav_item_settings",
        ),
    )

    val selectedTopLevelRoute = topLevelItems.firstOrNull { item ->
        currentDestination?.hierarchy?.any { it.route == item.route } == true
    }?.route

    fun navigateTopLevel(route: String) {
        navController.navigate(route) {
            popUpTo(navController.graph.findStartDestination().id) {
                saveState = true
            }
            launchSingleTop = true
            restoreState = true
        }
    }

    fun navigateToImport() {
        navController.navigate(ApkInspectorRoutes.ROUTE_IMPORT) {
            launchSingleTop = true
        }
    }

    fun navigateToProjectDetail(projectId: ProjectId) {
        navController.navigate(ApkInspectorRoutes.projectDetailRoute(projectId)) {
            launchSingleTop = true
        }
    }

    fun navigateToDecompiler(projectId: ProjectId) {
        navController.navigate(ApkInspectorRoutes.decompilerRoute(projectId)) {
            launchSingleTop = true
        }
    }

    fun navigateToExplorer(projectId: ProjectId, documentId: String? = null) {
        navController.navigate(ApkInspectorRoutes.explorerRoute(projectId, documentId)) {
            launchSingleTop = true
        }
    }

    fun navigateToPreview(projectId: ProjectId, documentId: String? = null) {
        navController.navigate(ApkInspectorRoutes.previewRoute(projectId, documentId)) {
            launchSingleTop = true
        }
    }

    fun navigateToActualPreview(projectId: ProjectId) {
        navController.navigate(ApkInspectorRoutes.actualPreviewRoute(projectId)) {
            launchSingleTop = true
        }
    }

    fun navigateToRuntimeMonitor(projectId: ProjectId) {
        navController.navigate(ApkInspectorRoutes.runtimeMonitorRoute(projectId)) {
            launchSingleTop = true
        }
    }

    ResponsiveScaffold(
        destinations = topLevelItems,
        selectedRoute = selectedTopLevelRoute,
        showNavigationChrome = selectedTopLevelRoute != null,
        onNavigate = ::navigateTopLevel,
    ) { _ ->
        NavHost(
            navController = navController,
            startDestination = ApkInspectorRoutes.ROUTE_HOME,
            modifier = Modifier.fillMaxSize(),
        ) {
            composable(ApkInspectorRoutes.ROUTE_HOME) {
                val homeVm: HomeViewModel = viewModel(
                    factory = HomeViewModel.factory(container),
                )
                HomeScreen(
                    viewModel = homeVm,
                    onNavigateToImport = ::navigateToImport,
                    onNavigateToProjects = { navigateTopLevel(ApkInspectorRoutes.ROUTE_PROJECTS) },
                    onNavigateToWorkspace = { navigateTopLevel(ApkInspectorRoutes.ROUTE_WORKSPACE) },
                    onNavigateToHistory = { navigateTopLevel(ApkInspectorRoutes.ROUTE_HISTORY) },
                    onNavigateToSettings = { navigateTopLevel(ApkInspectorRoutes.ROUTE_SETTINGS) },
                    onNavigateToDiagnostics = {
                        navController.navigate(ApkInspectorRoutes.ROUTE_DIAGNOSTICS) {
                            launchSingleTop = true
                        }
                    },
                )
            }

            composable(ApkInspectorRoutes.ROUTE_PROJECTS) {
                val projectsVm: ProjectsViewModel = viewModel(
                    factory = ProjectsViewModel.factory(container),
                )
                ProjectsScreen(
                    viewModel = projectsVm,
                    onNavigateToImport = ::navigateToImport,
                    onNavigateToWorkspace = { navigateTopLevel(ApkInspectorRoutes.ROUTE_WORKSPACE) },
                    onOpenProjectDetail = ::navigateToProjectDetail,
                )
            }

            composable(ApkInspectorRoutes.ROUTE_WORKSPACE) {
                val workspaceVm: WorkspaceViewModel = viewModel(
                    factory = WorkspaceViewModel.factory(container),
                )
                WorkspaceScreen(
                    viewModel = workspaceVm,
                    onNavigateToProjects = { navigateTopLevel(ApkInspectorRoutes.ROUTE_PROJECTS) },
                    onOpenProjectDetail = ::navigateToProjectDetail,
                    onOpenDecompiler = ::navigateToDecompiler,
                    onOpenExplorer = { pid -> navigateToExplorer(pid) },
                    onOpenReconstructedPreview = { pid -> navigateToPreview(pid) },
                    onOpenActualPreview = { pid -> navigateToActualPreview(pid) },
                    onOpenRuntimeMonitor = { pid -> navigateToRuntimeMonitor(pid) },
                )
            }

            composable(ApkInspectorRoutes.ROUTE_HISTORY) {
                val historyVm: HistoryViewModel = viewModel(
                    factory = HistoryViewModel.factory(container),
                )
                HistoryScreen(viewModel = historyVm)
            }

            composable(ApkInspectorRoutes.ROUTE_SETTINGS) {
                val settingsVm: SettingsViewModel = viewModel(
                    factory = SettingsViewModel.factory(container),
                )
                SettingsScreen(
                    viewModel = settingsVm,
                    onOpenDiagnostics = {
                        navController.navigate(ApkInspectorRoutes.ROUTE_DIAGNOSTICS) {
                            launchSingleTop = true
                        }
                    },
                )
            }

            composable(ApkInspectorRoutes.ROUTE_DIAGNOSTICS) {
                val diagnosticsVm: DiagnosticsViewModel = viewModel(
                    factory = DiagnosticsViewModel.factory(container),
                )
                DiagnosticsScreen(
                    viewModel = diagnosticsVm,
                    onNavigateBack = { navController.popBackStack() },
                )
            }

            composable(ApkInspectorRoutes.ROUTE_IMPORT) {
                val importVm: ImportViewModel = viewModel(
                    factory = ImportViewModel.factory(container),
                )
                ImportScreen(
                    viewModel = importVm,
                    onNavigateBack = { navController.popBackStack() },
                    onNavigateToWorkspace = {
                        navController.popBackStack()
                        navigateTopLevel(ApkInspectorRoutes.ROUTE_WORKSPACE)
                    },
                    onOpenProjectDetail = { projectId ->
                        navController.popBackStack()
                        navigateToProjectDetail(projectId)
                    },
                )
            }

            composable(
                route = ApkInspectorRoutes.ROUTE_PROJECT_DETAIL_PATTERN,
                arguments = listOf(
                    navArgument(ApkInspectorRoutes.ARG_PROJECT_ID) { type = NavType.StringType },
                ),
            ) { entry ->
                val rawId = entry.arguments?.getString(ApkInspectorRoutes.ARG_PROJECT_ID).orEmpty()
                val projectId = ProjectId(rawId)
                val detailVm: ProjectDetailViewModel = viewModel(
                    key = "project_detail_$rawId",
                    factory = ProjectDetailViewModel.factory(container, projectId),
                )
                ProjectDetailScreen(
                    viewModel = detailVm,
                    onNavigateBack = { navController.popBackStack() },
                    onNavigateToWorkspace = {
                        navController.popBackStack()
                        navigateTopLevel(ApkInspectorRoutes.ROUTE_WORKSPACE)
                    },
                    onOpenDecompiler = { navigateToDecompiler(projectId) },
                    onOpenExplorer = { navigateToExplorer(projectId) },
                    onOpenPreview = { navigateToPreview(projectId) },
                    onOpenActualPreview = { navigateToActualPreview(projectId) },
                    onOpenRuntimeMonitor = { navigateToRuntimeMonitor(projectId) },
                )
            }

            composable(
                route = ApkInspectorRoutes.ROUTE_DECOMPILER_PATTERN,
                arguments = listOf(
                    navArgument(ApkInspectorRoutes.ARG_PROJECT_ID) { type = NavType.StringType },
                ),
            ) { entry ->
                val rawId = entry.arguments?.getString(ApkInspectorRoutes.ARG_PROJECT_ID).orEmpty()
                val projectId = ProjectId(rawId)
                val decompilerVm: DecompilerViewModel = viewModel(
                    key = "decompiler_$rawId",
                    factory = DecompilerViewModel.factory(container, projectId),
                )
                DecompilerScreen(
                    viewModel = decompilerVm,
                    onNavigateBack = { navController.popBackStack() },
                )
            }

            composable(
                route = ApkInspectorRoutes.ROUTE_EXPLORER_PATTERN,
                arguments = listOf(
                    navArgument(ApkInspectorRoutes.ARG_PROJECT_ID) { type = NavType.StringType },
                    navArgument(ApkInspectorRoutes.ARG_DOCUMENT_ID) {
                        type = NavType.StringType
                        nullable = true
                        defaultValue = null
                    },
                ),
            ) { entry ->
                val rawId = entry.arguments?.getString(ApkInspectorRoutes.ARG_PROJECT_ID).orEmpty()
                val docId = entry.arguments?.getString(ApkInspectorRoutes.ARG_DOCUMENT_ID)?.takeIf { it.isNotBlank() }
                val projectId = ProjectId(rawId)
                val explorerVm: ExplorerViewModel = viewModel(
                    key = "explorer_${rawId}_${docId.orEmpty()}",
                    factory = ExplorerViewModel.factory(container, projectId, initialDocumentId = docId),
                )
                CodeExplorerScreen(
                    viewModel = explorerVm,
                    onNavigateBack = { navController.popBackStack() },
                    onOpenDecompiler = { navigateToDecompiler(projectId) },
                    onOpenPreview = { layoutDocId -> navigateToPreview(projectId, layoutDocId) },
                )
            }

            composable(
                route = ApkInspectorRoutes.ROUTE_PREVIEW_PATTERN,
                arguments = listOf(
                    navArgument(ApkInspectorRoutes.ARG_PROJECT_ID) { type = NavType.StringType },
                    navArgument(ApkInspectorRoutes.ARG_DOCUMENT_ID) {
                        type = NavType.StringType
                        nullable = true
                        defaultValue = null
                    },
                ),
            ) { entry ->
                val rawId = entry.arguments?.getString(ApkInspectorRoutes.ARG_PROJECT_ID).orEmpty()
                val docId = entry.arguments?.getString(ApkInspectorRoutes.ARG_DOCUMENT_ID)?.takeIf { it.isNotBlank() }
                val projectId = ProjectId(rawId)
                val previewVm: PreviewViewModel = viewModel(
                    key = "preview_${rawId}_${docId.orEmpty()}",
                    factory = PreviewViewModel.factory(container, projectId, initialDocumentId = docId),
                )
                ReconstructedPreviewScreen(
                    viewModel = previewVm,
                    onNavigateBack = { navController.popBackStack() },
                    onOpenInExplorer = { targetDocId -> navigateToExplorer(projectId, targetDocId) },
                    onOpenDecompiler = { navigateToDecompiler(projectId) },
                )
            }

            composable(
                route = ApkInspectorRoutes.ROUTE_ACTUAL_PREVIEW_PATTERN,
                arguments = listOf(
                    navArgument(ApkInspectorRoutes.ARG_PROJECT_ID) { type = NavType.StringType },
                ),
            ) { entry ->
                val rawId = entry.arguments?.getString(ApkInspectorRoutes.ARG_PROJECT_ID).orEmpty()
                val projectId = ProjectId(rawId)
                val actualVm: ActualPreviewViewModel = viewModel(
                    key = "actual_preview_$rawId",
                    factory = ActualPreviewViewModel.factory(container, projectId),
                )
                ActualPreviewScreen(
                    viewModel = actualVm,
                    onNavigateBack = { navController.popBackStack() },
                    onOpenReconstructedPreview = { navigateToPreview(projectId) },
                    onOpenExplorer = { navigateToExplorer(projectId) },
                    onOpenRuntimeMonitor = { navigateToRuntimeMonitor(projectId) },
                )
            }

            composable(
                route = ApkInspectorRoutes.ROUTE_RUNTIME_MONITOR_PATTERN,
                arguments = listOf(
                    navArgument(ApkInspectorRoutes.ARG_PROJECT_ID) { type = NavType.StringType },
                ),
            ) { entry ->
                val rawId = entry.arguments?.getString(ApkInspectorRoutes.ARG_PROJECT_ID).orEmpty()
                val projectId = ProjectId(rawId)
                val runtimeVm: RuntimeMonitorViewModel = viewModel(
                    key = "runtime_monitor_$rawId",
                    factory = RuntimeMonitorViewModel.factory(container, projectId),
                )
                RuntimeMonitorScreen(
                    viewModel = runtimeVm,
                    onNavigateBack = { navController.popBackStack() },
                )
            }
        }
    }
}
