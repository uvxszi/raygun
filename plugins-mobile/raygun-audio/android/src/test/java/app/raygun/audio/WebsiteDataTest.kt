package app.raygun.audio

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WebsiteDataTest {
    @Test
    fun newSitesHaveStableProfilesAndLegacyLoginsStayAvailableUntilCleared() {
        val name = siteProfileName("a/../b", isolated = true)!!
        assertTrue(name.matches(Regex("raygun-site-[a-f0-9]{64}")))
        assertEquals(name, siteProfileName("a/../b", true))
        assertNotEquals(name, siteProfileName("b", true))
        assertNull(siteProfileName("a", false))
        assertNull(siteProfileName("", true))
        assertNull(siteProfileName("source-a", true))
    }

    private fun request(id: String?, page: String): JSONObject = JSONObject().put(
        "download",
        JSONObject()
            .put("siteId", id)
            .put("referer", page)
            .put("url", "https://cdn.example/net.mp4")
            .put("localFile", "keep-this")
            .put("cookies", "login=abc")
            .put("video", JSONObject().put("pick", "720p").put("cookies", JSONObject().put("cdn.example", "session=xyz"))),
    )

    @Test
    fun pendingRequestsRetainTheirFileAndQualityAndLoseOnlyTheMatchingSitesCookies() {
        val report = request("a", "https://redirect.example/")
        val download = report.getJSONObject("download")
        assertFalse(redactPendingCookies(report, "b", "https://redirect.example/"))
        assertEquals("login=abc", download.getString("cookies"))
        assertTrue(redactPendingCookies(report, "a", "https://site.example/"))
        assertFalse(download.has("cookies"))
        assertFalse(download.getJSONObject("video").has("cookies"))
        assertEquals("720p", download.getJSONObject("video").getString("pick"))
        assertEquals("keep-this", download.getString("localFile"))
        assertEquals("https://cdn.example/net.mp4", download.getString("url"))
        assertFalse(redactPendingCookies(report, "a", "https://site.example/"))
    }

    @Test
    fun olderRequestsUseThePageHostWithADomainBoundary() {
        val home = "https://www.Example.org/watch"
        assertTrue(redactPendingCookies(request(null, "https://example.org"), "a", home))
        assertTrue(redactPendingCookies(request(null, "https://m.example.org/"), "a", home))
        assertFalse(redactPendingCookies(request(null, "https://notexample.org/"), "a", home))
        assertFalse(redactPendingCookies(request(null, "https://example.org.example.net/"), "a", home))
        val embedded = request(null, "https://player.example.net/")
        embedded.getJSONObject("download").put("pageUrl", "https://www.example.org/watch")
        assertFalse(redactPendingCookies(embedded, "other", "https://player.example.net/"))
        assertTrue(redactPendingCookies(embedded, "a", home))
        assertTrue(redactPendingCookies(request("any", "about:blank"), null, ""))
    }
}
