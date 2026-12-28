package app.raygun.audio

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Test

class WebsiteTabsTest {
    @Test
    fun closingTheShownTabFollowsRowOrderEvenWhenItHasAnOpener() {
        val first = BrowserTab(4, null)
        val second = BrowserTab(8, first.id)
        val third = BrowserTab(12, first.id)
        val tabs = listOf(first, second, third)
        assertSame(second, replacementTab(tabs, 0, first, AfterTabClose.BELOW))
        assertSame(third, replacementTab(tabs, 1, second, AfterTabClose.BELOW))
        assertSame(second, replacementTab(tabs, 2, third, AfterTabClose.BELOW))
    }

    @Test
    fun firstRemainingRowIsIndependentOfWhichPageOpenedTheTab() {
        val first = BrowserTab(1, null)
        val second = BrowserTab(3, null)
        val third = BrowserTab(9, second.id)
        val tabs = listOf(first, second, third)
        assertSame(second, replacementTab(tabs, 0, first, AfterTabClose.FIRST))
        assertSame(first, replacementTab(tabs, 1, second, AfterTabClose.FIRST))
        assertSame(first, replacementTab(tabs, 2, third, AfterTabClose.FIRST))
        assertSame(second, replacementTab(tabs, 2, third, AfterTabClose.OPENER))
    }

    @Test
    fun returningToTheOpenerFallsBackToAnAdjacentTabWhenItIsGone() {
        val first = BrowserTab(1, null)
        val second = BrowserTab(3, first.id)
        val third = BrowserTab(9, first.id)
        val tabs = listOf(first, second, third)
        assertSame(first, replacementTab(tabs, 1, second, AfterTabClose.OPENER))
        assertSame(first, replacementTab(tabs, 2, third, AfterTabClose.OPENER))
        val remaining = listOf(second, third)
        assertSame(third, replacementTab(remaining, 0, second, AfterTabClose.OPENER))
        assertSame(second, replacementTab(remaining, 1, third, AfterTabClose.OPENER))
    }

    @Test
    fun closingABackgroundOrFinalTabNeedsNoSwitch() {
        val first = BrowserTab(1, null)
        val second = BrowserTab(2, first.id)
        for (policy in AfterTabClose.entries) {
            assertNull(replacementTab(listOf(first, second), 0, second, policy))
            assertNull(replacementTab(listOf(first, second), 1, first, policy))
            assertNull(replacementTab(listOf(first), 0, first, policy))
        }
    }

    @Test
    fun openTabsComeBackAsTheyWere() {
        val tabs = listOf(
            KeptTab(1, null, "First", "https://example.org/a", 0),
            KeptTab(4, 1, "Second", "https://example.org/b", 640),
        )
        val json = keptTabsJson(tabs, shown = 4)
        assertEquals(4, json.getInt("shown"))
        assertEquals(tabs, parseKeptTabs(json.getJSONArray("list")))
        assertEquals(emptyList<KeptTab>(), parseKeptTabs(null))
    }

    @Test
    fun anAddressTooLongToKeepStaysTooLong() {
        val long = KeptTab(1, null, "x".repeat(900), "https://example.org/" + "a".repeat(9000), 0)
        val sent = keptTabsJson(listOf(long), shown = 1).getJSONArray("list").getJSONObject(0)
        assertEquals(4097, sent.getString("url").length)
        assertEquals(300, sent.getString("title").length)
    }
}
