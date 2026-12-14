package com.example

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextInput
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class AppNavigationAndSmokeTest {

    @get:Rule
    val composeTestRule = createAndroidComposeRule<MainActivity>()

    private fun waitForTag(tag: String, timeoutMillis: Long = 5_000L) {
        composeTestRule.waitUntil(timeoutMillis = timeoutMillis) {
            composeTestRule.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty()
        }
        composeTestRule.waitForIdle()
    }

    @Test
    fun `home dashboard opens dedicated Import APK screen and settings shortcut`() {
        waitForTag("home_screen")
        composeTestRule.onNodeWithTag("home_screen").assertIsDisplayed()

        // Tap Import APK primary action and verify dedicated Part 03 Import screen opens
        composeTestRule.onNodeWithTag("home_import_apk_button").performClick()
        waitForTag("import_screen")
        composeTestRule.onNodeWithTag("import_screen").assertIsDisplayed()
        composeTestRule.onNodeWithTag("import_select_file_button").assertIsDisplayed()
        composeTestRule.onNodeWithTag("import_back_button").performClick()
        waitForTag("home_screen")

        // Tap Settings shortcut in top header
        composeTestRule.onNodeWithTag("home_settings_shortcut_button").performClick()
        waitForTag("settings_screen")
        composeTestRule.onNodeWithTag("settings_screen").assertIsDisplayed()
    }

    @Test
    fun `bottom navigation switches across all five destinations and Diagnostics with interactive controls`() {
        waitForTag("home_screen")
        composeTestRule.onNodeWithTag("bottom_navigation_bar").assertIsDisplayed()

        // 1. Projects: search, sort, layout toggle, empty state
        composeTestRule.onNodeWithTag("nav_item_projects").performClick()
        waitForTag("projects_screen")
        composeTestRule.onNodeWithTag("projects_empty_state").assertIsDisplayed()
        composeTestRule.onNodeWithTag("projects_sort_name").performClick()
        composeTestRule.onNodeWithTag("projects_layout_toggle_button").performClick()
        composeTestRule.onNodeWithTag("projects_search_bar").performTextInput("sample")
        composeTestRule.waitForIdle()
        composeTestRule.onNodeWithTag("projects_search_bar_clear").performClick()
        composeTestRule.waitForIdle()

        // 2. Workspace: empty state, portrait compact tabs, and split mode toggle
        composeTestRule.onNodeWithTag("nav_item_workspace").performClick()
        waitForTag("workspace_screen")
        composeTestRule.onNodeWithTag("workspace_no_project_empty_state").assertIsDisplayed()
        composeTestRule.onNodeWithTag("workspace_portrait_layout").assertIsDisplayed()
        composeTestRule.onNodeWithTag("workspace_tab_code").performClick()
        composeTestRule.waitForIdle()
        composeTestRule.onNodeWithTag("workspace_code_panel").assertIsDisplayed()
        composeTestRule.onNodeWithTag("workspace_tab_execution").performClick()
        composeTestRule.waitForIdle()
        composeTestRule.onNodeWithTag("workspace_execution_panel").assertIsDisplayed()
        composeTestRule.onNodeWithTag("workspace_mode_split_panels").performClick()
        composeTestRule.waitForIdle()
        composeTestRule.onNodeWithTag("workspace_preview_panel").assertIsDisplayed()

        // 3. History: session filters, runtime notice, honest empty state
        composeTestRule.onNodeWithTag("nav_item_history").performClick()
        waitForTag("history_screen")
        composeTestRule.onNodeWithTag("history_empty_state").assertIsDisplayed()
        composeTestRule.onNodeWithTag("history_filter_type_runtime").performClick()
        composeTestRule.waitForIdle()
        composeTestRule.onNodeWithTag("history_runtime_notice").assertIsDisplayed()
        composeTestRule.onNodeWithTag("history_filter_type_all").performClick()
        composeTestRule.waitForIdle()

        // 4. Settings: workspace layout preference, Clear Local Data confirmation, and Diagnostics
        composeTestRule.onNodeWithTag("nav_item_settings").performClick()
        waitForTag("settings_screen")
        composeTestRule.onNodeWithTag("settings_screen")
            .performScrollToNode(hasTestTag("settings_layout_split_panels"))
        composeTestRule.onNodeWithTag("settings_layout_split_panels").performClick()
        composeTestRule.waitForIdle()

        composeTestRule.onNodeWithTag("settings_screen")
            .performScrollToNode(hasTestTag("settings_clear_local_data_button"))
        composeTestRule.onNodeWithTag("settings_clear_local_data_button").performClick()
        waitForTag("settings_confirm_clear_data_button")
        composeTestRule.onNodeWithTag("dismiss_action_button").performClick()
        composeTestRule.waitForIdle()

        composeTestRule.onNodeWithTag("settings_screen")
            .performScrollToNode(hasTestTag("settings_open_diagnostics_button"))
        composeTestRule.onNodeWithTag("settings_open_diagnostics_button").performClick()
        waitForTag("diagnostics_screen")
        composeTestRule.onNodeWithTag("diagnostics_self_check_button").performClick()
        waitForTag("diagnostics_log_entry")
        composeTestRule.onAllNodesWithTag("diagnostics_log_entry").onFirst().assertIsDisplayed()

        composeTestRule.onNodeWithTag("diagnostics_back_button").performClick()
        waitForTag("settings_screen")

        // 5. Return to Home
        composeTestRule.onNodeWithTag("nav_item_home").performClick()
        waitForTag("home_screen")
        composeTestRule.onNodeWithTag("home_screen").assertIsDisplayed()
    }
}
