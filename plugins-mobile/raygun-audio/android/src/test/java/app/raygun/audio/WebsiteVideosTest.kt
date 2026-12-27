package app.raygun.audio

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class WebsiteVideosTest {
    @Test
    fun lengthsReadAsOnPlayers() {
        assertEquals("4:05", VideoWords.length(245.2))
        assertEquals("1:02:03", VideoWords.length(3723.0))
    }

    @Test
    fun playlistsAreToldByTheirPath() {
        assertTrue(VideoWords.playlist("https://media.example.org/a/master.m3u8?token=1"))
        assertTrue(VideoWords.playlist("https://media.example.org/a.MPD"))
        assertTrue(VideoWords.playlist("https://media.example.org/a.ism/manifest.mpd/x"))
        assertFalse(VideoWords.playlist("https://stats.example.org/seen?url=https://media.example.org/a.m3u8"))
        assertFalse(VideoWords.playlist("https://media.example.org/a.mpdx"))
        assertFalse(VideoWords.playlist("https://media.example.org/a.mp4"))
    }

    @Test
    fun aFileThePageMadeIsOfferedAsItIsFirst() {
        val webm = VideoWords.madeFormats("video/webm;codecs=vp9")
        assertEquals(listOf("original", "mp4", "mkv", "m4a", "mp3"), webm.map { it.id })
        assertEquals("webm", webm.first().extension)
        // The same format isn't offered twice.
        assertEquals(listOf("original", "mkv", "m4a", "mp3"), VideoWords.madeFormats("video/mp4").map { it.id })
        assertEquals(listOf("m4a", "mp3"), webm.filter { it.sound }.map { it.id })
    }

    @Test
    fun framesAreMatchedByTheirPage() {
        assertTrue(VideoWords.samePage("https://player.example.org/embed/1?autoplay=1", "https://player.example.org/embed/1#t=3"))
        assertFalse(VideoWords.samePage("https://player.example.org/embed/1", "https://player.example.org/embed/2"))
    }

    @Test
    fun aHoldTargetsTheRightEmbedOrOffersAChoiceWhenAmbiguous() {
        val base = "https://player.example.org/embed"
        val first = requireNotNull(parseVideo(JSONObject().put("record", "mp4"), "one", "$base?v=first"))
        val second = first.copy(frame = "two", page = "$base?v=second")
        val videos = listOf(first, second, first.copy(frame = "three", page = "$base/other"))
        assertEquals(listOf(second), VideoWords.inFrame(videos, "$base?v=second#part"))
        assertEquals(listOf(first, second), VideoWords.inFrame(videos, "$base?autoplay=true"))
        assertTrue(VideoWords.inFrame(videos, "https://different.example.org/embed").isEmpty())
    }

    @Test
    fun fullScreenPrefersTheOnlyPlayingVideoAndKeepsChoicesForAmbiguousPlayers() {
        val first = requireNotNull(parseVideo(JSONObject().put("id", 1), "a", "https://example.org/watch"))
        val second = first.copy(id = 2, playing = true)
        assertEquals(listOf(second), VideoWords.fullScreen(listOf(first, second)))
        val bothPlaying = listOf(first.copy(playing = true), second)
        assertEquals(bothPlaying, VideoWords.fullScreen(bothPlaying))
        val paused = listOf(first, second.copy(playing = false))
        assertEquals(paused, VideoWords.fullScreen(paused))
    }

    @Test
    fun nativeControlsIdentifyAnExistingClipByFrameAndIdEvenForRepeatedSources() {
        val page = "https://example.org/watch"
        val first = requireNotNull(parseVideo(JSONObject().put("id", 1).put("record", "mp4"), "a", page))
        val second = first.copy(id = 2)
        val videos = listOf(first, first.copy(frame = "b", id = 2), second)
        val hit = JSONObject().put("frame", "a").put("id", 2)
        assertEquals(listOf(second), VideoWords.atPoint(videos, hit))
        assertTrue(VideoWords.atPoint(videos, hit.put("id", 3)).isEmpty())
        assertTrue(VideoWords.atPoint(videos, JSONObject().put("inFrame", "javascript:void(0)")).isEmpty())
    }
}
