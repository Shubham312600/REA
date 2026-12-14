package com.example

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], qualifiers = "w840dp-h480dp-land")
class LandscapeWorkspaceUiTest {

    @get:Rule
    val composeTestRule = createAndroidComposeRule<MainActivity>()

    private fun waitForTag(tag: String, timeoutMillis: Long = 5_000L) {
        composeTestRule.waitUntil(timeoutMillis = timeoutMillis) {
            composeTestRule.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty()
        }
        composeTestRule.waitForIdle()
    }

    @Test
    fun `landscape uses NavigationRail and side-by-side resizable Workspace panels with collapsible execution dock`() {
        waitForTag("home_screen")
        composeTestRule.onNodeWithTag("navigation_rail").assertIsDisplayed()

        composeTestRule.onNodeWithTag("nav_item_workspace").performClick()
        waitForTag("workspace_screen")

        composeTestRule.onNodeWithTag("workspace_landscape_layout").assertIsDisplayed()
        composeTestRule.onNodeWithTag("workspace_preview_panel").assertIsDisplayed()
        composeTestRule.onNodeWithTag("workspace_code_panel").assertIsDisplayed()
        composeTestRule.onNodeWithTag("workspace_execution_panel").assertIsDisplayed()

        // Adjust side-by-side split ratio and switch preview mode
        composeTestRule.onNodeWithTag("workspace_split_increase").performClick()
        composeTestRule.onNodeWithTag("workspace_preview_mode_reconstructed").performClick()
        composeTestRule.waitForIdle()

        // Collapse and re-expand docked execution panel
        composeTestRule.onNodeWithTag("workspace_panel_toggle_execution_panel").performClick()
        composeTestRule.waitForIdle()
        composeTestRule.onNodeWithTag("workspace_panel_toggle_execution_panel").performClick()
        composeTestRule.waitForIdle()
        composeTestRule.onNodeWithTag("workspace_execution_panel").assertIsDisplayed()
    }
}
