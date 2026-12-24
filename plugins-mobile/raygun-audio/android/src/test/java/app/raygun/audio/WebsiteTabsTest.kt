package app.raygun.audio

import org.junit.Assert.assertEquals
import org.junit.Test

class WebsiteTabsTest {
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
